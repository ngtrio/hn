from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import httpx

from hn_collector import main as collector_main
from hn_collector.comments import format_comment_tree
from hn_collector.config import CollectorConfig
from hn_collector.extractor import clean_html_text, extract_article
from hn_collector.hn_client import classify_hn_type, extract_clean_domain
from hn_collector.llm import (
    LlmSynthesizer,
    LlmUsage,
    hydrate_featured_threads,
    hydrate_perspectives,
)
from hn_collector.models import (
    ExistingItemState,
    ExtractionResult,
    HnCandidate,
    LlmPerspectivePick,
    LlmThreadNodePick,
    RawCommentNode,
)
from hn_collector.triage import TriageAction, decide_action


def _make_candidate(**overrides) -> HnCandidate:
    base = dict(
        external_id="50818230",
        hn_type="story",
        title_original="Building a switch ASIC from scratch",
        url="https://example.com/asic",
        discussion_url="https://news.ycombinator.com/item?id=50818230",
        domain="example.com",
        author="TanZeng",
        score=210,
        num_comments=30,
        published_at="2026-12-10T01:00:00Z",
    )
    base.update(overrides)
    return HnCandidate(**base)


def _make_config(**overrides) -> CollectorConfig:
    base = dict(
        ingest_api_url="http://localhost:4173",
        ingest_api_token="test-token",
        openai_api_key="test-key",
        openai_base_url="https://api.openai.com/v1",
        openai_model="gpt-5-mini",
        openai_reasoning_effort=None,
        openai_temperature=None,
        github_token=None,
        story_min_points=100,
        show_hn_min_points=50,
        ask_hn_min_points=50,
        lookback_hours=48,
        refresh_min_new_comments=30,
        refresh_min_interval_hours=2.0,
        max_items_per_run=20,
        concurrency=4,
        max_context_chars=0,
    )
    base.update(overrides)
    return CollectorConfig(**base)


def test_triage_simple_incremental_rule() -> None:
    now = datetime(2026, 12, 10, 12, 0, 0, tzinfo=timezone.utc)
    cand = _make_candidate(num_comments=30)

    # 1. Never seen -> NEW
    assert decide_action(cand, None, now) == TriageAction.NEW

    # 2. Delta < 30 -> METRICS_ONLY
    existing = ExistingItemState(
        id=cand.item_id,
        score=120,
        num_comments=25,
        last_summarized_comments=25,
        comment_refresh_count=0,
        ingested_at=(now - timedelta(hours=3)).isoformat(),
        last_comment_refreshed_at=None,
        extraction_status="html",
    )
    assert decide_action(_make_candidate(num_comments=50), existing, now) == TriageAction.METRICS_ONLY

    # 3. Delta >= 30 AND elapsed >= 2h -> REFRESH_COMMENTS
    assert decide_action(_make_candidate(num_comments=55), existing, now) == TriageAction.REFRESH_COMMENTS

    # 4. Delta >= 30 BUT refreshed < 2h ago -> METRICS_ONLY (cooldown)
    recently_refreshed = existing.model_copy(
        update={
            "comment_refresh_count": 2,
            "last_summarized_comments": 55,
            "last_comment_refreshed_at": (now - timedelta(minutes=45)).isoformat(),
        }
    )
    assert decide_action(_make_candidate(num_comments=120), recently_refreshed, now) == TriageAction.METRICS_ONLY

    # 5. No hard 2-refresh cap: once cooldown passes and +30 new comments arrive, refreshes again
    cooled_down = recently_refreshed.model_copy(
        update={"last_comment_refreshed_at": (now - timedelta(hours=3)).isoformat()}
    )
    assert decide_action(_make_candidate(num_comments=120), cooled_down, now) == TriageAction.REFRESH_COMMENTS


def test_full_comment_tree_and_hydration() -> None:
    long_text = "Detailed first-hand Broadcom switch silicon analysis. " * 30  # > 1500 chars, must NOT truncate!
    roots = [
        RawCommentNode(
            id="100",
            author="deleted_user",
            created_at="2026-12-10T02:00:00Z",
            text="[deleted]",
        ),
        RawCommentNode(
            id="200",
            author="silicon_vet",
            created_at="2026-12-10T02:05:00Z",
            text=f"<p>{long_text}</p>",
            children=[
                RawCommentNode(
                    id="201",
                    author="TanZeng",
                    created_at="2026-12-10T02:20:00Z",
                    text="<p>OP here, fixed in v2!</p>",  # short OP reply must NOT be dropped!
                )
            ],
        ),
    ]

    formatted = format_comment_tree(roots)
    assert formatted.total_count == 2
    assert formatted.ref_index[1].id == "200"
    assert formatted.ref_index[2].id == "201"
    assert "[1] (@silicon_vet)" in formatted.transcript
    assert "  [2] (@TanZeng) OP here, fixed in v2!" in formatted.transcript
    assert "<p>" not in formatted.transcript
    assert "...\n" not in formatted.transcript
    assert len(formatted.ref_index[1].text) > 1500

    perspectives = hydrate_perspectives(
        [
            LlmPerspectivePick(ref=1, stance="insight", summary_zh="QoS 与缓冲验证是商用交换机主要成本。"),
            LlmPerspectivePick(ref=999, stance="skeptical", summary_zh="编造的不存在评论"),
        ],
        formatted.ref_index,
    )
    assert len(perspectives) == 1
    assert perspectives[0].author == "silicon_vet"
    assert perspectives[0].comment_id == "200"

    hydrated = hydrate_featured_threads(
        [
            LlmThreadNodePick(
                ref=1,
                zh="Broadcom 交换芯片完整深度复盘。",
                replies=[
                    LlmThreadNodePick(ref=2, zh="原作者回复：已在 v2 修复！"),
                    LlmThreadNodePick(ref=999, zh="编造评论"),
                ],
            ),
            LlmThreadNodePick(ref=9999, zh="不存在根评论"),
        ],
        formatted.ref_index,
    )
    assert len(hydrated) == 1
    assert hydrated[0].id == "200"
    assert hydrated[0].author == "silicon_vet"
    assert hydrated[0].en == formatted.ref_index[1].text
    assert len(hydrated[0].replies) == 1
    assert hydrated[0].replies[0].id == "201"


