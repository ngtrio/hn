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
from .llm import LlmSynthesizer, LlmUsage
from .models import InternalStateResponse
from .triage import TriageAction, decide_action

SHANGHAI_TZ = timezone(timedelta(hours=8))
logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("hn_collector")


async def run_collector(*, dry_run: bool = False, limit: int | None = None) -> int:
    started_at, t0 = datetime.now(timezone.utc), time.monotonic()
    cfg, usage = CollectorConfig.from_env(), LlmUsage()
    max_llm = min(limit, cfg.max_llm_calls_per_run) if limit is not None else cfg.max_llm_calls_per_run
    auth_headers = {"Authorization": f"Bearer {cfg.ingest_api_token}", "Content-Type": "application/json"}

    upsert_full, refresh_comments, update_metrics, errors = [], [], [], []
    extract_ok = extract_restricted = processed = 0
    budget_capped = False

    async with httpx.AsyncClient() as http:
        candidates = await discover_candidates(http, cfg)
        logger.info("Discovered %d HN candidates", len(candidates))

        state = InternalStateResponse()
        if not dry_run:
            if not cfg.ingest_api_token:
                raise RuntimeError("INGEST_API_TOKEN is required when not running with --dry-run")
            r = await http.get(
                f"{cfg.ingest_api_url}/api/internal/state",
                params={"ids": ",".join(c.item_id for c in candidates), "budget_window_hours": "24"},
                headers=auth_headers,
                timeout=20.0,
            )
            r.raise_for_status()
            state = InternalStateResponse.model_validate(r.json())

        synth = LlmSynthesizer(cfg) if (cfg.openai_api_key and not dry_run) else None
        if not synth and not dry_run:
            logger.warning("OPENAI_API_KEY not set — skipping LLM synthesis")

        now = datetime.now(timezone.utc)
        now_iso, today_cst = now.isoformat(), now.astimezone(SHANGHAI_TZ).strftime("%Y-%m-%d")

        def queue_metrics(cand, existing) -> None:
            if existing and (existing.score != cand.score or existing.num_comments != cand.num_comments):
                update_metrics.append({"id": cand.item_id, "score": cand.score, "num_comments": cand.num_comments, "metrics_updated_at": now_iso})

        def within_budget() -> bool:
            nonlocal budget_capped
            if processed >= max_llm:
                return False
            calls = state.budget_24h.llm_calls + usage.calls
            cost = state.budget_24h.estimated_cost_usd + cfg.estimate_cost_usd(usage.prompt_tokens, usage.completion_tokens)
            if calls >= cfg.max_llm_calls_per_day or cost >= cfg.max_daily_cost_usd:
                budget_capped = True
                return False
            return True

        for cand in candidates:
            existing = state.items.get(cand.item_id)
            action = decide_action(cand, existing, now)
            if action == TriageAction.METRICS_ONLY or not within_budget():
                queue_metrics(cand, existing)
                continue

            try:
                story_text, roots = await fetch_comment_tree(http, cand.external_id)
                pruned = prune_comments(roots)

                if action == TriageAction.NEW:
                    ext = await extract_article(http, cand.url, story_text or cand.story_text, cfg.github_token)
                    if ext.status == "restricted":
                        extract_restricted += 1
                    else:
                        extract_ok += 1
                    if dry_run:
                        processed += 1
                        logger.info("[DRY-RUN NEW] %s (%d pts, %dc) | extract=%s (%d chars) | comments=%d | %s",
                                    cand.item_id, cand.score, cand.num_comments, ext.status, len(ext.text), pruned.kept_count, cand.title_original[:72])
                        continue
                    if not synth:
                        continue
                    out, threads = await synth.synthesize_full(cand, ext, pruned.transcript, pruned.node_index, usage)
                    upsert_full.append({
                        **cand.model_dump(exclude={"story_text"}),
                        **out.model_dump(exclude={"featured_threads"}),
                        "id": cand.item_id, "source": "hn", "original_language": "en",
                        "featured_threads": [t.model_dump() for t in threads],
                        "extraction_status": ext.status, "extraction_reason": ext.reason,
                        "last_summarized_comments": cand.num_comments,
                        "model_name": cfg.openai_model, "prompt_version": cfg.prompt_version,
                        "ingested_at": now_iso, "ingested_date": today_cst, "metrics_updated_at": now_iso,
                    })
                    processed += 1

                elif action == TriageAction.REFRESH_COMMENTS and existing:
                    if dry_run:
                        processed += 1
                        logger.info("[DRY-RUN REFRESH] %s (%d -> %dc) | comments=%d", cand.item_id, existing.last_summarized_comments, cand.num_comments, pruned.kept_count)
                        continue
                    if not synth:
                        continue
                    out, threads = await synth.synthesize_refresh(cand, pruned.transcript, pruned.node_index, usage)
                    refresh_comments.append({
                        **out.model_dump(exclude={"featured_threads"}),
                        "id": cand.item_id, "featured_threads": [t.model_dump() for t in threads],
                        "score": cand.score, "num_comments": cand.num_comments,
                        "last_summarized_comments": cand.num_comments,
                        "comment_refresh_count": existing.comment_refresh_count + 1,
                        "last_comment_refreshed_at": now_iso, "metrics_updated_at": now_iso,
                        "model_name": cfg.openai_model, "prompt_version": cfg.prompt_version,
                    })
                    processed += 1
            except Exception as exc:
                logger.exception("Failed processing %s", cand.item_id)
                errors.append(f"{cand.item_id}: {exc}"[:240])

        duration_ms = int((time.monotonic() - t0) * 1000)
        est_cost = round(cfg.estimate_cost_usd(usage.prompt_tokens, usage.completion_tokens), 6)
        status = "budget_capped" if budget_capped else ("partial" if errors and (upsert_full or refresh_comments or update_metrics) else ("error" if errors else "ok"))

        if not dry_run:
            if upsert_full or refresh_comments or update_metrics:
                r = await http.post(f"{cfg.ingest_api_url}/api/internal/ingest", json={"upsert_full": upsert_full, "refresh_comments": refresh_comments, "update_metrics": update_metrics}, headers=auth_headers, timeout=30.0)
                r.raise_for_status()
            r = await http.post(f"{cfg.ingest_api_url}/api/internal/runs", json={
                "started_at": started_at.isoformat(), "finished_at": datetime.now(timezone.utc).isoformat(),
                "duration_ms": duration_ms, "status": status, "discovered_count": len(candidates),
                "new_summarized": len(upsert_full), "comments_refreshed": len(refresh_comments),
                "metrics_updated": len(update_metrics), "extraction_ok": extract_ok,
                "extraction_restricted": extract_restricted, "llm_calls": usage.calls,
                "prompt_tokens": usage.prompt_tokens, "completion_tokens": usage.completion_tokens,
                "estimated_cost_usd": est_cost, "model_name": cfg.openai_model,
                "error_summary": "; ".join(errors[:5]) or None,
            }, headers=auth_headers, timeout=20.0)
            r.raise_for_status()

        logger.info("Done (%s) in %.1fs: discovered=%d new=%d refreshed=%d metrics=%d extract=%d/%d llm=%d cost=$%.4f",
                    status, duration_ms / 1000.0, len(candidates), len(upsert_full), len(refresh_comments),
                    len(update_metrics), extract_ok, extract_restricted, usage.calls, est_cost)
    return 0 if status != "error" else 1


def cli() -> None:
    p = argparse.ArgumentParser(description="Hacker News incremental collector & LLM synthesizer")
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--limit", type=int, default=None)
    args = p.parse_args()
    sys.exit(asyncio.run(run_collector(dry_run=args.dry_run, limit=args.limit)))


if __name__ == "__main__":
    cli()
