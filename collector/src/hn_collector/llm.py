from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, TypeVar

from openai import AsyncOpenAI
from pydantic import BaseModel

from .config import CollectorConfig
from .models import (
    ExtractionResult, HnCandidate, HydratedCommentThread, HydratedPerspective,
    LlmArticleOutput, LlmCommentsOutput, LlmPerspectivePick, LlmRestrictedOutput,
    LlmThreadNodePick, RawCommentNode,
)

T = TypeVar("T", bound=BaseModel)

CATEGORY_RULE = "category (EXACTLY ONE): ai | programming | systems | opensource | web | data | security | hardware | business | science | culture | other."

ARTICLE_SYSTEM_PROMPT = f"""You are a senior Chinese technical editor summarizing a Hacker News article for engineers. Output STRICT valid JSON only (no markdown fences).
Rules:
1. Write crisp, idiomatic Simplified Chinese; keep standard tech terms (SQLite, ASIC, Rust, LLM, etc.) in English.
2. `title_zh`: accurate, punchy Chinese title.
3. `tldr_zh`: 1 concise Chinese sentence capturing the core takeaway.
4. `{CATEGORY_RULE}`
5. `tags`: 1-3 specific topic tags.
6. `article_points_zh`: 2-8 concrete, high-signal technical takeaways proportional to article length and depth. Ground strictly in the provided article text; never fabricate facts.
JSON: {{"title_zh":"","tldr_zh":"","category":"","tags":[""],"article_points_zh":[""]}}"""

COMMENTS_SYSTEM_PROMPT = """You are a senior Chinese technical editor analyzing a full Hacker News discussion tree for engineers. Output STRICT valid JSON only (no markdown fences).
Rules:
1. Write crisp, idiomatic Simplified Chinese; keep standard tech terms in English.
2. `comment_consensus_zh`: 1-2 sentences capturing the overall community sentiment and primary axis of debate.
3. `comment_perspectives`: 2-6 diverse, substantive viewpoints (`ref`: exact integer from `[N]`, `stance`: insight|support|skeptical|related, 1-sentence `summary_zh`).
4. `featured_threads`: select 2-5 highest-signal discussion threads (`{ref, zh, replies:[{ref, zh}]}`) using ONLY exact integer `[N]` refs from the tree.
   Selection criteria:
   - Prioritize domain practitioners' first-hand experience and OP (author) replies.
   - Prioritize substantive back-and-forth exchanges (preserve meaningful multi-level replies, not just isolated one-liners).
   - Cover complementary angles rather than repeating the same praise; naturally respect HN's top-down ordering.
   - Translate each selected comment faithfully and completely into natural Simplified Chinese.
JSON: {"comment_consensus_zh":"","comment_perspectives":[{"ref":1,"stance":"insight","summary_zh":""}],"featured_threads":[{"ref":1,"zh":"","replies":[{"ref":2,"zh":""}]}]}"""

RESTRICTED_SYSTEM_PROMPT = f"""You are a senior Chinese technical editor summarizing a Hacker News submission whose original article could not be fetched (paywall/media/restricted). Output STRICT valid JSON only (no markdown fences).
Rules:
1. Write crisp, idiomatic Simplified Chinese; keep standard tech terms in English.
2. NEVER invent or guess original article content. Base everything strictly on the submission title and HN comments.
3. `title_zh`: accurate Chinese title. `tldr_zh`: 1 concise sentence prefixed with "（基于 HN 讨论）".
4. `{CATEGORY_RULE}`
5. `tags`: 1-3 specific topic tags.
6. `comment_consensus_zh`: 1-2 sentences on overall sentiment & key debate.
7. `comment_perspectives`: 2-6 substantive viewpoints (`ref`: exact integer from `[N]`, `stance`: insight|support|skeptical|related, 1-sentence `summary_zh`).
8. `featured_threads`: select 2-5 highest-signal discussion threads (`{{ref, zh, replies:[{{ref, zh}}]}}`) prioritizing practitioners, OP replies, and substantive debates; translate faithfully and completely.
JSON: {{"title_zh":"","tldr_zh":"","category":"","tags":[""],"comment_consensus_zh":"","comment_perspectives":[{{"ref":1,"stance":"insight","summary_zh":""}}],"featured_threads":[{{"ref":1,"zh":"","replies":[{{"ref":2,"zh":""}}]}}]}}"""


