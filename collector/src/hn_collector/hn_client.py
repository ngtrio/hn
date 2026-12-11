from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timezone
from urllib.parse import urlparse

import httpx

from .config import CollectorConfig
from .models import HnCandidate, HnType, RawCommentNode

logger = logging.getLogger(__name__)
ALGOLIA_SEARCH = "https://hn.algolia.com/api/v1/search_by_date"
ALGOLIA_ITEM = "https://hn.algolia.com/api/v1/items/{}"
FIREBASE_ITEM = "https://hacker-news.firebaseio.com/v0/item/{}.json"


def extract_clean_domain(url: str | None) -> str | None:
    if not url:
        return None
    host = (urlparse(url).hostname or "").lower().strip()
    return host[4:] if host.startswith("www.") else (host or None)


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
            url = (hit.get("url") or "").strip() or None
            cand = HnCandidate(
                external_id=oid,
                hn_type=hn_type,
                title_original=title,
                url=url,
                discussion_url=f"https://news.ycombinator.com/item?id={oid}",
                domain=extract_clean_domain(url),
                author=(hit.get("author") or "").strip() or None,
                score=int(hit.get("points") or 0),
                num_comments=int(hit.get("num_comments") or 0),
                published_at=hit.get("created_at") or _iso(hit.get("created_at_i")),
                story_text=(hit.get("story_text") or "").strip() or None,
            )
            if oid not in dedup or cand.score > dedup[oid].score:
                dedup[oid] = cand

    return sorted(dedup.values(), key=lambda c: c.published_at, reverse=True)


def _parse_comment(raw: dict) -> RawCommentNode | None:
    cid, author, text = str(raw.get("id") or "").strip(), (raw.get("author") or "").strip(), (raw.get("text") or "").strip()
    if not (cid and author and text):
        return None
    children = [n for ch in (raw.get("children") or []) if (n := _parse_comment(ch)) is not None]
    return RawCommentNode(id=cid, author=author, created_at=raw.get("created_at") or _iso(raw.get("created_at_i")), text=text, children=children)


async def fetch_comment_tree(client: httpx.AsyncClient, external_id: str) -> tuple[str | None, list[RawCommentNode]]:
    try:
        r = await client.get(ALGOLIA_ITEM.format(external_id), timeout=15.0)
        r.raise_for_status()
        d = r.json() or {}
        return (d.get("text") or "").strip() or None, [n for c in (d.get("children") or []) if (n := _parse_comment(c)) is not None]
    except Exception as exc:
        logger.warning("Algolia items/%s failed (%s), falling back to Firebase", external_id, exc)
        root = (await client.get(FIREBASE_ITEM.format(external_id), timeout=12.0)).json() or {}

        async def fetch_kid(kid: int) -> RawCommentNode | None:
            try:
                d = (await client.get(FIREBASE_ITEM.format(kid), timeout=10.0)).json() or {}
                if d.get("deleted") or d.get("dead") or not d.get("text") or not d.get("by"):
                    return None
                return RawCommentNode(id=str(d["id"]), author=str(d["by"]), created_at=_iso(d.get("time")), text=str(d["text"]))
            except Exception:
                return None

        kids = await asyncio.gather(*(fetch_kid(k) for k in (root.get("kids") or [])[:30]))
        return (root.get("text") or "").strip() or None, [n for n in kids if n is not None]
