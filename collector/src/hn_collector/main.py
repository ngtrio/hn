from __future__ import annotations

import argparse
import asyncio
import logging
import sys
import time
from datetime import datetime, timedelta, timezone

import httpx

from .comment_pruner import prune_comments
from .config import CollectorConfig
from .extractor import extract_article
from .hn_client import discover_candidates, fetch_comment_tree
from .ingest_client import IngestClient
from .llm import LlmSynthesizer, LlmUsage
from .models import InternalStateResponse
from .triage import TriageAction, decide_action

SHANGHAI_TZ = timezone(timedelta(hours=8))

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("hn_collector")


def _shanghai_date_str(now_utc: datetime) -> str:
    return now_utc.astimezone(SHANGHAI_TZ).strftime("%Y-%m-%d")


async def run_collector(*, dry_run: bool = False, limit: int | None = None) -> int:
    started_at = datetime.now(timezone.utc)
    t0 = time.monotonic()
    config = CollectorConfig.from_env()
    usage = LlmUsage()

    max_llm_this_run = (
        min(limit, config.max_llm_calls_per_run)
        if limit is not None
        else config.max_llm_calls_per_run
    )

    discovered_count = 0
    new_summarized = 0
    comments_refreshed = 0
    metrics_updated = 0
    extraction_ok = 0
    extraction_restricted = 0
    errors: list[str] = []
    budget_capped = False

    upsert_full: list[dict] = []
    refresh_comments: list[dict] = []
    update_metrics: list[dict] = []

    async with httpx.AsyncClient() as http_client:
        candidates = await discover_candidates(http_client, config)
        discovered_count = len(candidates)
        logger.info("Discovered %d HN candidates", discovered_count)

        ingest: IngestClient | None = None
        state = InternalStateResponse()
        if not dry_run:
            if not config.ingest_api_token:
                raise RuntimeError("INGEST_API_TOKEN is required when not running with --dry-run")
            ingest = IngestClient(http_client, config)
            state = await ingest.get_state([c.item_id for c in candidates], budget_window_hours=24)
            logger.info(
                "Worker state: %d existing items, 24h budget=%d calls / $%.4f",
                len(state.items),
                state.budget_24h.llm_calls,
                state.budget_24h.estimated_cost_usd,
            )

        synthesizer: LlmSynthesizer | None = None
        if config.openai_api_key and not dry_run:
            synthesizer = LlmSynthesizer(config)
        elif not dry_run:
            logger.warning("OPENAI_API_KEY not set — skipping NEW/REFRESH_COMMENTS LLM synthesis")

        llm_items_processed = 0
        now_utc = datetime.now(timezone.utc)
        now_iso = now_utc.isoformat()
        today_cst = _shanghai_date_str(now_utc)

        def can_call_llm() -> bool:
            nonlocal budget_capped
            if llm_items_processed >= max_llm_this_run:
                return False
            projected_calls = state.budget_24h.llm_calls + usage.calls
            projected_cost = state.budget_24h.estimated_cost_usd + config.estimate_cost_usd(
                usage.prompt_tokens, usage.completion_tokens
            )
            if (
                projected_calls >= config.max_llm_calls_per_day
                or projected_cost >= config.max_daily_cost_usd
            ):
                budget_capped = True
                return False
            return True

        for candidate in candidates:
            existing = state.items.get(candidate.item_id)
            action = decide_action(candidate, existing, now_utc)

            if action == TriageAction.METRICS_ONLY:
                if existing and (
                    existing.score != candidate.score
                    or existing.num_comments != candidate.num_comments
                ):
                    update_metrics.append(
                        {
                            "id": candidate.item_id,
                            "score": candidate.score,
                            "num_comments": candidate.num_comments,
                            "metrics_updated_at": now_iso,
                        }
                    )
                    metrics_updated += 1
                continue

            if not can_call_llm():
                if existing is not None:
                    update_metrics.append(
                        {
                            "id": candidate.item_id,
                            "score": candidate.score,
                            "num_comments": candidate.num_comments,
                            "metrics_updated_at": now_iso,
                        }
                    )
                    metrics_updated += 1
                continue

            try:
                story_text, comment_roots = await fetch_comment_tree(
                    http_client, candidate.external_id
                )
                pruned = prune_comments(comment_roots)

                if action == TriageAction.NEW:
                    extraction = await extract_article(
                        http_client,
                        candidate.url,
                        story_text or candidate.story_text,
                        github_token=config.github_token,
                    )
                    if extraction.status == "restricted":
                        extraction_restricted += 1
                    else:
                        extraction_ok += 1

                    if dry_run:
                        llm_items_processed += 1
                        logger.info(
                            "[DRY-RUN NEW] %s (%d pts, %dc) | extract=%s (%d chars) | comments=%d nodes | %s",
                            candidate.item_id,
                            candidate.score,
                            candidate.num_comments,
                            extraction.status,
                            len(extraction.text),
                            pruned.kept_count,
                            candidate.title_original[:72],
                        )
                        continue

                    if synthesizer is None:
                        continue

                    out, threads = await synthesizer.synthesize_full(
                        candidate, extraction, pruned.transcript, pruned.node_index, usage
                    )
                    upsert_full.append(
                        {
                            "id": candidate.item_id,
                            "source": "hn",
                            "external_id": candidate.external_id,
                            "hn_type": candidate.hn_type,
                            "url": candidate.url,
                            "discussion_url": candidate.discussion_url,
                            "domain": candidate.domain,
                            "author": candidate.author,
                            "title_original": candidate.title_original,
                            "original_language": "en",
                            "title_zh": out.title_zh,
                            "tldr_zh": out.tldr_zh,
                            "category": out.category,
                            "tags": out.tags,
                            "article_points_zh": out.article_points_zh,
                            "comment_consensus_zh": out.comment_consensus_zh,
                            "comment_perspectives": [p.model_dump() for p in out.comment_perspectives],
                            "featured_threads": [t.model_dump() for t in threads],
                            "extraction_status": extraction.status,
                            "extraction_reason": extraction.reason,
                            "score": candidate.score,
                            "num_comments": candidate.num_comments,
                            "last_summarized_comments": candidate.num_comments,
                            "model_name": config.openai_model,
                            "prompt_version": config.prompt_version,
                            "published_at": candidate.published_at,
                            "ingested_at": now_iso,
                            "ingested_date": today_cst,
                            "metrics_updated_at": now_iso,
                        }
                    )
                    new_summarized += 1
                    llm_items_processed += 1

                elif action == TriageAction.REFRESH_COMMENTS and existing is not None:
                    if dry_run:
                        llm_items_processed += 1
                        logger.info(
                            "[DRY-RUN REFRESH] %s (%d -> %dc) | comments=%d nodes",
                            candidate.item_id,
                            existing.last_summarized_comments,
                            candidate.num_comments,
                            pruned.kept_count,
                        )
                        continue

                    if synthesizer is None:
                        continue

                    out, threads = await synthesizer.synthesize_refresh(
                        candidate, pruned.transcript, pruned.node_index, usage
                    )
                    refresh_comments.append(
                        {
                            "id": candidate.item_id,
                            "comment_consensus_zh": out.comment_consensus_zh,
                            "comment_perspectives": [p.model_dump() for p in out.comment_perspectives],
                            "featured_threads": [t.model_dump() for t in threads],
                            "score": candidate.score,
                            "num_comments": candidate.num_comments,
                            "last_summarized_comments": candidate.num_comments,
                            "comment_refresh_count": existing.comment_refresh_count + 1,
                            "last_comment_refreshed_at": now_iso,
                            "metrics_updated_at": now_iso,
                            "model_name": config.openai_model,
                            "prompt_version": config.prompt_version,
                        }
                    )
                    comments_refreshed += 1
                    llm_items_processed += 1

            except Exception as exc:
                msg = f"{candidate.item_id}: {exc}"
                logger.exception("Failed processing %s", candidate.item_id)
                errors.append(msg[:240])

        finished_at = datetime.now(timezone.utc)
        duration_ms = int((time.monotonic() - t0) * 1000)
        estimated_cost = round(
            config.estimate_cost_usd(usage.prompt_tokens, usage.completion_tokens), 6
        )

        status = "ok"
        if budget_capped:
            status = "budget_capped"
        elif errors and (new_summarized > 0 or comments_refreshed > 0 or metrics_updated > 0):
            status = "partial"
        elif errors:
            status = "error"

        if not dry_run and ingest is not None:
            if upsert_full or refresh_comments or update_metrics:
                ingest_res = await ingest.post_ingest(
                    upsert_full=upsert_full,
                    refresh_comments=refresh_comments,
                    update_metrics=update_metrics,
                )
                logger.info("Ingested batch: %s", ingest_res)

            await ingest.post_run(
                {
                    "started_at": started_at.isoformat(),
                    "finished_at": finished_at.isoformat(),
                    "duration_ms": duration_ms,
                    "status": status,
                    "discovered_count": discovered_count,
                    "new_summarized": new_summarized,
                    "comments_refreshed": comments_refreshed,
                    "metrics_updated": metrics_updated,
                    "extraction_ok": extraction_ok,
                    "extraction_restricted": extraction_restricted,
                    "llm_calls": usage.calls,
                    "prompt_tokens": usage.prompt_tokens,
                    "completion_tokens": usage.completion_tokens,
                    "estimated_cost_usd": estimated_cost,
                    "model_name": config.openai_model,
                    "error_summary": "; ".join(errors[:5]) if errors else None,
                }
            )

        logger.info(
            "Done (%s) in %.1fs: discovered=%d new=%d refreshed=%d metrics=%d extract=%d/%d llm_calls=%d cost=$%.4f",
            status,
            duration_ms / 1000.0,
            discovered_count,
            new_summarized,
            comments_refreshed,
            metrics_updated,
            extraction_ok,
            extraction_restricted,
            usage.calls,
            estimated_cost,
        )

    return 0 if status != "error" else 1


def cli() -> None:
    parser = argparse.ArgumentParser(description="Hacker News incremental collector & LLM synthesizer")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Discover HN stories, extract content, and prune comments without calling LLM or Worker",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=None,
        help="Maximum number of NEW/REFRESH_COMMENTS items to process in this run",
    )
    args = parser.parse_args()
    exit_code = asyncio.run(run_collector(dry_run=args.dry_run, limit=args.limit))
    sys.exit(exit_code)


if __name__ == "__main__":
    cli()
