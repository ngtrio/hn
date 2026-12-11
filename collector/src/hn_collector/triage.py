from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum

from .models import ExistingItemState, HnCandidate


class TriageAction(str, Enum):
    NEW = "NEW"
    REFRESH_COMMENTS = "REFRESH_COMMENTS"
    METRICS_ONLY = "METRICS_ONLY"


def decide_action(
    candidate: HnCandidate,
    existing: ExistingItemState | None,
    now: datetime | None = None,
    *,
    min_new_comments: int = 30,
    min_interval_hours: float = 2.0,
) -> TriageAction:
    if existing is None:
        return TriageAction.NEW

    now_utc = now or datetime.now(timezone.utc)
    if candidate.num_comments - existing.last_summarized_comments >= min_new_comments:
        ref_ts = existing.last_comment_refreshed_at or existing.ingested_at
        dt = datetime.fromisoformat(ref_ts.replace("Z", "+00:00"))
        elapsed_h = (now_utc - (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc))).total_seconds() / 3600.0
        if elapsed_h >= min_interval_hours:
            return TriageAction.REFRESH_COMMENTS

    return TriageAction.METRICS_ONLY
