from __future__ import annotations

import asyncio
import logging
import re
import time
from datetime import datetime, timezone

import httpx

from .config import CollectorConfig
from .extractor import clean_html_text, extract_clean_domain
from .models import HnCandidate, HnType, RawCommentNode

logger = logging.getLogger(__name__)
ALGOLIA_SEARCH = "https://hn.algolia.com/api/v1/search_by_date"
ALGOLIA_SEARCH_QUERY = "https://hn.algolia.com/api/v1/search"
ALGOLIA_ITEM = "https://hn.algolia.com/api/v1/items/{}"
SKIP_TEXTS = {"[deleted]", "[dead]", "[flagged]"}


def _str(d: dict, key: str) -> str | None:
    return (d.get(key) or "").strip() or None


def parse_hn_external_id(raw: str) -> str:
    s = raw.strip()
    if s.isdigit():
        return s
    m = re.match(r"^hn:(\d+)$", s, re.IGNORECASE)
    if m:
        return m.group(1)
    for pat in (r"[?&]id=(\d+)", r"/post/hn:(\d+)", r"/items?/(\d+)"):
        m = re.search(pat, s, re.IGNORECASE)
        if m:
            return m.group(1)
    raise ValueError(f"Invalid Hacker News item identifier: {raw!r}")


def classify_hn_type(tags: list[str], title: str) -> HnType | None:
    s = {t.lower() for t in tags}
    t_low = title.lower()
    if "job" in s:
        return None
    if "show_hn" in s or t_low.startswith("show hn:"):
        return "show_hn"
    if "ask_hn" in s or t_low.startswith("ask hn:"):
        return "ask_hn"
    if "poll" in s:
        return "poll"
    return "story" if "story" in s else None


def _iso(epoch: int | float | None) -> str:
    return datetime.fromtimestamp(float(epoch), tz=timezone.utc).isoformat() if epoch else datetime.now(timezone.utc).isoformat()


async def discover_candidates(client: httpx.AsyncClient, cfg: CollectorConfig) -> list[HnCandidate]:
    cutoff = int(time.time()) - cfg.lookback_hours * 3600

    async def query(tags: str, min_pts: int) -> list[dict]:
        r = await client.get(
            ALGOLIA_SEARCH,
            params={"tags": tags, "numericFilters": f"created_at_i>{cutoff},points>={min_pts}", "hitsPerPage": 100},
            timeout=15.0,
        )
        r.raise_for_status()
        return r.json().get("hits", [])

    batches = await asyncio.gather(
        query("(story,poll)", cfg.story_min_points),
        query("show_hn", cfg.show_hn_min_points),
        query("ask_hn", cfg.ask_hn_min_points),
        return_exceptions=True,
    )

    dedup: dict[str, HnCandidate] = {}
    for res in batches:
        if isinstance(res, Exception):
            logger.warning("Algolia discovery failed: %s", res)
            continue
        for hit in res:
            oid, title = str(hit.get("objectID") or "").strip(), (hit.get("title") or "").strip()
            hn_type = classify_hn_type(hit.get("_tags") or [], title) if oid and title else None
            if not hn_type:
                continue
            url = _str(hit, "url")
            cand = HnCandidate(
                external_id=oid,
                hn_type=hn_type,
                title_original=title,
                url=url,
                discussion_url=f"https://news.ycombinator.com/item?id={oid}",
                domain=extract_clean_domain(url),
                author=_str(hit, "author"),
                score=int(hit.get("points") or 0),
                num_comments=int(hit.get("num_comments") or 0),
                published_at=hit.get("created_at") or _iso(hit.get("created_at_i")),
                story_text=_str(hit, "story_text"),
            )
            if oid not in dedup or cand.score > dedup[oid].score:
                dedup[oid] = cand

    return sorted(dedup.values(), key=lambda c: c.published_at, reverse=True)


def _parse_comment(raw: dict) -> RawCommentNode | None:
    cid = str(raw.get("id") or "").strip()
    if not cid:
        return None
    author, text = _str(raw, "author"), _str(raw, "text")
    children = [n for ch in (raw.get("children") or []) if (n := _parse_comment(ch)) is not None]
    if not (author and text):
        if not children:
            return None
        return RawCommentNode(
            id=cid,
            author=author or "deleted",
            created_at=raw.get("created_at") or _iso(raw.get("created_at_i")),
            text="[deleted]",
            children=children,
        )
    return RawCommentNode(
        id=cid,
        author=author,
        created_at=raw.get("created_at") or _iso(raw.get("created_at_i")),
        text=text,
        children=children,
    )


def _count_valid_comments(nodes: list[RawCommentNode]) -> int:
    total = 0
    for n in nodes:
        txt = clean_html_text(n.text)
        if txt and txt.lower() not in SKIP_TEXTS:
            total += 1
        total += _count_valid_comments(n.children)
    return total


