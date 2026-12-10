from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum

from .models import ExistingItemState, HnCandidate


class TriageAction(str, Enum):
    NEW = "NEW"
    REFRESH_COMMENTS = "REFRESH_COMMENTS"
    METRICS_ONLY = "METRICS_ONLY"


def _age_hours(iso_ts: str, now: datetime) -> float:
    try:
        dt = datetime.fromisoformat(iso_ts.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return max(0.0, (now - dt).total_seconds() / 3600.0)
    except ValueError:
        return 0.0


def decide_action(
    candidate: HnCandidate,
    existing: ExistingItemState | None,
    now: datetime | None = None,
) -> TriageAction:
    """State machine determining NEW vs REFRESH_COMMENTS vs METRICS_ONLY."""
    if existing is None:
        return TriageAction.NEW

    now_utc = now or datetime.now(timezone.utc)
    refresh_count = existing.comment_refresh_count
    cur_comments = candidate.num_comments
    last_comments = existing.last_summarized_comments

    if refresh_count == 0:
        age_h = _age_hours(existing.ingested_at, now_utc)
        if (cur_comments >= 50 or age_h >= 6.0) and cur_comments >= last_comments + 15:
            return TriageAction.REFRESH_COMMENTS
    elif refresh_count == 1:
        if cur_comments >= 150 and cur_comments >= int(last_comments * 1.8):
            return TriageAction.REFRESH_COMMENTS

    return TriageAction.METRICS_ONLY
