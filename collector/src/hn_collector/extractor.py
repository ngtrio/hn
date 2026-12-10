from __future__ import annotations

import base64
import html
import logging
import re
from urllib.parse import urlparse

import httpx
import pymupdf
import trafilatura

from .models import ExtractionResult

logger = logging.getLogger(__name__)

MAX_TEXT_CHARS = 12_000
MAX_HTML_BYTES = 5 * 1024 * 1024
MAX_PDF_BYTES = 15 * 1024 * 1024
MAX_PDF_PAGES = 12
MIN_EXTRACTED_CHARS = 200

BROWSER_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

MEDIA_DOMAINS = {
    "youtube.com",
    "youtu.be",
    "m.youtube.com",
    "vimeo.com",
    "twitch.tv",
    "x.com",
    "twitter.com",
    "mobile.twitter.com",
    "tiktok.com",
    "instagram.com",
    "open.spotify.com",
    "podcasts.apple.com",
    "soundcloud.com",
    "imgur.com",
}

BLOCKED_STATUS_CODES = {401, 402, 403, 429, 451}

_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"[ \t]+\n")
_BLANK_LINES_RE = re.compile(r"\n{3,}")


def clean_html_text(raw_html: str) -> str:
    text = raw_html.replace("<p>", "\n\n").replace("</p>", "\n").replace("<br>", "\n").replace("<br/>", "\n")
    text = _TAG_RE.sub("", text)
    text = html.unescape(text)
    text = _WS_RE.sub("\n", text)
    text = _BLANK_LINES_RE.sub("\n\n", text)
    return text.strip()


def truncate_text(text: str, limit: int = MAX_TEXT_CHARS) -> str:
    cleaned = text.strip()
    if len(cleaned) <= limit:
        return cleaned
    return cleaned[:limit].rstrip() + "\n...[truncated]"


def _hostname(url: str) -> str:
    host = (urlparse(url).hostname or "").lower().strip()
    return host[4:] if host.startswith("www.") else host


def _is_media_url(url: str) -> bool:
    host = _hostname(url)
    if host in MEDIA_DOMAINS or any(host.endswith("." + d) for d in MEDIA_DOMAINS):
        return True
    path = urlparse(url).path.lower()
    return path.endswith((".mp4", ".mov", ".webm", ".mp3", ".wav", ".png", ".jpg", ".jpeg", ".gif", ".webp"))


def _is_pdf_url(url: str) -> bool:
    parsed = urlparse(url)
    path = parsed.path.lower()
    if path.endswith(".pdf"):
        return True
    if _hostname(url) == "arxiv.org" and path.startswith("/pdf/"):
        return True
    return False


async def _extract_github(
    client: httpx.AsyncClient,
    url: str,
    github_token: str | None,
) -> ExtractionResult | None:
    parsed = urlparse(url)
    if _hostname(url) != "github.com":
        return None
    parts = [p for p in parsed.path.strip("/").split("/") if p]
    if len(parts) < 2:
        return None
    owner, repo = parts[0], parts[1]
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "hn-feed-collector/0.1",
    }
    if github_token:
        headers["Authorization"] = f"Bearer {github_token}"

    try:
        # 1) Repo root: fetch repo metadata + README
        if len(parts) == 2:
            repo_resp = await client.get(
                f"https://api.github.com/repos/{owner}/{repo}",
                headers=headers,
                timeout=12.0,
            )
            readme_resp = await client.get(
                f"https://api.github.com/repos/{owner}/{repo}/readme",
                headers=headers,
                timeout=12.0,
            )
            chunks: list[str] = []
            if repo_resp.status_code == 200:
                meta = repo_resp.json()
                desc = meta.get("description") or ""
                stars = meta.get("stargazers_count")
                lang = meta.get("language") or ""
                chunks.append(f"Repository: {owner}/{repo} ({lang}, {stars} stars)\n{desc}")
            if readme_resp.status_code == 200:
                readme_json = readme_resp.json()
                content_b64 = readme_json.get("content") or ""
                if content_b64:
                    decoded = base64.b64decode(content_b64).decode("utf-8", errors="replace")
                    chunks.append(decoded)
            combined = "\n\n".join(c for c in chunks if c).strip()
            if len(combined) >= MIN_EXTRACTED_CHARS:
                return ExtractionResult(status="github", text=truncate_text(combined))
            return None

        # 2) Issue / PR
        if len(parts) >= 4 and parts[2] in {"issues", "pull"} and parts[3].isdigit():
            issue_resp = await client.get(
                f"https://api.github.com/repos/{owner}/{repo}/issues/{parts[3]}",
                headers=headers,
                timeout=12.0,
            )
            if issue_resp.status_code == 200:
                d = issue_resp.json()
                combined = f"{d.get('title', '')}\n\n{d.get('body') or ''}".strip()
                if len(combined) >= 80:
                    return ExtractionResult(status="github", text=truncate_text(combined))
            return None

        # 3) Release tag
        if len(parts) >= 5 and parts[2] == "releases" and parts[3] == "tag":
            tag = parts[4]
            rel_resp = await client.get(
                f"https://api.github.com/repos/{owner}/{repo}/releases/tags/{tag}",
                headers=headers,
                timeout=12.0,
            )
            if rel_resp.status_code == 200:
                d = rel_resp.json()
                combined = f"Release {d.get('name') or tag}\n\n{d.get('body') or ''}".strip()
                if len(combined) >= 80:
                    return ExtractionResult(status="github", text=truncate_text(combined))
            return None
    except Exception as exc:
        logger.debug("GitHub API extraction fallback for %s: %s", url, exc)

    return None


