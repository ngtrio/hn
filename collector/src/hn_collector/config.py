from __future__ import annotations

import os
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

PROMPT_VERSION = "v2.3"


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
    story_min_points: int = field(default_factory=lambda: _env("STORY_MIN_POINTS", int, 100))
    show_hn_min_points: int = field(default_factory=lambda: _env("SHOW_HN_MIN_POINTS", int, 50))
    ask_hn_min_points: int = field(default_factory=lambda: _env("ASK_HN_MIN_POINTS", int, 50))
    lookback_hours: int = field(default_factory=lambda: _env("LOOKBACK_HOURS", int, 48))
    refresh_min_new_comments: int = field(default_factory=lambda: _env("REFRESH_MIN_NEW_COMMENTS", int, 30))
    refresh_min_interval_hours: float = field(default_factory=lambda: _env("REFRESH_MIN_INTERVAL_HOURS", float, 2.0))
    max_items_per_run: int = field(default_factory=lambda: _env("MAX_ITEMS_PER_RUN", int, 20))
    concurrency: int = field(default_factory=lambda: max(1, _env("CONCURRENCY", int, 4)))
    max_context_chars: int = field(default_factory=lambda: _env("MAX_CONTEXT_CHARS", int, 0))
    prompt_version: str = PROMPT_VERSION

    @classmethod
    def from_env(cls) -> CollectorConfig:
        load_dotenv()
        return cls()

    def with_remote_settings(self, settings: dict[str, Any]) -> CollectorConfig:
        if not settings:
            return self
        int_fields = {
            "story_min_points": (1, 5000),
            "show_hn_min_points": (1, 5000),
            "ask_hn_min_points": (1, 5000),
            "lookback_hours": (1, 720),
            "refresh_min_new_comments": (1, 2000),
            "max_items_per_run": (1, 100),
        }
        patch: dict[str, Any] = {}
        for key, (lo, hi) in int_fields.items():
            if key in settings and settings[key] is not None:
                try:
                    patch[key] = max(lo, min(hi, int(round(float(settings[key])))))
                except (TypeError, ValueError):
                    pass
        if "refresh_min_interval_hours" in settings and settings["refresh_min_interval_hours"] is not None:
            try:
                patch["refresh_min_interval_hours"] = max(0.1, min(168.0, float(settings["refresh_min_interval_hours"])))
            except (TypeError, ValueError):
                pass
        return replace(self, **patch) if patch else self
