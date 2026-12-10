from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass
from typing import TypeVar

from openai import AsyncOpenAI
from pydantic import BaseModel, ValidationError

from .config import CollectorConfig
from .models import (
    ExtractionResult,
    HnCandidate,
    HydratedCommentThread,
    LlmFullOutput,
    LlmRefreshOutput,
    LlmThreadNodePick,
    RawCommentNode,
)
from .prompts import (
    FULL_SYSTEM_PROMPT,
    REFRESH_SYSTEM_PROMPT,
    build_full_user_prompt,
    build_refresh_user_prompt,
)

logger = logging.getLogger(__name__)

T = TypeVar("T", bound=BaseModel)

_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


@dataclass
class LlmUsage:
    calls: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0


def strip_json_fences(raw: str) -> str:
    text = raw.strip()
    if text.startswith("```"):
        text = _FENCE_RE.sub("", text).strip()
    return text


def hydrate_featured_threads(
    picks: list[LlmThreadNodePick],
    node_index: dict[str, RawCommentNode],
) -> list[HydratedCommentThread]:
    """Hydrate LLM-selected `{id, zh}` translations strictly against real Algolia nodes."""
    seen: set[str] = set()

    def build(pick: LlmThreadNodePick) -> HydratedCommentThread | None:
        cid = str(pick.id).strip()
        if not cid or cid in seen or cid not in node_index:
            return None
        zh = pick.zh.strip()
        if not zh:
            return None
        seen.add(cid)
        real = node_index[cid]
        hydrated_replies: list[HydratedCommentThread] = []
        for reply in pick.replies[:3]:
            child = build(reply)
            if child is not None:
                hydrated_replies.append(child)
        return HydratedCommentThread(
            id=real.id,
            author=real.author,
            created_at=real.created_at,
            zh=zh,
            en=real.text,
            replies=hydrated_replies,
        )

    out: list[HydratedCommentThread] = []
    for pick in picks[:3]:
        node = build(pick)
        if node is not None:
            out.append(node)
    return out


class LlmSynthesizer:
    def __init__(self, config: CollectorConfig) -> None:
        self.config = config
        self.client = AsyncOpenAI(
            api_key=config.openai_api_key,
            base_url=config.openai_base_url,
            timeout=60.0,
            max_retries=2,
        )

    async def _call_json(
        self,
        system_prompt: str,
        user_prompt: str,
        schema_cls: type[T],
        usage: LlmUsage,
    ) -> T:
        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ]
        last_error: Exception | None = None
        for attempt in range(2):
            resp = await self.client.chat.completions.create(
                model=self.config.openai_model,
                messages=messages,  # type: ignore[arg-type]
                response_format={"type": "json_object"},
                temperature=0.2,
            )
            usage.calls += 1
            if resp.usage:
                usage.prompt_tokens += int(resp.usage.prompt_tokens or 0)
                usage.completion_tokens += int(resp.usage.completion_tokens or 0)

            content = resp.choices[0].message.content or ""
            try:
                parsed = json.loads(strip_json_fences(content))
                return schema_cls.model_validate(parsed)
            except (json.JSONDecodeError, ValidationError) as exc:
                last_error = exc
                logger.warning("LLM JSON validation failed (attempt %d): %s", attempt + 1, exc)
                messages.append({"role": "assistant", "content": content})
                messages.append(
                    {
                        "role": "user",
                        "content": f"Your previous output failed JSON schema validation: {exc}. Return ONLY valid JSON matching the exact schema.",
                    }
                )

        assert last_error is not None
        raise last_error

    async def synthesize_full(
        self,
        candidate: HnCandidate,
        extraction: ExtractionResult,
        comment_transcript: str,
        node_index: dict[str, RawCommentNode],
        usage: LlmUsage,
    ) -> tuple[LlmFullOutput, list[HydratedCommentThread]]:
        user_prompt = build_full_user_prompt(candidate, extraction, comment_transcript)
        out = await self._call_json(FULL_SYSTEM_PROMPT, user_prompt, LlmFullOutput, usage)
        # Enforce hard anti-hallucination invariant in code as well as prompt
        if extraction.status == "restricted":
            out.article_points_zh = []
        threads = hydrate_featured_threads(out.featured_threads, node_index)
        return out, threads

    async def synthesize_refresh(
        self,
        candidate: HnCandidate,
        comment_transcript: str,
        node_index: dict[str, RawCommentNode],
        usage: LlmUsage,
    ) -> tuple[LlmRefreshOutput, list[HydratedCommentThread]]:
        user_prompt = build_refresh_user_prompt(candidate, comment_transcript)
        out = await self._call_json(REFRESH_SYSTEM_PROMPT, user_prompt, LlmRefreshOutput, usage)
        threads = hydrate_featured_threads(out.featured_threads, node_index)
        return out, threads
