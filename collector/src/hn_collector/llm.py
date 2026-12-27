from __future__ import annotations

import asyncio
import inspect
import json
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, TypeVar

from openai import AsyncOpenAI
from pydantic import BaseModel

from .config import CollectorConfig
from .extractor import clean_html_text
from .hn_client import SKIP_TEXTS
from .models import (
    ExtractionResult,
    HnCandidate,
    HydratedCommentThread,
    LlmArticleOutput,
    LlmCommentsOutput,
    LlmCommentTranslationBatch,
    LlmFeaturedThreadPick,
    LlmRestrictedOutput,
    LlmThreadNodePick,
    RawCommentNode,
)

logger = logging.getLogger(__name__)
T = TypeVar("T", bound=BaseModel)

_HEAD = "You are a senior Chinese technical editor"
_JSON_ONLY = "Output STRICT valid JSON only (no markdown fences)."
_STYLE = "Write crisp, idiomatic Simplified Chinese; keep standard tech terms (SQLite, ASIC, Rust, LLM, etc.) in English."
_CATEGORY_RULE = "category (EXACTLY ONE): ai | programming | systems | opensource | web | data | security | hardware | business | science | culture | other."
_STANCE_RULE = "stance (EXACTLY ONE): insight (practitioner experience, deep breakdown, OP clarification) | skeptical (critique/pushback) | debate (active clash of opposing views inside the thread) | support (endorsement) | related (history, alternatives, tangent)."
_COMMENTS_RULES = f"""- `comment_consensus_zh`: 1-2 sentences capturing overall community sentiment and the primary axis of debate.
- `featured_threads`: select 2-5 highest-signal discussion threads (`{{stance, summary_zh, ref, zh, replies:[{{ref, zh}}]}}`) using ONLY exact integer `[N]` refs from the tree.
  - `{_STANCE_RULE}`
  - `summary_zh`: 1 crisp Chinese sentence summarizing the core takeaway or clash of this thread.
  - Prioritize domain practitioners' first-hand experience, OP (author) replies, and substantive multi-level exchanges covering complementary angles; naturally respect HN's top-down ordering.
  - Translate each selected comment faithfully and completely into natural Simplified Chinese."""
_THREADS_SCHEMA = '"comment_consensus_zh":"","featured_threads":[{"stance":"insight","summary_zh":"","ref":1,"zh":"","replies":[{"ref":2,"zh":""}]}]'

ARTICLE_SYSTEM_PROMPT = f"""{_HEAD} summarizing a Hacker News article for engineers. {_JSON_ONLY}
Rules:
- {_STYLE}
- `title_zh`: accurate, punchy Chinese title. `tldr_zh`: 1 concise Chinese sentence capturing the core takeaway.
- `{_CATEGORY_RULE}` `tags`: 1-3 specific topic tags.
- `article_points_zh`: 2-8 concrete, high-signal technical takeaways proportional to article length and depth. Ground strictly in the provided article text; never fabricate facts.
JSON: {{"title_zh":"","tldr_zh":"","category":"","tags":[""],"article_points_zh":[""]}}"""

COMMENTS_SYSTEM_PROMPT = f"""{_HEAD} analyzing a full Hacker News discussion tree for engineers. {_JSON_ONLY}
Rules:
- {_STYLE}
{_COMMENTS_RULES}
JSON: {{{_THREADS_SCHEMA}}}"""

RESTRICTED_SYSTEM_PROMPT = f"""{_HEAD} summarizing a Hacker News submission whose original article could not be fetched (paywall/media/restricted). {_JSON_ONLY}
Rules:
- {_STYLE}
- NEVER invent or guess original article content. Base everything strictly on the submission title and HN comments.
- `title_zh`: accurate Chinese title. `tldr_zh`: 1 concise sentence prefixed with "（基于 HN 讨论）".
- `{_CATEGORY_RULE}` `tags`: 1-3 specific topic tags.
{_COMMENTS_RULES}
JSON: {{"title_zh":"","tldr_zh":"","category":"","tags":[""],{_THREADS_SCHEMA}}}"""

