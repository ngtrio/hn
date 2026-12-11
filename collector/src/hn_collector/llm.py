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
        timeout = 120.0 if (config.openai_stream or config.openai_reasoning_effort) else 60.0
        self.client = AsyncOpenAI(
            api_key=config.openai_api_key,
            base_url=config.openai_base_url,
            timeout=timeout,
            max_retries=2,
        )

    def _build_completion_kwargs(
        self,
        messages: list[dict[str, str]],
        *,
        stream: bool = False,
        include_stream_usage: bool = True,
    ) -> dict[str, Any]:
        kwargs: dict[str, Any] = {
            "model": self.config.openai_model,
            "messages": messages,
            "response_format": {"type": "json_object"},
        }
        if self.config.openai_temperature is not None:
            kwargs["temperature"] = self.config.openai_temperature
        if self.config.openai_reasoning_effort:
            kwargs["reasoning_effort"] = self.config.openai_reasoning_effort
        if stream:
            kwargs["stream"] = True
            if include_stream_usage:
                kwargs["stream_options"] = {"include_usage": True}
        return kwargs

    async def _complete_once(
        self,
        messages: list[dict[str, str]],
        usage: LlmUsage,
    ) -> str:
        if not self.config.openai_stream:
            kwargs = self._build_completion_kwargs(messages, stream=False)
            resp = await self.client.chat.completions.create(**kwargs)
            usage.calls += 1
            if resp.usage:
                usage.prompt_tokens += int(resp.usage.prompt_tokens or 0)
                usage.completion_tokens += int(resp.usage.completion_tokens or 0)
            return resp.choices[0].message.content or ""

        kwargs = self._build_completion_kwargs(messages, stream=True, include_stream_usage=True)
        try:
            stream = await self.client.chat.completions.create(**kwargs)
        except BadRequestError as exc:
            if "stream_options" not in str(exc).lower():
                raise
            logger.debug("Endpoint rejected stream_options, retrying stream without it")
            kwargs = self._build_completion_kwargs(
                messages, stream=True, include_stream_usage=False
            )
            stream = await self.client.chat.completions.create(**kwargs)

        usage.calls += 1
        parts: list[str] = []
        async for chunk in stream:
            if getattr(chunk, "usage", None):
                usage.prompt_tokens += int(chunk.usage.prompt_tokens or 0)
                usage.completion_tokens += int(chunk.usage.completion_tokens or 0)
            choices = getattr(chunk, "choices", None) or []
            if choices:
                delta = getattr(choices[0], "delta", None)
                text = getattr(delta, "content", None) if delta is not None else None
                if text:
                    parts.append(text)
        return "".join(parts)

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
            content = await self._complete_once(messages, usage)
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
