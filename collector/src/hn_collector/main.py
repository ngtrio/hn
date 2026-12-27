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
from .models import ExistingItemState, ExtractionResult, HnCandidate, HydratedCommentThread, RawCommentNode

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
        dt = datetime.fromisoformat((existing.last_comment_refreshed_at or existing.ingested_at).replace("Z", "+00:00"))
        if (now_utc - (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc))).total_seconds() / 3600.0 >= min_interval_hours:
            return "REFRESH_COMMENTS"
    return "METRICS_ONLY"


def _dump_threads(threads: list[HydratedCommentThread]) -> list[dict]:
    return [t.model_dump(exclude_none=True) for t in threads]


def _redact_err(exc: Exception, base_url: str) -> str:
    msg = str(exc)
    if base_url:
        msg = msg.replace(base_url, "[REDACTED_API]")
    if host := urlparse(base_url).netloc:
        msg = msg.replace(host, "[REDACTED_HOST]")
    return msg


class _WorkerApi:
    def __init__(self, http: httpx.AsyncClient, cfg: CollectorConfig, *, dry_run: bool, job_id: int | None) -> None:
        self.http = http
        self.cfg = cfg
        self.dry_run = dry_run
        self.job_id = job_id
        self.headers = {"Authorization": f"Bearer {cfg.ingest_api_token}", "Content-Type": "application/json"}

    async def get(self, path: str, *, params: dict[str, Any] | None = None, timeout: float = 20.0) -> httpx.Response:
        return await self.http.get(f"{self.cfg.ingest_api_url}{path}", params=params, headers=self.headers, timeout=timeout)

    async def post(self, path: str, body: dict[str, Any], *, timeout: float = 20.0) -> None:
        r = await self.http.post(f"{self.cfg.ingest_api_url}{path}", json=body, headers=self.headers, timeout=timeout)
        r.raise_for_status()

    async def load_remote_config(self) -> tuple[CollectorConfig, list[dict[str, Any]]]:
        if self.dry_run:
            return self.cfg, []
        try:
            r = await self.get("/api/internal/config", timeout=15.0)
            if r.status_code == 200:
                remote = r.json() or {}
                return self.cfg.with_remote_settings(remote.get("settings")), remote.get("tracked_deep") or []
        except Exception as exc:
            logger.warning("Could not load remote collector config, using defaults: %s", exc)
        return self.cfg, []

    async def get_states(self, item_ids: list[str]) -> dict[str, ExistingItemState]:
        if self.dry_run or not item_ids:
            return {}
        r = await self.get("/api/internal/state", params={"ids": ",".join(item_ids)})
        r.raise_for_status()
        return {k: ExistingItemState.model_validate(v) for k, v in (r.json().get("items") or {}).items()}

    async def get_full_comments(self, item_id: str) -> list[dict[str, Any]]:
        try:
            r = await self.get("/api/internal/full-comments", params={"id": item_id})
            if r.status_code == 200:
                return r.json().get("threads") or []
        except Exception as exc:
            logger.warning("Could not load existing full comments for %s: %s", item_id, exc)
        return []

    async def report_job(self, **fields: Any) -> None:
        if self.job_id is None or self.dry_run or not self.cfg.ingest_api_token:
            return
        try:
            await self.post("/api/internal/job", {"id": self.job_id, **fields}, timeout=10.0)
        except Exception as exc:
            logger.warning("Failed updating manual job #%s: %s", self.job_id, exc)


async def _synthesize_new_item(
    synth: LlmSynthesizer,
    cand: HnCandidate,
    ext: ExtractionResult,
    transcript: str,
    ref_index: dict[int, RawCommentNode],
    usage: LlmUsage,
    now_iso: str,
    today_cst: str,
    model_name: str,
) -> dict[str, Any]:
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

    return {
        **cand.model_dump(exclude={"story_text"}),
        **meta,
        "id": cand.item_id,
        "model_name": model_name,
        "metrics_updated_at": now_iso,
        "comment_consensus_zh": consensus,
        "featured_threads": _dump_threads(threads),
        "extraction_status": ext.status,
        "extraction_reason": ext.reason,
        "last_summarized_comments": cand.num_comments,
        "ingested_at": now_iso,
        "ingested_date": today_cst,
    }


