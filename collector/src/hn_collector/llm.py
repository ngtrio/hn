from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass
from typing import Any, TypeVar

from openai import AsyncOpenAI, BadRequestError
from pydantic import BaseModel, ValidationError

from .config import CollectorConfig
from .models import (
    ExtractionResult, HnCandidate, HydratedCommentThread,
    LlmFullOutput, LlmRefreshOutput, LlmThreadNodePick, RawCommentNode,
)

logger = logging.getLogger(__name__)
T = TypeVar("T", bound=BaseModel)
_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)

FULL_SYSTEM_PROMPT = """You are a senior Chinese technical editor curating Hacker News for engineers. Output STRICT valid JSON only (no markdown fences).
Rules:
1. Idiomatic Simplified Chinese; keep tech terms (SQLite, ASIC, Rust, LLM) in English.
2. `title_zh`: accurate punchy Chinese title. `tldr_zh`: 1 concise Chinese sentence.
3. `category` (EXACTLY ONE): ai | programming | systems | opensource | web | data | security | hardware | business | science | culture | other.
4. `tags`: 1-3 specific tags.
5. `article_points_zh`: 3-5 technical takeaways when article text exists. HARD RULE: if `extraction_status=="restricted"` or article text is empty, return `[]`, NEVER invent article content, and prefix `tldr_zh` with "（基于 HN 讨论）".
6. `comment_consensus_zh`: 1-2 sentences on overall HN sentiment & key debate.
7. `comment_perspectives`: 2-4 real viewpoints (`stance`: insight|support|skeptical|related, exact `author`, exact `comment_id`, 1-sentence `summary_zh`).
8. `featured_threads`: 2-3 highest-signal threads (`{id, zh, replies:[{id, zh}]}`) using ONLY exact IDs from transcript.
JSON: {"title_zh":"","tldr_zh":"","category":"","tags":[""],"article_points_zh":[""],"comment_consensus_zh":"","comment_perspectives":[{"stance":"insight","author":"","comment_id":"","summary_zh":""}],"featured_threads":[{"id":"","zh":"","replies":[{"id":"","zh":""}]}]}"""

REFRESH_SYSTEM_PROMPT = """You are a senior Chinese technical editor refreshing HN community discussion insights. Output STRICT valid JSON only.
Rules: 1) `comment_consensus_zh`: 1-2 sentences. 2) `comment_perspectives`: 2-4 real viewpoints (`stance`: insight|support|skeptical|related, exact `author`, exact `comment_id`, `summary_zh`). 3) `featured_threads`: 2-3 threads (`{id, zh, replies:[{id, zh}]}`) using ONLY exact IDs from transcript.
JSON: {"comment_consensus_zh":"","comment_perspectives":[{"stance":"insight","author":"","comment_id":"","summary_zh":""}],"featured_threads":[{"id":"","zh":"","replies":[{"id":"","zh":""}]}]}"""


@dataclass
class LlmUsage:
    calls: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0


def hydrate_featured_threads(picks: list[LlmThreadNodePick], node_index: dict[str, RawCommentNode]) -> list[HydratedCommentThread]:
    seen: set[str] = set()

    def build(pick: LlmThreadNodePick) -> HydratedCommentThread | None:
        cid, zh = str(pick.id).strip(), pick.zh.strip()
        if not cid or not zh or cid in seen or cid not in node_index:
            return None
        seen.add(cid)
        real = node_index[cid]
        return HydratedCommentThread(
            id=real.id, author=real.author, created_at=real.created_at, zh=zh, en=real.text,
            replies=[c for r in pick.replies[:3] if (c := build(r)) is not None],
        )

    return [n for p in picks[:3] if (n := build(p)) is not None]