FULL_TRANSLATE_SYSTEM_PROMPT = f"""{_HEAD} translating a full Hacker News discussion thread into idiomatic Simplified Chinese for engineers. {_JSON_ONLY}
Rules:
- {_STYLE}
- Translate EVERY `[N]` comment in `=== TARGET COMMENTS ===` faithfully and completely into natural Simplified Chinese. Preserve technical nuance, code/commands, URLs, and tone; do NOT summarize or truncate.
- Lines starting with `(context:` are read-only parent context to disambiguate replies; do NOT output entries for context lines.
- Return an exact `ref` entry for every `[N]` target comment.
JSON: {{"translations":[{{"ref":1,"zh":""}}]}}"""

FULL_BATCH_MAX_ITEMS = 25
FULL_BATCH_MAX_CHARS = 10_000


@dataclass
class LlmUsage:
    calls: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0


@dataclass
class _FlatCommentEntry:
    ref: int
    node_id: str
    author: str
    text: str
    parent_author: str | None = None
    parent_snippet: str | None = None
    parent_ref: int | None = None


def hydrate_featured_threads(
    picks: list[LlmFeaturedThreadPick], ref_index: dict[int, RawCommentNode]
) -> list[HydratedCommentThread]:
    seen: set[int] = set()

    def build(pick: LlmThreadNodePick, *, top: bool = False) -> HydratedCommentThread | None:
        zh, real = pick.zh.strip(), ref_index.get(pick.ref)
        if not real or not zh or pick.ref in seen:
            return None
        seen.add(pick.ref)
        stance = pick.stance if top and isinstance(pick, LlmFeaturedThreadPick) else None
        summary = pick.summary_zh.strip() or None if top and isinstance(pick, LlmFeaturedThreadPick) else None
        return HydratedCommentThread(
            id=real.id, author=real.author, created_at=real.created_at, zh=zh, en=real.text,
            stance=stance, summary_zh=summary,
            replies=[c for r in pick.replies[:6] if (c := build(r)) is not None],
        )

    return [n for p in picks[:5] if (n := build(p, top=True)) is not None]


def _prepare_full_comment_entries(
    raw_roots: list[RawCommentNode],
) -> tuple[list[_FlatCommentEntry], dict[str, tuple[int | None, str]]]:
    entries: list[_FlatCommentEntry] = []
    by_id: dict[str, tuple[int | None, str]] = {}

    def walk(node: RawCommentNode, parent_ref: int | None, parent_author: str | None, parent_snippet: str | None) -> None:
        cleaned = clean_html_text(node.text)
        if not cleaned or cleaned.lower() in SKIP_TEXTS:
            by_id[node.id] = (None, "")
            for ch in node.children:
                walk(ch, parent_ref, parent_author, parent_snippet)
            return
        ref = len(entries) + 1
        by_id[node.id] = (ref, cleaned)
        entries.append(
            _FlatCommentEntry(
                ref=ref,
                node_id=node.id,
                author=node.author,
                text=cleaned,
                parent_author=parent_author,
                parent_snippet=parent_snippet,
                parent_ref=parent_ref,
            )
        )
        snippet = cleaned[:140].replace("\n", " ")
        for ch in node.children:
            walk(ch, ref, node.author, snippet)

    for root in raw_roots:
        walk(root, None, None, None)

    return entries, by_id


def _chunk_comment_entries(
    entries: list[_FlatCommentEntry],
    max_items: int = FULL_BATCH_MAX_ITEMS,
    max_chars: int = FULL_BATCH_MAX_CHARS,
) -> list[list[_FlatCommentEntry]]:
    batches: list[list[_FlatCommentEntry]] = []
    cur: list[_FlatCommentEntry] = []
    cur_chars = 0
    for e in entries:
        cost = len(e.text) + 32
        if cur and (len(cur) >= max_items or cur_chars + cost > max_chars):
            batches.append(cur)
            cur = []
            cur_chars = 0
        cur.append(e)
        cur_chars += cost
    if cur:
        batches.append(cur)
    return batches


