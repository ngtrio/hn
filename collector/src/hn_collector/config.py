from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

PROMPT_VERSION = "v2.1"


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
