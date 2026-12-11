from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, TypeVar

from openai import AsyncOpenAI
from pydantic import BaseModel

from .config import CollectorConfig
from .models import (
    ExtractionResult, HnCandidate, HydratedCommentThread, HydratedPerspective,
    LlmFullOutput, LlmPerspectivePick, LlmRefreshOutput, LlmThreadNodePick, RawCommentNode,
)

T = TypeVar("T", bound=BaseModel)

FULL_SYSTEM_PROMPT = """You are a senior Chinese technical editor curating Hacker News for engineers. Output STRICT valid JSON only (no markdown fences).
Rules:
1. Idiomatic Simplified Chinese; keep tech terms (SQLite, ASIC, Rust, LLM) in English.
2. `title_zh`: accurate punchy Chinese title. `tldr_zh`: 1 concise Chinese sentence.
3. `category` (EXACTLY ONE): ai | programming | systems | opensource | web | data | security | hardware | business | science | culture | other.
4. `tags`: 1-3 specific tags.
5. `article_points_zh`: 3-5 technical takeaways when article text exists. HARD RULE: if `extraction_status=="restricted"` or article text is empty, return `[]`, NEVER invent article content, and prefix `tldr_zh` with "（基于 HN 讨论）".
6. `comment_consensus_zh`: 1-2 sentences on overall HN sentiment & key debate.
7. `comment_perspectives`: 2-4 real viewpoints (`ref`: exact integer number from `[N]` in comments, `stance`: insight|support|skeptical|related, 1-sentence `summary_zh`).
8. `featured_threads`: 2-3 highest-signal threads (`{ref, zh, replies:[{ref, zh}]}`) using ONLY exact integer `[N]` refs from comments.
JSON: {"title_zh":"","tldr_zh":"","category":"","tags":[""],"article_points_zh":[""],"comment_consensus_zh":"","comment_perspectives":[{"ref":1,"stance":"insight","summary_zh":""}],"featured_threads":[{"ref":1,"zh":"","replies":[{"ref":2,"zh":""}]}]}"""

REFRESH_SYSTEM_PROMPT = """You are a senior Chinese technical editor refreshing HN community discussion insights. Output STRICT valid JSON only (no markdown fences).
Rules:
1. Idiomatic Simplified Chinese; keep tech terms in English.
2. `comment_consensus_zh`: 1-2 sentences on overall sentiment & key debate.
3. `comment_perspectives`: 2-4 real viewpoints (`ref`: exact integer `[N]` from comments, `stance`: insight|support|skeptical|related, 1-sentence `summary_zh`).
4. `featured_threads`: 2-3 highest-signal threads (`{ref, zh, replies:[{ref, zh}]}`) using ONLY exact integer `[N]` refs from comments.
JSON: {"comment_consensus_zh":"","comment_perspectives":[{"ref":1,"stance":"insight","summary_zh":""}],"featured_threads":[{"ref":1,"zh":"","replies":[{"ref":2,"zh":""}]}]}"""


@dataclass
class LlmUsage:
    calls: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0


def hydrate_perspectives(picks: list[LlmPerspectivePick], ref_index: dict[int, RawCommentNode]) -> list[HydratedPerspective]:
    seen: set[int] = set()
    out: list[HydratedPerspective] = []
    for p in picks[:6]:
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
            replies=[c for r in pick.replies[:3] if (c := build(r)) is not None],
        )

    return [n for p in picks[:3] if (n := build(p)) is not None]


class LlmSynthesizer:
    def __init__(self, config: CollectorConfig) -> None:
        self.config = config
        self.client = AsyncOpenAI(api_key=config.openai_api_key, base_url=config.openai_base_url, timeout=120.0, max_retries=2)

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

    async def synthesize_full(
        self, c: HnCandidate, ext: ExtractionResult, transcript: str,
        ref_index: dict[int, RawCommentNode], usage: LlmUsage,
    ) -> tuple[LlmFullOutput, list[HydratedPerspective], list[HydratedCommentThread]]:
        body = ext.text if ext.status != "restricted" and ext.text else "(NO ARTICLE BODY — extraction_status=restricted; DO NOT GUESS)"
        user = f"Title: {c.title_original}\nType: {c.hn_type} | Domain: {c.domain or 'HN'} | Author: {c.author or 'unknown'}\nScore: {c.score} pts, {c.num_comments} comments | extraction_status: {ext.status} ({ext.reason or 'none'})\n\n=== ARTICLE ===\n{body}\n\n=== HN COMMENTS ===\n{transcript or '(None)'}"
        out = await self._call_json(FULL_SYSTEM_PROMPT, user, LlmFullOutput, usage)
        if ext.status == "restricted":
            out.article_points_zh = []
        return out, hydrate_perspectives(out.comment_perspectives, ref_index), hydrate_featured_threads(out.featured_threads, ref_index)

    async def synthesize_refresh(
        self, c: HnCandidate, transcript: str, ref_index: dict[int, RawCommentNode], usage: LlmUsage,
    ) -> tuple[LlmRefreshOutput, list[HydratedPerspective], list[HydratedCommentThread]]:
        user = f"Title: {c.title_original} ({c.score} pts, {c.num_comments} comments)\n\n=== HN COMMENTS ===\n{transcript or '(None)'}"
        out = await self._call_json(REFRESH_SYSTEM_PROMPT, user, LlmRefreshOutput, usage)
        return out, hydrate_perspectives(out.comment_perspectives, ref_index), hydrate_featured_threads(out.featured_threads, ref_index)
