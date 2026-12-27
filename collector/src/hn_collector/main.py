from __future__ import annotations

import argparse
import asyncio
import logging
import sys
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Literal
from urllib.parse import urlparse

import httpx

from .config import CollectorConfig
from .extractor import extract_article
from .hn_client import (
    discover_candidates,
    fetch_comment_tree,
    fetch_live_metrics,
    fetch_single_item,
    format_comment_tree,
)
from .llm import LlmSynthesizer, LlmUsage
from .models import (
    ExistingItemState,
    HnCandidate,
    HydratedCommentThread,
    InternalConfigResponse,
    InternalStateResponse,
    RawCommentNode,
    TrackedDeepItem,
)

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


async def run_collector(
    *,
    dry_run: bool = False,
    limit: int | None = None,
    item_id: str | None = None,
    full_comments: bool = False,
    job_id: int | None = None,
) -> int:
    started_at, t0 = datetime.now(timezone.utc), time.monotonic()
    cfg, usage = CollectorConfig.from_env(), LlmUsage()
    auth_headers = {"Authorization": f"Bearer {cfg.ingest_api_token}", "Content-Type": "application/json"}

    upsert_full, refresh_comments, update_metrics, upsert_full_comments, errors = [], [], [], [], []
    extract_ok = extract_restricted = 0

    async with httpx.AsyncClient() as http:
        async def report_job(**fields: Any) -> None:
            if job_id is None or dry_run or not cfg.ingest_api_token:
                return
            try:
                r = await http.post(
                    f"{cfg.ingest_api_url}/api/internal/job",
                    json={"id": job_id, **fields},
                    headers=auth_headers,
                    timeout=10.0,
                )
                r.raise_for_status()
            except Exception as exc:
                logger.warning("Failed updating manual job #%s: %s", job_id, exc)

        if not dry_run and not cfg.ingest_api_token:
            raise RuntimeError("INGEST_API_TOKEN is required when not running with --dry-run")

        await report_job(status="running")

        try:
            tracked_deep: list[TrackedDeepItem] = []
            if not dry_run:
                try:
                    rc = await http.get(f"{cfg.ingest_api_url}/api/internal/config", headers=auth_headers, timeout=15.0)
                    if rc.status_code == 200:
                        remote_cfg = InternalConfigResponse.model_validate(rc.json())
                        cfg = cfg.with_remote_settings(remote_cfg.settings)
                        tracked_deep = remote_cfg.tracked_deep
                except Exception as exc:
                    logger.warning("Could not load remote collector config, using env defaults: %s", exc)

            max_items = min(limit, cfg.max_items_per_run) if limit is not None else cfg.max_items_per_run
            prefetched_trees: dict[str, tuple[str | None, list[RawCommentNode]]] = {}

            if item_id:
                cand, story_text, roots = await fetch_single_item(http, item_id)
                candidates = [cand]
                prefetched_trees[cand.item_id] = (story_text, roots)
                await report_job(
                    status="running",
                    external_id=cand.external_id,
                    item_id=cand.item_id,
                    progress_total=cand.num_comments,
                )
            else:
                candidates = await discover_candidates(http, cfg)

            state = InternalStateResponse()
            if not dry_run and candidates:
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

            work: list[tuple[TriageAction, HnCandidate, ExistingItemState | None, bool]] = []
            for cand in candidates:
                existing = state.items.get(cand.item_id)

                if item_id:
                    action: TriageAction = "NEW" if existing is None else "REFRESH_COMMENTS"
                    work.append((action, cand, existing, full_comments))
                    continue

                action = decide_action(
                    cand,
                    existing,
                    now,
                    min_new_comments=cfg.refresh_min_new_comments,
                    min_interval_hours=cfg.refresh_min_interval_hours,
                )

                if action == "METRICS_ONLY" or len(work) >= max_items:
                    if existing and (existing.score != cand.score or existing.num_comments != cand.num_comments):
                        update_metrics.append({"id": cand.item_id, "score": cand.score, "num_comments": cand.num_comments, "metrics_updated_at": now_iso})
                else:
                    work.append((action, cand, existing, full_comments))

            # Auto-detect new comments & score changes for all deep-read posts outside the 48h discovery window
            if not item_id and not dry_run and tracked_deep:
                discovered_ids = {c.item_id for c in candidates}
                extra_tracked = [t for t in tracked_deep if t.id not in discovered_ids]
                if extra_tracked:
                    live_metrics = await fetch_live_metrics(http, [t.external_id for t in extra_tracked])
                    for t in extra_tracked:
                        live = live_metrics.get(t.external_id)
                        if not live:
                            continue
                        live_score, live_comments = live
                        next_comments = max(live_comments, t.full_comments_count)
                        if live_score != t.score or next_comments != t.num_comments:
                            update_metrics.append({
                                "id": t.id,
                                "score": live_score,
                                "num_comments": next_comments,
                                "metrics_updated_at": now_iso,
                            })

            logger.info("Discovered %d HN candidates (%d queued, concurrency=%d)", len(candidates), len(work), cfg.concurrency)
            api_host = urlparse(cfg.openai_base_url).netloc
            sem = asyncio.Semaphore(cfg.concurrency)

            async def get_tree(cand: HnCandidate) -> tuple[str | None, list[RawCommentNode]]:
                if cand.item_id in prefetched_trees:
                    return prefetched_trees[cand.item_id]
                return await fetch_comment_tree(http, cand.external_id)

            async def process_item(
                action: TriageAction,
                cand: HnCandidate,
                existing: ExistingItemState | None,
                want_full: bool,
            ) -> None:
                nonlocal extract_ok, extract_restricted
                async with sem:
                    try:
                        progress_cb = None
                        if want_full and job_id is not None and item_id is not None:
                            async def _on_progress(done: int, total: int) -> None:
                                await report_job(status="running", progress_done=done, progress_total=total)
                            progress_cb = _on_progress

                        if action == "NEW":
                            if cand.url:
                                (story_text, roots), ext = await asyncio.gather(
                                    get_tree(cand),
                                    extract_article(http, cand.url, cand.story_text, cfg.github_token, cfg.max_context_chars),
                                )
                            else:
                                story_text, roots = await get_tree(cand)
                                ext = await extract_article(http, None, cand.story_text or story_text, cfg.github_token, cfg.max_context_chars)
                            transcript, ref_index = format_comment_tree(roots, cfg.max_context_chars)

                            if ext.status == "restricted":
                                extract_restricted += 1
                            else:
                                extract_ok += 1

                            if dry_run:
                                logger.info(
                                    "[DRY-RUN NEW%s] %s (%d pts, %dc) | extract=%s (%d chars) | comments=%d (%d chars) | %s",
                                    " +FULL" if want_full else "", cand.item_id, cand.score, cand.num_comments,
                                    ext.status, len(ext.text), len(ref_index), len(transcript), cand.title_original[:72],
                                )
                                return
                            if not synth:
                                return

                            full_task = (
                                synth.translate_full_comments(cand, roots, usage, on_progress=progress_cb)
                                if want_full
                                else None
                            )

                            if ext.status == "restricted" or not ext.text:
                                if full_task:
                                    (out, threads), (full_threads, full_count) = await asyncio.gather(
                                        synth.synthesize_restricted(cand, ext, transcript, ref_index, usage),
                                        full_task,
                                    )
                                else:
                                    out, threads = await synth.synthesize_restricted(cand, ext, transcript, ref_index, usage)
                                    full_threads, full_count = [], 0
                                meta = out.model_dump(include={"title_zh", "tldr_zh", "category", "tags"}) | {"article_points_zh": []}
                                consensus = out.comment_consensus_zh
                            else:
                                if full_task:
                                    article_out, (consensus, threads), (full_threads, full_count) = await asyncio.gather(
                                        synth.summarize_article(cand, ext.text, usage),
                                        synth.analyze_comments(cand, transcript, ref_index, usage),
                                        full_task,
                                    )
                                else:
                                    article_out, (consensus, threads) = await asyncio.gather(
                                        synth.summarize_article(cand, ext.text, usage),
                                        synth.analyze_comments(cand, transcript, ref_index, usage),
                                    )
                                    full_threads, full_count = [], 0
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
                            if want_full:
                                upsert_full_comments.append({
                                    "id": cand.item_id,
                                    "full_threads": _dump_threads(full_threads),
                                    "full_comments_count": full_count,
                                    "updated_at": now_iso,
                                })

                        elif action == "REFRESH_COMMENTS" and existing:
                            _, roots = await get_tree(cand)
                            transcript, ref_index = format_comment_tree(roots, cfg.max_context_chars)
                            if dry_run:
                                logger.info(
                                    "[DRY-RUN REFRESH%s] %s (%d -> %dc) | comments=%d (%d chars)",
                                    " +FULL" if want_full else "", cand.item_id,
                                    existing.last_summarized_comments, cand.num_comments,
                                    len(ref_index), len(transcript),
                                )
                                return
                            if not synth:
                                return

                            if want_full:
                                existing_full_threads: list[dict[str, Any]] = []
                                if existing.full_comments_count > 0:
                                    try:
                                        rf = await http.get(
                                            f"{cfg.ingest_api_url}/api/internal/full-comments",
                                            params={"id": cand.item_id},
                                            headers=auth_headers,
                                            timeout=20.0,
                                        )
                                        if rf.status_code == 200:
                                            existing_full_threads = rf.json().get("threads") or []
                                    except Exception as exc:
                                        logger.warning("Could not load existing full comments for %s: %s", cand.item_id, exc)
                                (consensus, threads), (full_threads, full_count) = await asyncio.gather(
                                    synth.analyze_comments(cand, transcript, ref_index, usage),
                                    synth.translate_full_comments(
                                        cand,
                                        roots,
                                        usage,
                                        existing_threads=existing_full_threads,
                                        on_progress=progress_cb,
                                    ),
                                )
                            else:
                                consensus, threads = await synth.analyze_comments(cand, transcript, ref_index, usage)
                                full_threads, full_count = [], 0

                            refresh_comments.append({
                                **audit,
                                "id": cand.item_id, "comment_consensus_zh": consensus,
                                "featured_threads": _dump_threads(threads),
                                "score": cand.score, "num_comments": cand.num_comments,
                                "last_summarized_comments": cand.num_comments,
                                "comment_refresh_count": existing.comment_refresh_count + 1,
                                "last_comment_refreshed_at": now_iso,
                            })
                            if want_full:
                                upsert_full_comments.append({
                                    "id": cand.item_id,
                                    "full_threads": _dump_threads(full_threads),
                                    "full_comments_count": full_count,
                                    "updated_at": now_iso,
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
                    await asyncio.gather(*(process_item(a, c, e, wf) for a, c, e, wf in work))
            finally:
                if synth:
                    await synth.client.close()

            duration_ms = int((time.monotonic() - t0) * 1000)
            has_writes = bool(upsert_full or refresh_comments or update_metrics or upsert_full_comments)
            status = "partial" if errors and has_writes else ("error" if errors else "ok")

            if not dry_run:
                if has_writes:
                    r = await http.post(
                        f"{cfg.ingest_api_url}/api/internal/ingest",
                        json={
                            "upsert_full": upsert_full,
                            "refresh_comments": refresh_comments,
                            "update_metrics": update_metrics,
                            "upsert_full_comments": upsert_full_comments,
                        },
                        headers=auth_headers,
                        timeout=45.0,
                    )
                    r.raise_for_status()
                r = await http.post(
                    f"{cfg.ingest_api_url}/api/internal/runs",
                    json={
                        "started_at": started_at.isoformat(), "finished_at": datetime.now(timezone.utc).isoformat(),
                        "duration_ms": duration_ms, "status": status, "discovered_count": len(candidates),
                        "new_summarized": len(upsert_full), "comments_refreshed": len(refresh_comments),
                        "metrics_updated": len(update_metrics), "extraction_ok": extract_ok,
                        "extraction_restricted": extract_restricted, "llm_calls": usage.calls,
                        "prompt_tokens": usage.prompt_tokens, "completion_tokens": usage.completion_tokens,
                        "model_name": cfg.openai_model, "error_summary": "; ".join(errors[:5]) or None,
                    },
                    headers=auth_headers,
                    timeout=20.0,
                )
                r.raise_for_status()

                if status == "error":
                    await report_job(status="error", message="; ".join(errors[:3]) or "采集任务执行失败")
                elif item_id and upsert_full_comments:
                    fc_cnt = upsert_full_comments[0]["full_comments_count"]
                    await report_job(
                        status="done",
                        progress_done=fc_cnt,
                        progress_total=fc_cnt,
                        message=f"已完成深读完整评论翻译（共 {fc_cnt} 条）",
                    )
                else:
                    await report_job(
                        status="done",
                        message=f"同步完成：新增 {len(upsert_full)} 篇，刷新 {len(refresh_comments)} 篇，热度更新 {len(update_metrics)} 篇",
                    )

            logger.info(
                "Done (%s) in %.1fs: discovered=%d new=%d refreshed=%d full_comments=%d metrics=%d extract=%d/%d llm=%d tokens=%d/%d",
                status, duration_ms / 1000.0, len(candidates), len(upsert_full), len(refresh_comments),
                len(upsert_full_comments), len(update_metrics), extract_ok, extract_restricted,
                usage.calls, usage.prompt_tokens, usage.completion_tokens,
            )
            return 0 if status != "error" else 1
        except Exception as exc:
            await report_job(status="error", message=str(exc)[:240])
            raise


def cli() -> None:
    p = argparse.ArgumentParser(description="Hacker News incremental collector & LLM synthesizer")
    p.add_argument("--dry-run", action="store_true", help="Discover and extract without calling LLM or writing to Worker")
    p.add_argument("--limit", type=int, default=None, help="Max new/refreshed items for this run")
    p.add_argument("--item-id", type=str, default=None, help="Target a single HN item ID or URL")
    p.add_argument("--full-comments", action="store_true", help="Translate and store the entire comment tree")
    p.add_argument("--job-id", type=int, default=None, help="Internal manual_jobs ID for progress reporting")
    args = p.parse_args()
    sys.exit(
        asyncio.run(
            run_collector(
                dry_run=args.dry_run,
                limit=args.limit,
                item_id=args.item_id,
                full_comments=args.full_comments,
                job_id=args.job_id,
            )
        )
    )


if __name__ == "__main__":
    cli()