def _hydrate_full_tree(
    raw_roots: list[RawCommentNode],
    by_id: dict[str, tuple[int | None, str]],
    zh_map: dict[int, str],
) -> tuple[list[HydratedCommentThread], int]:
    count = 0

    def build(node: RawCommentNode) -> HydratedCommentThread | None:
        nonlocal count
        replies = [child_out for ch in node.children if (child_out := build(ch)) is not None]
        ref, cleaned = by_id.get(node.id, (None, ""))
        if ref is None:
            if not replies:
                return None
            return HydratedCommentThread(
                id=node.id,
                author=node.author or "deleted",
                created_at=node.created_at,
                zh="（该条父评论已删除）",
                en="[deleted]",
                replies=replies,
            )
        count += 1
        zh = (zh_map.get(ref) or "").strip() or cleaned
        return HydratedCommentThread(
            id=node.id,
            author=node.author,
            created_at=node.created_at,
            zh=zh,
            en=cleaned,
            replies=replies,
        )

    tree = [out for r in raw_roots if (out := build(r)) is not None]
    return tree, count


def _build_cached_zh_map(existing_threads: list[dict[str, Any]] | None) -> dict[tuple[str, str], str]:
    cached: dict[tuple[str, str], str] = {}
    if not existing_threads:
        return cached

    def walk(nodes: list[dict[str, Any]]) -> None:
        for node in nodes:
            if not isinstance(node, dict):
                continue
            cid = str(node.get("id") or "").strip()
            en = str(node.get("en") or "").strip()
            zh = str(node.get("zh") or "").strip()
            if cid and en and zh and zh != en and en.lower() not in SKIP_TEXTS:
                cached[(cid, en)] = zh
            replies = node.get("replies")
            if isinstance(replies, list):
                walk(replies)

    walk(existing_threads)
    return cached


ProgressCallback = Callable[[int, int], Awaitable[None] | None]


