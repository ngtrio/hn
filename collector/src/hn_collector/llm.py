from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, TypeVar

from openai import AsyncOpenAI
from pydantic import BaseModel

from .config import CollectorConfig
from .models import (
    ExtractionResult, HnCandidate, HydratedCommentThread,
    LlmArticleOutput, LlmCommentsOutput, LlmFeaturedThreadPick,
    LlmRestrictedOutput, LlmThreadNodePick, RawCommentNode,
)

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


@dataclass
class LlmUsage:
    calls: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0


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