@dataclass
class LlmUsage:
    calls: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0


def hydrate_perspectives(picks: list[LlmPerspectivePick], ref_index: dict[int, RawCommentNode]) -> list[HydratedPerspective]:
    seen: set[int] = set()
    out: list[HydratedPerspective] = []
    for p in picks[:8]:
        summary = p.summary_zh.strip()
        real = ref_index.get(p.ref)
        if not real or not summary or p.ref in seen:
            continue
        seen.add(p.ref)
        out.append(HydratedPerspective(stance=p.stance, author=real.author, comment_id=real.id, summary_zh=summary))
    return out


def hydrate_featured_threads(picks: list[LlmThreadNodePick], ref_index: dict[int, RawCommentNode]) -> list[HydratedCommentThread]:
    seen: set[int] = set()

    def build(pick: LlmThreadNodePick) -> HydratedCommentThread | None:
        zh, real = pick.zh.strip(), ref_index.get(pick.ref)
        if not real or not zh or pick.ref in seen:
            return None
        seen.add(pick.ref)
        return HydratedCommentThread(
            id=real.id, author=real.author, created_at=real.created_at, zh=zh, en=real.text,
            replies=[c for r in pick.replies[:6] if (c := build(r)) is not None],
        )

    return [n for p in picks[:5] if (n := build(p)) is not None]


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

    async def _complete_once(self, messages: list[dict[str, str]], usage: LlmUsage) -> str:
        resp = await self.client.chat.completions.create(**self._build_kwargs(messages))
        usage.calls += 1
        if resp.usage:
            usage.prompt_tokens += int(resp.usage.prompt_tokens or 0)
            usage.completion_tokens += int(resp.usage.completion_tokens or 0)
        return resp.choices[0].message.content or ""

    async def _call_json(self, system: str, user: str, schema: type[T], usage: LlmUsage) -> T:
        raw = await self._complete_once([{"role": "system", "content": system}, {"role": "user", "content": user}], usage)
        return schema.model_validate(json.loads(raw))

    async def summarize_article(self, c: HnCandidate, article_text: str, usage: LlmUsage) -> LlmArticleOutput:
        user = f"Title: {c.title_original}\nType: {c.hn_type} | Domain: {c.domain or 'HN'} | Author: {c.author or 'unknown'}\n\n=== ARTICLE ===\n{article_text}"
        return await self._call_json(ARTICLE_SYSTEM_PROMPT, user, LlmArticleOutput, usage)

    async def analyze_comments(
        self, c: HnCandidate, transcript: str, ref_index: dict[int, RawCommentNode], usage: LlmUsage,
    ) -> tuple[str, list[HydratedPerspective], list[HydratedCommentThread]]:
        if not transcript:
            return "", [], []
        user = f"Title: {c.title_original}\nOP: @{c.author or 'unknown'} | Score: {c.score} pts, {c.num_comments} comments\n\n=== HN COMMENTS ===\n{transcript}"
        out = await self._call_json(COMMENTS_SYSTEM_PROMPT, user, LlmCommentsOutput, usage)
        return out.comment_consensus_zh, hydrate_perspectives(out.comment_perspectives, ref_index), hydrate_featured_threads(out.featured_threads, ref_index)

    async def synthesize_restricted(
        self, c: HnCandidate, ext: ExtractionResult, transcript: str, ref_index: dict[int, RawCommentNode], usage: LlmUsage,
    ) -> tuple[LlmRestrictedOutput, list[HydratedPerspective], list[HydratedCommentThread]]:
        user = f"Title: {c.title_original}\nType: {c.hn_type} | Domain: {c.domain or 'HN'} | OP: @{c.author or 'unknown'}\nScore: {c.score} pts, {c.num_comments} comments | reason: {ext.reason or 'restricted'}\n\n=== HN COMMENTS ===\n{transcript or '(No comments yet)'}"
        out = await self._call_json(RESTRICTED_SYSTEM_PROMPT, user, LlmRestrictedOutput, usage)
        return out, hydrate_perspectives(out.comment_perspectives, ref_index), hydrate_featured_threads(out.featured_threads, ref_index)