async def _synthesize_comment_refresh(
    synth: LlmSynthesizer,
    cand: HnCandidate,
    transcript: str,
    ref_index: dict[int, RawCommentNode],
    usage: LlmUsage,
    now_iso: str,
    model_name: str,
) -> dict[str, Any]:
    consensus, threads = await synth.analyze_comments(cand, transcript, ref_index, usage)
    return {
        "id": cand.item_id,
        "model_name": model_name,
        "metrics_updated_at": now_iso,
        "comment_consensus_zh": consensus,
        "featured_threads": _dump_threads(threads),
        "score": cand.score,
        "num_comments": cand.num_comments,
        "last_summarized_comments": cand.num_comments,
        "last_comment_refreshed_at": now_iso,
    }


async def run_scheduled_sync(
    cfg: CollectorConfig,
    http: httpx.AsyncClient,
    api: _WorkerApi,
    *,
    dry_run: bool = False,
    limit: int | None = None,
) -> int:
    started_at, t0 = datetime.now(timezone.utc), time.monotonic()
    usage = LlmUsage()
    cfg, tracked_deep = await api.load_remote_config()
    max_items = min(limit, cfg.max_items_per_run) if limit is not None else cfg.max_items_per_run

    candidates = await discover_candidates(http, cfg)
    existing_map = await api.get_states([c.item_id for c in candidates])
    synth = LlmSynthesizer(cfg) if (cfg.openai_api_key and not dry_run) else None
    if not synth and not dry_run:
        logger.warning("OPENAI_API_KEY not set — skipping LLM synthesis")

    now = datetime.now(timezone.utc)
    now_iso, today_cst = now.isoformat(), now.astimezone(SHANGHAI_TZ).strftime("%Y-%m-%d")
    upsert_full: list[dict[str, Any]] = []
    refresh_comments: list[dict[str, Any]] = []
    update_metrics: list[dict[str, Any]] = []
    errors: list[str] = []
    extract_ok = extract_restricted = 0

    work: list[tuple[TriageAction, HnCandidate]] = []
    for cand in candidates:
        existing = existing_map.get(cand.item_id)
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
            work.append((action, cand))

    # Refresh live metrics for active (<=14d) deep-read posts outside the discovery window
    if not dry_run and tracked_deep:
        discovered_ids = {c.item_id for c in candidates}
        extra_tracked = [t for t in tracked_deep if t.get("id") not in discovered_ids]
        if extra_tracked:
            live_metrics = await fetch_live_metrics(http, [str(t["external_id"]) for t in extra_tracked])
            for t in extra_tracked:
                if live := live_metrics.get(str(t["external_id"])):
                    live_score, live_comments = live
                    next_comments = max(live_comments, int(t.get("full_comments_count") or 0))
                    if live_score != int(t.get("score") or 0) or next_comments != int(t.get("num_comments") or 0):
                        update_metrics.append({"id": t["id"], "score": live_score, "num_comments": next_comments, "metrics_updated_at": now_iso})

    logger.info("Discovered %d HN candidates (%d queued, concurrency=%d)", len(candidates), len(work), cfg.concurrency)
    sem = asyncio.Semaphore(cfg.concurrency)

    async def process_one(action: TriageAction, cand: HnCandidate) -> None:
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
                    if synth:
                        upsert_full.append(
                            await _synthesize_new_item(synth, cand, ext, transcript, ref_index, usage, now_iso, today_cst, cfg.openai_model)
                        )
                elif action == "REFRESH_COMMENTS":
                    _, roots = await fetch_comment_tree(http, cand.external_id)
                    transcript, ref_index = format_comment_tree(roots, cfg.max_context_chars)
                    if dry_run:
                        logger.info(
                            "[DRY-RUN REFRESH] %s (%dc) | comments=%d (%d chars)",
                            cand.item_id, cand.num_comments, len(ref_index), len(transcript),
                        )
                        return
                    if synth:
                        refresh_comments.append(
                            await _synthesize_comment_refresh(synth, cand, transcript, ref_index, usage, now_iso, cfg.openai_model)
                        )
            except Exception as exc:
                msg = _redact_err(exc, cfg.openai_base_url)
                logger.error("Failed processing %s: %s", cand.item_id, msg)
                errors.append(f"{cand.item_id}: {msg}"[:240])

    try:
        if work:
            await asyncio.gather(*(process_one(*w) for w in work))
    finally:
        if synth:
            await synth.client.close()

    duration_ms = int((time.monotonic() - t0) * 1000)
    has_writes = bool(upsert_full or refresh_comments or update_metrics)
    status = "partial" if errors and has_writes else ("error" if errors else "ok")

    if not dry_run:
        if has_writes:
            await api.post(
                "/api/internal/ingest",
                {"upsert_full": upsert_full, "refresh_comments": refresh_comments, "update_metrics": update_metrics},
                timeout=45.0,
            )
        await api.post(
            "/api/internal/runs",
            {
                "started_at": started_at.isoformat(),
                "finished_at": datetime.now(timezone.utc).isoformat(),
                "duration_ms": duration_ms,
                "status": status,
                "discovered_count": len(candidates),
                "new_summarized": len(upsert_full),
                "comments_refreshed": len(refresh_comments),
                "metrics_updated": len(update_metrics),
                "extraction_ok": extract_ok,
                "extraction_restricted": extract_restricted,
                "llm_calls": usage.calls,
                "prompt_tokens": usage.prompt_tokens,
                "completion_tokens": usage.completion_tokens,
                "model_name": cfg.openai_model,
                "error_summary": "; ".join(errors[:5]) or None,
            },
        )
        if status == "error":
            await api.report_job(status="error", message="; ".join(errors[:3]) or "同步任务执行失败")
        else:
            await api.report_job(
                status="done",
                message=f"同步完成：新增 {len(upsert_full)} 篇，刷新 {len(refresh_comments)} 篇，热度更新 {len(update_metrics)} 篇",
            )

    logger.info(
        "Sync done (%s) in %.1fs: discovered=%d new=%d refreshed=%d metrics=%d extract=%d/%d llm=%d tokens=%d/%d",
        status, duration_ms / 1000.0, len(candidates), len(upsert_full), len(refresh_comments),
        len(update_metrics), extract_ok, extract_restricted, usage.calls, usage.prompt_tokens, usage.completion_tokens,
    )
    return 0 if status != "error" else 1


