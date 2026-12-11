from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

PROMPT_VERSION = "v1.0"

# Fallback per-1M token prices in USD for rough cost observability & circuit breaking.
MODEL_PRICING_PER_1M: dict[str, tuple[float, float]] = {
    "gpt-4o-mini": (0.15, 0.60),
    "gpt-4.1-mini": (0.40, 1.60),
    "gpt-4.1-nano": (0.10, 0.40),
    "gpt-5-mini": (0.25, 2.00),
    "deepseek-chat": (0.27, 1.10),
    "gemini-2.5-flash": (0.15, 0.60),
    "gemini-2.0-flash": (0.10, 0.40),
}


def load_dotenv(path: Path | None = None) -> None:
    """Minimal .env loader (does not overwrite existing environment variables)."""
    candidates = [path] if path else [Path(".env"), Path("collector/.env")]
    for candidate in candidates:
        if candidate and candidate.is_file():
            for raw_line in candidate.read_text(encoding="utf-8").splitlines():
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, _, value = line.partition("=")
                key = key.strip()
                value = value.strip().strip('"').strip("'")
                if key and key not in os.environ:
                    os.environ[key] = value
            break


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return float(raw)
    except ValueError:
        return default


def _env_opt_float(name: str) -> float | None:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return None
    try:
        return float(raw)
    except ValueError:
        return None


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.environ.get(name, "").strip().lower()
    if not raw:
        return default
    return raw in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class CollectorConfig:
    ingest_api_url: str
    ingest_api_token: str
    openai_api_key: str
    openai_base_url: str
    openai_model: str
    openai_stream: bool
    openai_reasoning_effort: str | None
    openai_temperature: float | None
    github_token: str | None
    story_min_points: int
    show_hn_min_points: int
    ask_hn_min_points: int
    lookback_hours: int
    max_llm_calls_per_run: int
    max_llm_calls_per_day: int
    max_daily_cost_usd: float
    input_cost_per_1m: float | None
    output_cost_per_1m: float | None
    prompt_version: str = PROMPT_VERSION

    @classmethod
    def from_env(cls) -> CollectorConfig:
        load_dotenv()
        in_cost = os.environ.get("LLM_INPUT_COST_PER_1M", "").strip()
        out_cost = os.environ.get("LLM_OUTPUT_COST_PER_1M", "").strip()
        return cls(
            ingest_api_url=os.environ.get("INGEST_API_URL", "http://localhost:4173").rstrip("/"),
            ingest_api_token=os.environ.get("INGEST_API_TOKEN", "").strip(),
            openai_api_key=os.environ.get("OPENAI_API_KEY", "").strip(),
            openai_base_url=os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/"),
            openai_model=os.environ.get("OPENAI_MODEL", "gpt-4o-mini").strip(),
            openai_stream=_env_bool("OPENAI_STREAM", False),
            openai_reasoning_effort=os.environ.get("OPENAI_REASONING_EFFORT", "").strip() or None,
            openai_temperature=_env_opt_float("OPENAI_TEMPERATURE"),
            github_token=os.environ.get("GITHUB_TOKEN", "").strip() or None,
            story_min_points=_env_int("STORY_MIN_POINTS", 100),
            show_hn_min_points=_env_int("SHOW_HN_MIN_POINTS", 50),
            ask_hn_min_points=_env_int("ASK_HN_MIN_POINTS", 50),
            lookback_hours=_env_int("LOOKBACK_HOURS", 48),
            max_llm_calls_per_run=_env_int("MAX_LLM_CALLS_PER_RUN", 20),
            max_llm_calls_per_day=_env_int("MAX_LLM_CALLS_PER_DAY", 120),
            max_daily_cost_usd=_env_float("MAX_DAILY_COST_USD", 0.50),
            input_cost_per_1m=float(in_cost) if in_cost else None,
            output_cost_per_1m=float(out_cost) if out_cost else None,
        )

    def estimate_cost_usd(self, prompt_tokens: int, completion_tokens: int) -> float:
        if self.input_cost_per_1m is not None and self.output_cost_per_1m is not None:
            in_rate, out_rate = self.input_cost_per_1m, self.output_cost_per_1m
        else:
            model_l = self.openai_model.lower()
            in_rate, out_rate = (0.20, 0.80)
            for prefix, rates in MODEL_PRICING_PER_1M.items():
                if prefix in model_l:
                    in_rate, out_rate = rates
                    break
        return (prompt_tokens / 1_000_000.0) * in_rate + (completion_tokens / 1_000_000.0) * out_rate
