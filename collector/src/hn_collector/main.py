from __future__ import annotations

import argparse
import asyncio
import logging
import sys
import time
from datetime import datetime, timedelta, timezone
from typing import Literal
from urllib.parse import urlparse

import httpx

from .config import CollectorConfig
from .extractor import extract_article
from .hn_client import discover_candidates, fetch_comment_tree, format_comment_tree
from .llm import LlmSynthesizer, LlmUsage
from .models import ExistingItemState, HnCandidate, HydratedCommentThread, InternalStateResponse

TriageAction = Literal["NEW", "REFRESH_COMMENTS", "METRICS_ONLY"]
SHANGHAI_TZ = timezone(timedelta(hours=8))
logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
for _noisy in ("httpx", "httpcore", "openai"):
    logging.getLogger(_noisy).setLevel(logging.WARNING)
logger = logging.getLogger("hn_collector")


def decide_action(
    candidate: HnCandidate,
    existing: ExistingItemState | None,
    now: datetime | None = None,
    *,
    min_new_comments: int = 30,
    min_interval_hours: float = 2.0,
) -> TriageAction:
    if existing is None:
        return "NEW"
    now_utc = now or datetime.now(timezone.utc)
    if candidate.num_comments - existing.last_summarized_comments >= min_new_comments:
        ref_ts = existing.last_comment_refreshed_at or existing.ingested_at
        dt = datetime.fromisoformat(ref_ts.replace("Z", "+00:00"))
        if (now_utc - (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc))).total_seconds() / 3600.0 >= min_interval_hours:
            return "REFRESH_COMMENTS"
    return "METRICS_ONLY"


def _dump_threads(threads: list[HydratedCommentThread]) -> list[dict]:
    return [t.model_dump(exclude_none=True) for t in threads]