async def run_single_deep_read(
    cfg: CollectorConfig,
    http: httpx.AsyncClient,
    api: _WorkerApi,
    item_id: str,
    *,
    full_comments: bool = False,
    dry_run: bool = False,
) -> int:
    t0 = time.monotonic()
    usage = LlmUsage()
    cfg, _ = await api.load_remote_config()

    cand, story_text, roots = await fetch_single_item(http, item_id)
    await api.report_job(status="running", external_id=cand.external_id, item_id=cand.item_id)
    existing = (await api.get_states([cand.item_id])).get(cand.item_id)

    transcript, ref_index = format_comment_tree(roots, cfg.max_context_chars)
    if dry_run:
        logger.info(
            "[DRY-RUN SINGLE%s] %s (%d pts, %dc) | existing=%s | comments=%d (%d chars) | %s",
            " +FULL" if full_comments else "", cand.item_id, cand.score, cand.num_comments,
            bool(existing), len(ref_index), len(transcript), cand.title_original[:72],
        )
        return 0

    synth = LlmSynthesizer(cfg) if cfg.openai_api_key else None
    if not synth:
        raise RuntimeError("OPENAI_API_KEY is required for single-item synthesis")

    now = datetime.now(timezone.utc)
    now_iso, today_cst = now.isoformat(), now.astimezone(SHANGHAI_TZ).strftime("%Y-%m-%d")
    payload: dict[str, Any] = {}
    full_count = 0

    try:
        if existing is None:
            ext = await extract_article(http, cand.url, cand.story_text or story_text, cfg.github_token, cfg.max_context_chars)
            if full_comments:
                item_row, (full_threads, full_count) = await asyncio.gather(
                    _synthesize_new_item(synth, cand, ext, transcript, ref_index, usage, now_iso, today_cst, cfg.openai_model),
                    synth.translate_full_comments(cand, roots, usage),
                )
                payload["upsert_full_comments"] = [
                    {"id": cand.item_id, "full_threads": _dump_threads(full_threads), "full_comments_count": full_count, "updated_at": now_iso}
                ]
            else:
                item_row = await _synthesize_new_item(synth, cand, ext, transcript, ref_index, usage, now_iso, today_cst, cfg.openai_model)
            payload["upsert_full"] = [item_row]
        else:
            should_refresh_featured = not full_comments or (
                decide_action(
                    cand,
                    existing,
                    now,
                    min_new_comments=cfg.refresh_min_new_comments,
                    min_interval_hours=cfg.refresh_min_interval_hours,
                )
                == "REFRESH_COMMENTS"
            )
            if full_comments:
                existing_full = await api.get_full_comments(cand.item_id) if existing.full_comments_count > 0 else []
                if should_refresh_featured:
                    refresh_row, (full_threads, full_count) = await asyncio.gather(
                        _synthesize_comment_refresh(synth, cand, transcript, ref_index, usage, now_iso, cfg.openai_model),
                        synth.translate_full_comments(cand, roots, usage, existing_threads=existing_full),
                    )
                    payload["refresh_comments"] = [refresh_row]
                else:
                    full_threads, full_count = await synth.translate_full_comments(cand, roots, usage, existing_threads=existing_full)
                    next_comments = max(cand.num_comments, full_count)
                    if existing.score != cand.score or existing.num_comments != next_comments:
                        payload["update_metrics"] = [
                            {"id": cand.item_id, "score": cand.score, "num_comments": next_comments, "metrics_updated_at": now_iso}
                        ]
                payload["upsert_full_comments"] = [
                    {"id": cand.item_id, "full_threads": _dump_threads(full_threads), "full_comments_count": full_count, "updated_at": now_iso}
                ]
            else:
                payload["refresh_comments"] = [
                    await _synthesize_comment_refresh(synth, cand, transcript, ref_index, usage, now_iso, cfg.openai_model)
                ]
    finally:
        await synth.client.close()

    await api.post("/api/internal/ingest", payload, timeout=45.0)
    msg = f"已完成深读完整评论翻译（共 {full_count} 条）" if full_comments else f"已刷新条目 {cand.item_id}"
    await api.report_job(status="done", message=msg)

    logger.info(
        "Single item %s done in %.1fs: full_comments=%d llm=%d tokens=%d/%d",
        cand.item_id, time.monotonic() - t0, full_count, usage.calls, usage.prompt_tokens, usage.completion_tokens,
    )
    return 0


async def run_collector(
    *,
    dry_run: bool = False,
    limit: int | None = None,
    item_id: str | None = None,
    full_comments: bool = False,
    job_id: int | None = None,
) -> int:
    cfg = CollectorConfig.from_env()
    if not dry_run and not cfg.ingest_api_token:
        raise RuntimeError("INGEST_API_TOKEN is required when not running with --dry-run")

    async with httpx.AsyncClient() as http:
        api = _WorkerApi(http, cfg, dry_run=dry_run, job_id=job_id)
        await api.report_job(status="running")
        try:
            if item_id:
                return await run_single_deep_read(cfg, http, api, item_id, full_comments=full_comments, dry_run=dry_run)
            return await run_scheduled_sync(cfg, http, api, dry_run=dry_run, limit=limit)
        except Exception as exc:
            await api.report_job(status="error", message=_redact_err(exc, cfg.openai_base_url)[:240])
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