async def fetch_live_metrics(
    client: httpx.AsyncClient, external_ids: list[str]
) -> dict[str, tuple[int, int]]:
    """Batch-fetch live (score, num_comments) from Algolia for tracked HN items."""
    unique = list(dict.fromkeys(oid.strip() for oid in external_ids if oid.strip().isdigit()))
    out: dict[str, tuple[int, int]] = {}
    if not unique:
        return out

    for i in range(0, len(unique), 40):
        chunk = unique[i : i + 40]
        tags = "(" + ",".join(f"story_{oid}" for oid in chunk) + ")"
        try:
            r = await client.get(
                ALGOLIA_SEARCH_QUERY,
                params={"tags": tags, "hitsPerPage": len(chunk)},
                timeout=15.0,
            )
            r.raise_for_status()
            for hit in r.json().get("hits", []):
                oid = str(hit.get("objectID") or "").strip()
                if oid in chunk:
                    out[oid] = (int(hit.get("points") or 0), int(hit.get("num_comments") or 0))
        except Exception as exc:
            logger.warning("Algolia tracked metrics batch failed: %s", exc)

    missing = [oid for oid in unique if oid not in out][:20]
    for oid in missing:
        try:
            r = await client.get(ALGOLIA_ITEM.format(oid), timeout=15.0)
            r.raise_for_status()
            d = r.json() or {}
            roots = [n for c in (d.get("children") or []) if (n := _parse_comment(c)) is not None]
            out[oid] = (int(d.get("points") or 0), _count_valid_comments(roots))
        except Exception as exc:
            logger.warning("Algolia fallback metrics failed for %s: %s", oid, exc)

    return out


async def fetch_comment_tree(client: httpx.AsyncClient, external_id: str) -> tuple[str | None, list[RawCommentNode]]:
    r = await client.get(ALGOLIA_ITEM.format(external_id), timeout=20.0)
    r.raise_for_status()
    d = r.json() or {}
    return _str(d, "text"), [n for c in (d.get("children") or []) if (n := _parse_comment(c)) is not None]


async def fetch_single_item(
    client: httpx.AsyncClient, raw_id: str
) -> tuple[HnCandidate, str | None, list[RawCommentNode]]:
    ext_id = parse_hn_external_id(raw_id)
    r = await client.get(ALGOLIA_ITEM.format(ext_id), timeout=20.0)
    r.raise_for_status()
    d = r.json() or {}

    if d.get("type") == "comment" and d.get("story_id"):
        ext_id = str(d["story_id"])
        r = await client.get(ALGOLIA_ITEM.format(ext_id), timeout=20.0)
        r.raise_for_status()
        d = r.json() or {}

    oid = str(d.get("id") or ext_id).strip()
    title = (d.get("title") or "").strip()
    item_type = str(d.get("type") or "story").strip()
    hn_type = classify_hn_type([item_type], title) if oid and title else None
    if not hn_type:
        raise ValueError(f"HN item {ext_id} is not a supported story/poll (type={item_type!r}, title={title!r})")

    story_text = _str(d, "text")
    roots = [n for c in (d.get("children") or []) if (n := _parse_comment(c)) is not None]
    valid_comments = _count_valid_comments(roots)
    url = _str(d, "url")

    cand = HnCandidate(
        external_id=oid,
        hn_type=hn_type,
        title_original=title,
        url=url,
        discussion_url=f"https://news.ycombinator.com/item?id={oid}",
        domain=extract_clean_domain(url),
        author=_str(d, "author"),
        score=int(d.get("points") or 0),
        num_comments=max(int(d.get("num_comments") or 0), valid_comments),
        published_at=d.get("created_at") or _iso(d.get("created_at_i")),
        story_text=story_text,
    )
    return cand, story_text, roots


def format_comment_tree(raw_roots: list[RawCommentNode], max_chars: int = 0) -> tuple[str, dict[int, RawCommentNode]]:
    """Clean HTML and number the full HN comment tree in native HN order without truncating individual comments."""
    lines: list[str] = []
    ref_index: dict[int, RawCommentNode] = {}
    total = 0

    def walk(node: RawCommentNode, depth: int) -> bool:
        nonlocal total
        text = clean_html_text(node.text)
        if not text or text.lower() in SKIP_TEXTS:
            return all(walk(child, depth) for child in node.children)
        ref = len(ref_index) + 1
        line = f"{'  ' * depth}[{ref}] (@{node.author}) {text}"
        if max_chars > 0 and total + len(line) + 1 > max_chars and lines:
            return False
        lines.append(line)
        total += len(line) + 1
        ref_index[ref] = RawCommentNode(id=node.id, author=node.author, created_at=node.created_at, text=text)
        return all(walk(child, depth + 1) for child in node.children)

    for root in raw_roots:
        if not walk(root, 0):
            break

    return "\n".join(lines), ref_index
