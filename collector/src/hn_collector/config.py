from __future__ import annotations

import os
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

_REMOTE_CASTS: dict[str, Any] = {
    "story_min_points": lambda v: int(round(float(v))),
    "show_hn_min_points": lambda v: int(round(float(v))),
    "ask_hn_min_points": lambda v: int(round(float(v))),
    "lookback_hours": lambda v: int(round(float(v))),
    "refresh_min_new_comments": lambda v: int(round(float(v))),
    "refresh_min_interval_hours": float,
    "max_items_per_run": lambda v: int(round(float(v))),
}


def load_dotenv(path: Path | None = None) -> None:
    for p in ([path] if path else [Path(".env"), Path("collector/.env")]):
        if p and p.is_file():
            for line in p.read_text(encoding="utf-8").splitlines():
                s = line.strip()
                if s and not s.startswith("#") and "=" in s:
                    k, _, v = s.partition("=")
                    os.environ.setdefault(k.strip(), v.strip().strip("\"'"))
            break


def _env(name: str, cast, default=None):
    raw = os.environ.get(name, "").strip()
    return cast(raw) if raw else default


@dataclass(frozen=True)
class CollectorConfig:
    ingest_api_url: str = field(default_factory=lambda: _env("INGEST_API_URL", str, "http://localhost:4173").rstrip("/"))
    ingest_api_token: str = field(default_factory=lambda: _env("INGEST_API_TOKEN", str, ""))
    openai_api_key: str = field(default_factory=lambda: _env("OPENAI_API_KEY", str, ""))
    openai_base_url: str = field(default_factory=lambda: _env("OPENAI_BASE_URL", str, "https://api.openai.com/v1").rstrip("/"))
    openai_model: str = field(default_factory=lambda: _env("OPENAI_MODEL", str, "gpt-4o-mini"))
    openai_reasoning_effort: str | None = field(default_factory=lambda: _env("OPENAI_REASONING_EFFORT", str))
    openai_temperature: float | None = field(default_factory=lambda: _env("OPENAI_TEMPERATURE", float))
    github_token: str | None = field(default_factory=lambda: _env("GITHUB_TOKEN", str))
    concurrency: int = field(default_factory=lambda: max(1, _env("CONCURRENCY", int, 4)))
    max_context_chars: int = field(default_factory=lambda: _env("MAX_CONTEXT_CHARS", int, 0))

    # Thresholds managed via /admin (D1 collector_settings); defaults used for local --dry-run / fallback
    story_min_points: int = 100
    show_hn_min_points: int = 50
    ask_hn_min_points: int = 50
    lookback_hours: int = 48
    refresh_min_new_comments: int = 30
    refresh_min_interval_hours: float = 2.0
    max_items_per_run: int = 20

    @classmethod
    def from_env(cls) -> CollectorConfig:
        load_dotenv()
        return cls()

    def with_remote_settings(self, settings: dict[str, Any] | None) -> CollectorConfig:
        if not settings:
            return self
        patch: dict[str, Any] = {}
        for key, cast in _REMOTE_CASTS.items():
            if (val := settings.get(key)) is not None:
                try:
                    patch[key] = cast(val)
                except (TypeError, ValueError):
                    pass
        return replace(self, **patch) if patch else self