class LlmSynthesizer:
    def __init__(self, config: CollectorConfig) -> None:
        self.config = config
        self.client = AsyncOpenAI(api_key=config.openai_api_key, base_url=config.openai_base_url, timeout=120.0, max_retries=2)

    def _build_kwargs(self, messages: list[dict[str, str]], *, include_usage: bool = True) -> dict[str, Any]:
        kw: dict[str, Any] = {"model": self.config.openai_model, "messages": messages, "response_format": {"type": "json_object"}, "stream": True}
        if include_usage:
            kw["stream_options"] = {"include_usage": True}
        if self.config.openai_temperature is not None:
            kw["temperature"] = self.config.openai_temperature
        if self.config.openai_reasoning_effort:
            kw["reasoning_effort"] = self.config.openai_reasoning_effort
        return kw

    async def _stream_once(self, messages: list[dict[str, str]], usage: LlmUsage) -> str:
        try:
            stream = await self.client.chat.completions.create(**self._build_kwargs(messages, include_usage=True))
        except BadRequestError as exc:
            if "stream_options" not in str(exc).lower():
                raise
            stream = await self.client.chat.completions.create(**self._build_kwargs(messages, include_usage=False))

        usage.calls += 1
        parts: list[str] = []
        async for chunk in stream:
            if getattr(chunk, "usage", None):
                usage.prompt_tokens += int(chunk.usage.prompt_tokens or 0)
                usage.completion_tokens += int(chunk.usage.completion_tokens or 0)
            choices = getattr(chunk, "choices", None) or []
            delta = getattr(choices[0], "delta", None) if choices else None
            if delta and getattr(delta, "content", None):
                parts.append(delta.content)
        return "".join(parts)

    async def _call_json(self, system: str, user: str, schema: type[T], usage: LlmUsage) -> T:
        msgs = [{"role": "system", "content": system}, {"role": "user", "content": user}]
        last_err: Exception | None = None
        for attempt in range(2):
            raw = await self._stream_once(msgs, usage)
            try:
                return schema.model_validate(json.loads(_FENCE_RE.sub("", raw.strip()).strip()))
            except (json.JSONDecodeError, ValidationError) as exc:
                last_err = exc
                logger.warning("LLM JSON validation failed (attempt %d): %s", attempt + 1, exc)
                msgs += [{"role": "assistant", "content": raw}, {"role": "user", "content": f"Validation error: {exc}. Return ONLY valid JSON."}]
        raise last_err  # type: ignore[misc]

    async def synthesize_full(
        self, c: HnCandidate, ext: ExtractionResult, transcript: str,
        node_index: dict[str, RawCommentNode], usage: LlmUsage,
    ) -> tuple[LlmFullOutput, list[HydratedCommentThread]]:
        body = ext.text if ext.status != "restricted" and ext.text else "(NO ARTICLE BODY — extraction_status=restricted; DO NOT GUESS)"
        user = f"Title: {c.title_original}\nType: {c.hn_type} | Domain: {c.domain or 'HN'} | Author: {c.author or 'unknown'}\nScore: {c.score} pts, {c.num_comments} comments | extraction_status: {ext.status} ({ext.reason or 'none'})\n\n=== ARTICLE ===\n{body}\n\n=== HN COMMENTS ===\n{transcript or '(None)'}"
        out = await self._call_json(FULL_SYSTEM_PROMPT, user, LlmFullOutput, usage)
        if ext.status == "restricted":
            out.article_points_zh = []
        return out, hydrate_featured_threads(out.featured_threads, node_index)

    async def synthesize_refresh(
        self, c: HnCandidate, transcript: str, node_index: dict[str, RawCommentNode], usage: LlmUsage,
    ) -> tuple[LlmRefreshOutput, list[HydratedCommentThread]]:
        user = f"Title: {c.title_original} ({c.score} pts, {c.num_comments} comments)\n\n=== HN COMMENTS ===\n{transcript or '(None)'}"
        out = await self._call_json(REFRESH_SYSTEM_PROMPT, user, LlmRefreshOutput, usage)
        return out, hydrate_featured_threads(out.featured_threads, node_index)
