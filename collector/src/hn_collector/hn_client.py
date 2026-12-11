from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timezone

import httpx

from .config import CollectorConfig
from .extractor import clean_html_text, extract_clean_domain
from .models import HnCandidate, HnType, RawCommentNode

logger = logging.getLogger(__name__)
ALGOLIA_SEARCH = "https://hn.algolia.com/api/v1/search_by_date"
ALGOLIA_ITEM = "https://hn.algolia.com/api/v1/items/{}"
SKIP_TEXTS = {"[deleted]", "[dead]", "[flagged]"}


def _str(d: dict, key: str) -> str | None:
    return (d.get(key) or "").strip() or None


def classify_hn_type(tags: list[str], title: str) -> HnType | None:
    s = set(tags)
    if "job" in s:
        return None
    if "show_hn" in s or title.startswith("Show HN:"):
        return "show_hn"
    if "ask_hn" in s or title.startswith("Ask HN:"):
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
    cid, author, text = str(raw.get("id") or "").strip(), _str(raw, "author"), _str(raw, "text")
    if not (cid and author and text):
        return None
    children = [n for ch in (raw.get("children") or []) if (n := _parse_comment(ch)) is not None]
    return RawCommentNode(id=cid, author=author, created_at=raw.get("created_at") or _iso(raw.get("created_at_i")), text=text, children=children)


async def fetch_comment_tree(client: httpx.AsyncClient, external_id: str) -> tuple[str | None, list[RawCommentNode]]:
    r = await client.get(ALGOLIA_ITEM.format(external_id), timeout=15.0)
    r.raise_for_status()
    d = r.json() or {}
    return _str(d, "text"), [n for c in (d.get("children") or []) if (n := _parse_comment(c)) is not None]


def format_comment_tree(raw_roots: list[RawCommentNode], max_chars: int = 0) -> tuple[str, dict[int, RawCommentNode]]:
    """Clean HTML and number the full HN comment tree in native HN order without truncating individual comments."""
    lines: list[str] = []
    ref_index: dict[int, RawCommentNode] = {}
    total = 0

    def walk(node: RawCommentNode, depth: int) -> bool:
        nonlocal total
        text = clean_html_text(node.text)
        if not text or text.lower() in SKIP_TEXTS:
            return True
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