def _parse_pdf_bytes(data: bytes) -> str:
    doc = pymupdf.open(stream=data, filetype="pdf")
    try:
        pages: list[str] = []
        for idx in range(min(len(doc), MAX_PDF_PAGES)):
            page_text = doc[idx].get_text("text").strip()
            if page_text:
                pages.append(page_text)
        return "\n\n".join(pages)
    finally:
        doc.close()


async def _download_bounded(
    client: httpx.AsyncClient,
    url: str,
    max_bytes: int,
) -> tuple[int, str, bytes]:
    async with client.stream(
        "GET",
        url,
        headers={"User-Agent": BROWSER_UA, "Accept-Language": "en-US,en;q=0.9"},
        follow_redirects=True,
        timeout=15.0,
    ) as resp:
        status = resp.status_code
        content_type = (resp.headers.get("content-type") or "").lower()
        if status >= 400:
            return status, content_type, b""
        buf = bytearray()
        async for chunk in resp.aiter_bytes():
            buf.extend(chunk)
            if len(buf) > max_bytes:
                break
        return status, content_type, bytes(buf)


async def extract_article(
    client: httpx.AsyncClient,
    url: str | None,
    story_text: str | None,
    github_token: str | None = None,
) -> ExtractionResult:
    """Tiered content extractor with honest degradation to status='restricted'."""
    # Tier 1: Pure HN text post (Ask HN / text Show HN)
    if not url:
        cleaned = clean_html_text(story_text or "")
        if cleaned:
            return ExtractionResult(status="hn_text", text=truncate_text(cleaned))
        return ExtractionResult(status="hn_text", text="")

    # Tier 4 (short-circuit): Known media / video / strong anti-bot platforms
    if _is_media_url(url):
        return ExtractionResult(status="restricted", reason="media_only", text="")

    # Tier 2: GitHub repository / issue / release
    if _hostname(url) == "github.com":
        gh_res = await _extract_github(client, url, github_token)
        if gh_res is not None:
            return gh_res

    # Tier 3 & 5: PDF or general HTML
    is_pdf = _is_pdf_url(url)
    max_bytes = MAX_PDF_BYTES if is_pdf else MAX_HTML_BYTES
    try:
        status, content_type, raw_bytes = await _download_bounded(client, url, max_bytes)
    except httpx.TimeoutException:
        return ExtractionResult(status="restricted", reason="timeout", text="")
    except Exception as exc:
        logger.debug("Fetch failed for %s: %s", url, exc)
        return ExtractionResult(status="restricted", reason="fetch_error", text="")

    if status in BLOCKED_STATUS_CODES:
        return ExtractionResult(status="restricted", reason="paywall_or_403", text="")
    if status >= 400 or not raw_bytes:
        return ExtractionResult(status="restricted", reason=f"http_{status}", text="")

    if is_pdf or "application/pdf" in content_type:
        try:
            pdf_text = _parse_pdf_bytes(raw_bytes)
            if len(pdf_text.strip()) >= MIN_EXTRACTED_CHARS:
                return ExtractionResult(status="pdf", text=truncate_text(pdf_text))
            return ExtractionResult(status="restricted", reason="pdf_empty", text="")
        except Exception as exc:
            logger.debug("PDF parse failed for %s: %s", url, exc)
            return ExtractionResult(status="restricted", reason="pdf_parse_error", text="")

    html_str = raw_bytes.decode("utf-8", errors="replace")
    extracted = trafilatura.extract(
        html_str,
        url=url,
        include_comments=False,
        include_tables=True,
        favor_precision=True,
    )
    if extracted and len(extracted.strip()) >= MIN_EXTRACTED_CHARS:
        return ExtractionResult(status="html", text=truncate_text(extracted))

    return ExtractionResult(status="restricted", reason="paywall_or_403", text="")
