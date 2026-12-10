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

ALGOLIA_SEARCH_URL = "https://hn.algolia.com/api/v1/search_by_date"
ALGOLIA_ITEM_URL = "https://hn.algolia.com/api/v1/items/{item_id}"
FIREBASE_ITEM_URL = "https://hacker-news.firebaseio.com/v0/item/{item_id}.json"


def extract_clean_domain(url: str | None) -> str | None:
    if not url:
        return None
    try:
        host = (urlparse(url).hostname or "").lower().strip()
        if host.startswith("www."):
            host = host[4:]
        return host or None
    except Exception:
        return None


def classify_hn_type(tags: list[str], title: str) -> HnType | None:
    tag_set = set(tags)
    if "job" in tag_set:
        return None
    if "show_hn" in tag_set or title.startswith("Show HN:"):
        return "show_hn"
    if "ask_hn" in tag_set or title.startswith("Ask HN:"):
        return "ask_hn"
    if "poll" in tag_set:
        return "poll"
    if "story" in tag_set:
        return "story"
    return None


def _iso_from_epoch(epoch: int | float | None) -> str:
    if not epoch:
        return datetime.now(timezone.utc).isoformat()
    return datetime.fromtimestamp(float(epoch), tz=timezone.utc).isoformat()


async def _fetch_algolia_query(
    client: httpx.AsyncClient,
    tags: str,
    min_points: int,
    cutoff_epoch: int,
) -> list[dict]:
    params = {
        "tags": tags,
        "numericFilters": f"created_at_i>{cutoff_epoch},points>={min_points}",
        "hitsPerPage": 100,
    }
    resp = await client.get(ALGOLIA_SEARCH_URL, params=params, timeout=15.0)
    resp.raise_for_status()
    return resp.json().get("hits", [])


async def discover_candidates(
    client: httpx.AsyncClient,
    config: CollectorConfig,
) -> list[HnCandidate]:
    cutoff = int(time.time()) - config.lookback_hours * 3600
    queries = [
        _fetch_algolia_query(client, "(story,poll)", config.story_min_points, cutoff),
        _fetch_algolia_query(client, "show_hn", config.show_hn_min_points, cutoff),
        _fetch_algolia_query(client, "ask_hn", config.ask_hn_min_points, cutoff),
    ]
    results = await asyncio.gather(*queries, return_exceptions=True)

    dedup: dict[str, HnCandidate] = {}
    for res in results:
        if isinstance(res, Exception):
            logger.warning("Algolia discovery query failed: %s", res)
            continue
        for hit in res:
            object_id = str(hit.get("objectID") or "").strip()
            title = (hit.get("title") or "").strip()
            if not object_id or not title:
                continue
            hn_type = classify_hn_type(hit.get("_tags") or [], title)
            if hn_type is None:
                continue

            url = (hit.get("url") or "").strip() or None
            candidate = HnCandidate(
                external_id=object_id,
                hn_type=hn_type,
                title_original=title,
                url=url,
                discussion_url=f"https://news.ycombinator.com/item?id={object_id}",
                domain=extract_clean_domain(url),
                author=(hit.get("author") or "").strip() or None,
                score=int(hit.get("points") or 0),
                num_comments=int(hit.get("num_comments") or 0),
                published_at=hit.get("created_at") or _iso_from_epoch(hit.get("created_at_i")),
                story_text=(hit.get("story_text") or "").strip() or None,
            )
            existing = dedup.get(object_id)
            if existing is None or candidate.score > existing.score:
                dedup[object_id] = candidate

    candidates = list(dedup.values())
    candidates.sort(key=lambda c: c.published_at, reverse=True)
    return candidates


def _parse_algolia_comment(raw: dict) -> RawCommentNode | None:
    cid = str(raw.get("id") or "").strip()
    author = (raw.get("author") or "").strip()
    text = (raw.get("text") or "").strip()
    if not cid or not author or not text:
        return None
    children: list[RawCommentNode] = []
    for child in raw.get("children") or []:
        parsed = _parse_algolia_comment(child)
        if parsed is not None:
            children.append(parsed)
    return RawCommentNode(
        id=cid,
        author=author,
        created_at=raw.get("created_at") or _iso_from_epoch(raw.get("created_at_i")),
        text=text,
        children=children,
    )


async def _fetch_firebase_tree(
    client: httpx.AsyncClient,
    external_id: str,
) -> tuple[str | None, list[RawCommentNode]]:
    root_resp = await client.get(FIREBASE_ITEM_URL.format(item_id=external_id), timeout=12.0)
    root_resp.raise_for_status()
    root = root_resp.json() or {}
    story_text = (root.get("text") or "").strip() or None
    kid_ids = (root.get("kids") or [])[:30]

    async def fetch_one(cid: int) -> RawCommentNode | None:
        try:
            r = await client.get(FIREBASE_ITEM_URL.format(item_id=cid), timeout=10.0)
            r.raise_for_status()
            d = r.json() or {}
            if d.get("deleted") or d.get("dead") or not d.get("text") or not d.get("by"):
                return None
            return RawCommentNode(
                id=str(d["id"]),
                author=str(d["by"]),
                created_at=_iso_from_epoch(d.get("time")),
                text=str(d["text"]),
                children=[],
            )
        except Exception:
            return None

    nodes = await asyncio.gather(*(fetch_one(kid) for kid in kid_ids))
    return story_text, [n for n in nodes if n is not None]


async def fetch_comment_tree(
    client: httpx.AsyncClient,
    external_id: str,
) -> tuple[str | None, list[RawCommentNode]]:
    """Fetch nested HN comment tree from Algolia, falling back to Firebase on failure."""
    try:
        resp = await client.get(ALGOLIA_ITEM_URL.format(item_id=external_id), timeout=15.0)
        resp.raise_for_status()
        data = resp.json() or {}
        story_text = (data.get("text") or "").strip() or None
        children: list[RawCommentNode] = []
        for raw_child in data.get("children") or []:
            parsed = _parse_algolia_comment(raw_child)
            if parsed is not None:
                children.append(parsed)
        return story_text, children
    except Exception as exc:
        logger.warning("Algolia items/%s failed (%s), falling back to Firebase", external_id, exc)
        return await _fetch_firebase_tree(client, external_id)