def test_hn_classification_and_extractor_degradation() -> None:
    assert classify_hn_type(["job"], "Acme (YC S24) is hiring") is None
    assert classify_hn_type(["story", "show_hn"], "Show HN: Foo") == "show_hn"
    assert classify_hn_type(["story", "ask_hn"], "Ask HN: Bar") == "ask_hn"
    assert classify_hn_type(["story"], "Regular story") == "story"
    assert extract_clean_domain("https://www.github.com/org/repo") == "github.com"
    assert clean_html_text("<p>Hello &amp; world</p>") == "Hello & world"

    async def check_extract() -> None:
        async with httpx.AsyncClient() as client:
            res_media = await extract_article(client, "https://www.youtube.com/watch?v=abc", None)
            assert res_media.status == "restricted"
            assert res_media.reason == "media_only"

            long_body = "PostgreSQL migration engineering notes. " * 500  # ~20,000 chars -> must NOT truncate when max_chars=0
            res_text = await extract_article(client, None, f"<p>{long_body}</p>")
            assert res_text.status == "hn_text"
            assert len(res_text.text) > 19_000

    asyncio.run(check_extract())


def test_llm_optional_params_and_decoupled_calls() -> None:
    synth_default = LlmSynthesizer(_make_config())
    kw_default = synth_default._build_kwargs([{"role": "user", "content": "hi"}])
    assert "stream" not in kw_default
    assert "temperature" not in kw_default
    assert "reasoning_effort" not in kw_default

    synth_opts = LlmSynthesizer(_make_config(openai_reasoning_effort="low", openai_temperature=0.2))
    kw_opts = synth_opts._build_kwargs([{"role": "user", "content": "hi"}])
    assert kw_opts["temperature"] == 0.2
    assert kw_opts["reasoning_effort"] == "low"

    async def fake_create(**_kwargs):
        return SimpleNamespace(
            choices=[
                SimpleNamespace(
                    message=SimpleNamespace(
                        content='{"title_zh":"开源交换机 ASIC","tldr_zh":"用开源 EDA 流片交换机。","category":"hardware","tags":["ASIC"],"article_points_zh":["要点一","要点二"]}'
                    )
                )
            ],
            usage=SimpleNamespace(prompt_tokens=1500, completion_tokens=120),
        )

    synth_opts.client.chat.completions.create = fake_create  # type: ignore[method-assign]
    usage = LlmUsage()
    out = asyncio.run(synth_opts.summarize_article(_make_candidate(), "Full article body...", usage))
    assert out.title_zh == "开源交换机 ASIC"
    assert out.category == "hardware"
    assert usage.calls == 1
    assert usage.prompt_tokens == 1500
    assert usage.completion_tokens == 120


def test_run_collector_respects_concurrency_and_limit(monkeypatch) -> None:
    cands = [_make_candidate(external_id=str(50000 + i), url=f"https://example.com/{i}") for i in range(10)]
    active = peak = completed = 0

    async def fake_discover(_http, _cfg):
        return cands

    async def fake_comments(_http, _ext_id):
        nonlocal active, peak, completed
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0.02)
        active -= 1
        completed += 1
        return None, []

    async def fake_extract(_http, _url, _story_text, _gh_token, _max_chars):
        await asyncio.sleep(0.02)
        return ExtractionResult(status="html", text="body")

    monkeypatch.setattr(collector_main.CollectorConfig, "from_env", classmethod(lambda cls: _make_config(concurrency=3)))
    monkeypatch.setattr(collector_main, "discover_candidates", fake_discover)
    monkeypatch.setattr(collector_main, "fetch_comment_tree", fake_comments)
    monkeypatch.setattr(collector_main, "extract_article", fake_extract)

    code = asyncio.run(collector_main.run_collector(dry_run=True, limit=6))
    assert code == 0
    assert completed == 6
    assert peak == 3
