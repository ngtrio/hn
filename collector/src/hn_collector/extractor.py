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
MAX_HTML_BYTES, MAX_PDF_BYTES, MIN_CHARS = 10_485_760, 26_214_400, 200
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
MEDIA_DOMAINS = {
    "youtube.com", "youtu.be", "m.youtube.com", "vimeo.com", "twitch.tv",
    "x.com", "twitter.com", "mobile.twitter.com", "tiktok.com", "instagram.com",
    "open.spotify.com", "podcasts.apple.com", "soundcloud.com", "imgur.com",
}
MEDIA_EXTS = (".mp4", ".mov", ".webm", ".mp3", ".wav", ".png", ".jpg", ".jpeg", ".gif", ".webp")
_TAG_RE = re.compile(r"<[^>]+>")
_BLANKS_RE = re.compile(r"\n{3,}")


def clean_html_text(raw: str) -> str:
    s = raw.replace("<p>", "\n\n").replace("</p>", "\n").replace("<br>", "\n").replace("<br/>", "\n")
    return _BLANKS_RE.sub("\n\n", re.sub(r"[ \t]+\n", "\n", html.unescape(_TAG_RE.sub("", s)))).strip()


def _cap(text: str, max_chars: int) -> str:
    s = text.strip()
    if max_chars <= 0 or len(s) <= max_chars:
        return s
    return s[:max_chars].rstrip() + "\n...[truncated]"


def extract_clean_domain(url: str | None) -> str | None:
    if not url:
        return None
    h = (urlparse(url).hostname or "").lower().strip()
    return h[4:] if h.startswith("www.") else (h or None)


async def _extract_github(client: httpx.AsyncClient, url: str, token: str | None, max_chars: int) -> ExtractionResult | None:
    parts = [p for p in urlparse(url).path.strip("/").split("/") if p]
    if len(parts) < 2:
        return None
    owner, repo = parts[0], parts[1]
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "hn-feed-collector/0.2"}
    if token:
        headers["Authorization"] = f"Bearer {token}"

    async def gh_get(path: str) -> dict | None:
        r = await client.get(f"https://api.github.com/repos/{owner}/{repo}{path}", headers=headers, timeout=15.0)
        return r.json() if r.status_code == 200 else None

    try:
        if len(parts) == 2:
            meta, readme = await gh_get(""), await gh_get("/readme")
            chunks: list[str] = []
            if meta:
                chunks.append(f"Repository: {owner}/{repo} ({meta.get('language') or ''}, {meta.get('stargazers_count')} stars)\n{meta.get('description') or ''}")
            if readme and readme.get("content"):
                chunks.append(base64.b64decode(readme["content"]).decode("utf-8", errors="replace"))
            combined = "\n\n".join(chunks).strip()
            return ExtractionResult(status="github", text=_cap(combined, max_chars)) if len(combined) >= MIN_CHARS else None
        if len(parts) >= 4 and parts[2] in {"issues", "pull"} and parts[3].isdigit():
            d = await gh_get(f"/issues/{parts[3]}")
            if d and len(txt := f"{d.get('title', '')}\n\n{d.get('body') or ''}".strip()) >= 80:
                return ExtractionResult(status="github", text=_cap(txt, max_chars))
        if len(parts) >= 5 and parts[2] == "releases" and parts[3] == "tag":
            d = await gh_get(f"/releases/tags/{parts[4]}")
            if d and len(txt := f"Release {d.get('name') or parts[4]}\n\n{d.get('body') or ''}".strip()) >= 80:
                return ExtractionResult(status="github", text=_cap(txt, max_chars))
    except Exception as exc:
        logger.debug("GitHub API fallback for %s: %s", url, exc)
    return None


async def extract_article(
    client: httpx.AsyncClient,
    url: str | None,
    story_text: str | None,
    github_token: str | None = None,
    max_chars: int = 0,
) -> ExtractionResult:
    if not url:
        cleaned = clean_html_text(story_text or "")
        return ExtractionResult(status="hn_text", text=_cap(cleaned, max_chars) if cleaned else "")

    host, path = extract_clean_domain(url) or "", urlparse(url).path.lower()
    if host in MEDIA_DOMAINS or any(host.endswith("." + d) for d in MEDIA_DOMAINS) or path.endswith(MEDIA_EXTS):
        return ExtractionResult(status="restricted", reason="media_only")

    if host == "github.com":
        if gh := await _extract_github(client, url, github_token, max_chars):
            return gh

    is_pdf = path.endswith(".pdf") or (host == "arxiv.org" and path.startswith("/pdf/"))
    limit = MAX_PDF_BYTES if is_pdf else MAX_HTML_BYTES
    try:
        async with client.stream("GET", url, headers={"User-Agent": UA, "Accept-Language": "en-US,en;q=0.9"}, follow_redirects=True, timeout=20.0) as resp:
            status, ctype = resp.status_code, (resp.headers.get("content-type") or "").lower()
            buf = bytearray()
            if status < 400:
                async for chunk in resp.aiter_bytes():
                    buf.extend(chunk)
                    if len(buf) > limit:
                        break
    except httpx.TimeoutException:
        return ExtractionResult(status="restricted", reason="timeout")
    except Exception:
        return ExtractionResult(status="restricted", reason="fetch_error")

    if status in {401, 402, 403, 429, 451}:
        return ExtractionResult(status="restricted", reason="paywall_or_403")
    if status >= 400 or not buf:
        return ExtractionResult(status="restricted", reason=f"http_{status}")

    if is_pdf or "application/pdf" in ctype:
        try:
            with pymupdf.open(stream=bytes(buf), filetype="pdf") as doc:
                text = "\n\n".join(t for page in doc if (t := page.get_text("text").strip()))
            return ExtractionResult(status="pdf", text=_cap(text, max_chars)) if len(text) >= MIN_CHARS else ExtractionResult(status="restricted", reason="pdf_empty")
        except Exception:
            return ExtractionResult(status="restricted", reason="pdf_parse_error")

    extracted = trafilatura.extract(buf.decode("utf-8", errors="replace"), url=url, include_comments=False, include_tables=True, favor_precision=True)
    if extracted and len(extracted.strip()) >= MIN_CHARS:
        return ExtractionResult(status="html", text=_cap(extracted, max_chars))
    return ExtractionResult(status="restricted", reason="paywall_or_403")
