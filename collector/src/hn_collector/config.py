from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

PROMPT_VERSION = "v1.0"
MODEL_PRICING: dict[str, tuple[float, float]] = {
    "gpt-4o-mini": (0.15, 0.60), "gpt-4.1-mini": (0.40, 1.60), "gpt-4.1-nano": (0.10, 0.40),
    "gpt-5-mini": (0.25, 2.00), "deepseek-chat": (0.27, 1.10),
    "gemini-2.5-flash": (0.15, 0.60), "gemini-2.0-flash": (0.10, 0.40),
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
    try:
        return cast(raw) if raw else default
    except ValueError:
        return default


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
    max_llm_calls_per_run: int = field(default_factory=lambda: _env("MAX_LLM_CALLS_PER_RUN", int, 20))
    max_llm_calls_per_day: int = field(default_factory=lambda: _env("MAX_LLM_CALLS_PER_DAY", int, 120))
    max_daily_cost_usd: float = field(default_factory=lambda: _env("MAX_DAILY_COST_USD", float, 0.50))
    input_cost_per_1m: float | None = field(default_factory=lambda: _env("LLM_INPUT_COST_PER_1M", float))
    output_cost_per_1m: float | None = field(default_factory=lambda: _env("LLM_OUTPUT_COST_PER_1M", float))
    prompt_version: str = PROMPT_VERSION

    @classmethod
    def from_env(cls) -> CollectorConfig:
        load_dotenv()
        return cls()

    def estimate_cost_usd(self, prompt_tokens: int, completion_tokens: int) -> float:
        if self.input_cost_per_1m is not None and self.output_cost_per_1m is not None:
            in_r, out_r = self.input_cost_per_1m, self.output_cost_per_1m
        else:
            ml = self.openai_model.lower()
            in_r, out_r = next((r for k, r in MODEL_PRICING.items() if k in ml), (0.20, 0.80))
        return (prompt_tokens * in_r + completion_tokens * out_r) / 1_000_000.0