async def run_collector(*, dry_run: bool = False, limit: int | None = None) -> int:
    started_at, t0 = datetime.now(timezone.utc), time.monotonic()
    cfg, usage = CollectorConfig.from_env(), LlmUsage()
    max_items = min(limit, cfg.max_items_per_run) if limit is not None else cfg.max_items_per_run
    auth_headers = {"Authorization": f"Bearer {cfg.ingest_api_token}", "Content-Type": "application/json"}

    upsert_full, refresh_comments, update_metrics, errors = [], [], [], []
    extract_ok = extract_restricted = 0

    async with httpx.AsyncClient() as http:
        candidates = await discover_candidates(http, cfg)

        state = InternalStateResponse()
        if not dry_run:
            if not cfg.ingest_api_token:
                raise RuntimeError("INGEST_API_TOKEN is required when not running with --dry-run")
            r = await http.get(
                f"{cfg.ingest_api_url}/api/internal/state",
                params={"ids": ",".join(c.item_id for c in candidates)},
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
        audit = {"model_name": cfg.openai_model, "prompt_version": cfg.prompt_version, "metrics_updated_at": now_iso}

        work: list[tuple[TriageAction, HnCandidate, ExistingItemState | None]] = []
        for cand in candidates:
            existing = state.items.get(cand.item_id)
            action = decide_action(
                cand, existing, now,
                min_new_comments=cfg.refresh_min_new_comments,
                min_interval_hours=cfg.refresh_min_interval_hours,
            )
            if action == "METRICS_ONLY" or len(work) >= max_items:
                if existing and (existing.score != cand.score or existing.num_comments != cand.num_comments):
                    update_metrics.append({"id": cand.item_id, "score": cand.score, "num_comments": cand.num_comments, "metrics_updated_at": now_iso})
            else:
                work.append((action, cand, existing))

        logger.info("Discovered %d HN candidates (%d queued, concurrency=%d)", len(candidates), len(work), cfg.concurrency)
        api_host = urlparse(cfg.openai_base_url).netloc
        sem = asyncio.Semaphore(cfg.concurrency)

        async def process_item(action: TriageAction, cand: HnCandidate, existing: ExistingItemState | None) -> None:
            nonlocal extract_ok, extract_restricted
            async with sem:
                try:
                    if action == "NEW":
                        if cand.url:
                            (story_text, roots), ext = await asyncio.gather(
                                fetch_comment_tree(http, cand.external_id),
                                extract_article(http, cand.url, cand.story_text, cfg.github_token, cfg.max_context_chars),
                            )
                        else:
                            story_text, roots = await fetch_comment_tree(http, cand.external_id)
                            ext = await extract_article(http, None, cand.story_text or story_text, cfg.github_token, cfg.max_context_chars)
                        transcript, ref_index = format_comment_tree(roots, cfg.max_context_chars)

                        if ext.status == "restricted":
                            extract_restricted += 1
                        else:
                            extract_ok += 1

                        if dry_run:
                            logger.info(
                                "[DRY-RUN NEW] %s (%d pts, %dc) | extract=%s (%d chars) | comments=%d (%d chars) | %s",
                                cand.item_id, cand.score, cand.num_comments, ext.status, len(ext.text),
                                len(ref_index), len(transcript), cand.title_original[:72],
                            )
                            return
                        if not synth:
                            return

                        if ext.status == "restricted" or not ext.text:
                            out, threads = await synth.synthesize_restricted(cand, ext, transcript, ref_index, usage)
                            meta = out.model_dump(include={"title_zh", "tldr_zh", "category", "tags"}) | {"article_points_zh": []}
                            consensus = out.comment_consensus_zh
                        else:
                            article_out, (consensus, threads) = await asyncio.gather(
                                synth.summarize_article(cand, ext.text, usage),
                                synth.analyze_comments(cand, transcript, ref_index, usage),
                            )
                            meta = article_out.model_dump()

                        upsert_full.append({
                            **cand.model_dump(exclude={"story_text"}),
                            **meta, **audit,
                            "id": cand.item_id, "source": "hn", "original_language": "en",
                            "comment_consensus_zh": consensus,
                            "featured_threads": _dump_threads(threads),
                            "extraction_status": ext.status, "extraction_reason": ext.reason,
                            "last_summarized_comments": cand.num_comments,
                            "ingested_at": now_iso, "ingested_date": today_cst,
                        })

                    elif action == "REFRESH_COMMENTS" and existing:
                        _, roots = await fetch_comment_tree(http, cand.external_id)
                        transcript, ref_index = format_comment_tree(roots, cfg.max_context_chars)
                        if dry_run:
                            logger.info(
                                "[DRY-RUN REFRESH] %s (%d -> %dc) | comments=%d (%d chars)",
                                cand.item_id, existing.last_summarized_comments, cand.num_comments,
                                len(ref_index), len(transcript),
                            )
                            return
                        if not synth:
                            return
                        consensus, threads = await synth.analyze_comments(cand, transcript, ref_index, usage)
                        refresh_comments.append({
                            **audit,
                            "id": cand.item_id, "comment_consensus_zh": consensus,
                            "featured_threads": _dump_threads(threads),
                            "score": cand.score, "num_comments": cand.num_comments,
                            "last_summarized_comments": cand.num_comments,
                            "comment_refresh_count": existing.comment_refresh_count + 1,
                            "last_comment_refreshed_at": now_iso,
                        })
                except Exception as exc:
                    msg = str(exc)
                    if cfg.openai_base_url:
                        msg = msg.replace(cfg.openai_base_url, "[REDACTED_API]")
                    if api_host:
                        msg = msg.replace(api_host, "[REDACTED_HOST]")
                    logger.error("Failed processing %s: %s", cand.item_id, msg)
                    errors.append(f"{cand.item_id}: {msg}"[:240])

        try:
            if work:
                await asyncio.gather(*(process_item(a, c, e) for a, c, e in work))
        finally:
            if synth:
                await synth.client.close()

        duration_ms = int((time.monotonic() - t0) * 1000)
        status = "partial" if errors and (upsert_full or refresh_comments or update_metrics) else ("error" if errors else "ok")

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
                "model_name": cfg.openai_model, "error_summary": "; ".join(errors[:5]) or None,
            }, headers=auth_headers, timeout=20.0)
            r.raise_for_status()

        logger.info("Done (%s) in %.1fs: discovered=%d new=%d refreshed=%d metrics=%d extract=%d/%d llm=%d tokens=%d/%d",
                    status, duration_ms / 1000.0, len(candidates), len(upsert_full), len(refresh_comments),
                    len(update_metrics), extract_ok, extract_restricted, usage.calls, usage.prompt_tokens, usage.completion_tokens)
    return 0 if status != "error" else 1


def cli() -> None:
    p = argparse.ArgumentParser(description="Hacker News incremental collector & LLM synthesizer")
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--limit", type=int, default=None)
    args = p.parse_args()
    sys.exit(asyncio.run(run_collector(dry_run=args.dry_run, limit=args.limit)))


if __name__ == "__main__":
    cli()