class LlmSynthesizer:
    def __init__(self, config: CollectorConfig) -> None:
        self.config = config
        self.client = AsyncOpenAI(api_key=config.openai_api_key, base_url=config.openai_base_url, timeout=180.0, max_retries=2)

    def _build_kwargs(self, messages: list[dict[str, str]]) -> dict[str, Any]:
        kw: dict[str, Any] = {"model": self.config.openai_model, "messages": messages, "response_format": {"type": "json_object"}}
        if self.config.openai_temperature is not None:
            kw["temperature"] = self.config.openai_temperature
        if self.config.openai_reasoning_effort:
            kw["reasoning_effort"] = self.config.openai_reasoning_effort
        return kw

    async def _call_json(self, system: str, user: str, schema: type[T], usage: LlmUsage) -> T:
        msgs = [{"role": "system", "content": system}, {"role": "user", "content": user}]
        resp = await self.client.chat.completions.create(**self._build_kwargs(msgs))
        usage.calls += 1
        if resp.usage:
            usage.prompt_tokens += int(resp.usage.prompt_tokens or 0)
            usage.completion_tokens += int(resp.usage.completion_tokens or 0)
        return schema.model_validate(json.loads(resp.choices[0].message.content or ""))

    async def summarize_article(self, c: HnCandidate, article_text: str, usage: LlmUsage) -> LlmArticleOutput:
        user = f"Title: {c.title_original}\nType: {c.hn_type} | Domain: {c.domain or 'HN'} | Author: {c.author or 'unknown'}\n\n=== ARTICLE ===\n{article_text}"
        return await self._call_json(ARTICLE_SYSTEM_PROMPT, user, LlmArticleOutput, usage)

    async def analyze_comments(
        self, c: HnCandidate, transcript: str, ref_index: dict[int, RawCommentNode], usage: LlmUsage,
    ) -> tuple[str, list[HydratedCommentThread]]:
        if not transcript:
            return "", []
        user = f"Title: {c.title_original}\nOP: @{c.author or 'unknown'} | Score: {c.score} pts, {c.num_comments} comments\n\n=== HN COMMENTS ===\n{transcript}"
        out = await self._call_json(COMMENTS_SYSTEM_PROMPT, user, LlmCommentsOutput, usage)
        return out.comment_consensus_zh, hydrate_featured_threads(out.featured_threads, ref_index)

    async def synthesize_restricted(
        self, c: HnCandidate, ext: ExtractionResult, transcript: str, ref_index: dict[int, RawCommentNode], usage: LlmUsage,
    ) -> tuple[LlmRestrictedOutput, list[HydratedCommentThread]]:
        user = f"Title: {c.title_original}\nType: {c.hn_type} | Domain: {c.domain or 'HN'} | OP: @{c.author or 'unknown'}\nScore: {c.score} pts, {c.num_comments} comments | reason: {ext.reason or 'restricted'}\n\n=== HN COMMENTS ===\n{transcript or '(No comments yet)'}"
        out = await self._call_json(RESTRICTED_SYSTEM_PROMPT, user, LlmRestrictedOutput, usage)
        return out, hydrate_featured_threads(out.featured_threads, ref_index)

    async def translate_full_comments(
        self,
        c: HnCandidate,
        raw_roots: list[RawCommentNode],
        usage: LlmUsage,
        *,
        existing_threads: list[dict[str, Any]] | None = None,
        on_progress: ProgressCallback | None = None,
    ) -> tuple[list[HydratedCommentThread], int]:
        entries, by_id = _prepare_full_comment_entries(raw_roots)
        total = len(entries)
        if total == 0:
            return [], 0

        cached = _build_cached_zh_map(existing_threads)
        zh_map: dict[int, str] = {}
        to_translate: list[_FlatCommentEntry] = []
        for e in entries:
            hit = cached.get((e.node_id, e.text))
            if hit:
                zh_map[e.ref] = hit
            else:
                to_translate.append(e)

        done_count = len(zh_map)
        if on_progress:
            res = on_progress(done_count, total)
            if inspect.isawaitable(res):
                await res

        if not to_translate:
            logger.info("Full comment cache hit 100%% for %s (%d comments reused)", c.item_id, total)
            return _hydrate_full_tree(raw_roots, by_id, zh_map)

        logger.info(
            "Translating comments for %s: total=%d reused=%d new_or_edited=%d",
            c.item_id, total, done_count, len(to_translate),
        )
        batches = _chunk_comment_entries(to_translate)
        sem = asyncio.Semaphore(max(1, self.config.concurrency))

        def format_batch(batch: list[_FlatCommentEntry]) -> str:
            in_batch = {e.ref for e in batch}
            lines: list[str] = []
            for e in batch:
                if e.parent_ref and e.parent_ref not in in_batch and e.parent_author and e.parent_snippet:
                    lines.append(f'(context: reply to @{e.parent_author}: "{e.parent_snippet}")')
                lines.append(f"[{e.ref}] (@{e.author}) {e.text}")
            header = f"Story Title: {c.title_original}\nOP: @{c.author or 'unknown'}\n\n=== TARGET COMMENTS ==="
            return f"{header}\n" + "\n\n".join(lines)

        async def run_batch(batch: list[_FlatCommentEntry]) -> None:
            nonlocal done_count
            async with sem:
                out = await self._call_json(FULL_TRANSLATE_SYSTEM_PROMPT, format_batch(batch), LlmCommentTranslationBatch, usage)
                got = {item.ref: item.zh.strip() for item in out.translations if item.zh.strip()}
                missing = [e for e in batch if e.ref not in got]
                if missing:
                    try:
                        retry_out = await self._call_json(
                            FULL_TRANSLATE_SYSTEM_PROMPT,
                            format_batch(missing),
                            LlmCommentTranslationBatch,
                            usage,
                        )
                        for item in retry_out.translations:
                            if item.zh.strip():
                                got[item.ref] = item.zh.strip()
                    except Exception as exc:
                        logger.warning("Retry for %d missing comment translations failed: %s", len(missing), exc)

                for e in batch:
                    if e.ref in got:
                        zh_map[e.ref] = got[e.ref]

                done_count += len(batch)
                if on_progress:
                    res = on_progress(done_count, total)
                    if inspect.isawaitable(res):
                        await res

        await asyncio.gather(*(run_batch(b) for b in batches))
        if not zh_map:
            raise RuntimeError("Full comment translation returned zero translated items")

        return _hydrate_full_tree(raw_roots, by_id, zh_map)
