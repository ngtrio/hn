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
) -> TriageAction:
    if existing is None:
        return TriageAction.NEW

    now_utc = now or datetime.now(timezone.utc)
    cur, last = candidate.num_comments, existing.last_summarized_comments
    if existing.comment_refresh_count == 0:
        try:
            dt = datetime.fromisoformat(existing.ingested_at.replace("Z", "+00:00"))
            age_h = max(0.0, (now_utc - (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc))).total_seconds() / 3600)
        except ValueError:
            age_h = 0.0
        if (cur >= 50 or age_h >= 6.0) and cur >= last + 15:
            return TriageAction.REFRESH_COMMENTS
    elif existing.comment_refresh_count == 1 and cur >= 150 and cur >= int(last * 1.8):
        return TriageAction.REFRESH_COMMENTS

    return TriageAction.METRICS_ONLY
