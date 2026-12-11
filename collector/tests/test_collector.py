from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

import httpx

from types import SimpleNamespace

from hn_collector.comment_pruner import prune_comments
from hn_collector.config import CollectorConfig
from hn_collector.extractor import clean_html_text, extract_article
from hn_collector.hn_client import classify_hn_type, extract_clean_domain
from hn_collector.llm import LlmSynthesizer, LlmUsage, hydrate_featured_threads
from hn_collector.models import (
    ExistingItemState,
    HnCandidate,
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


def test_triage_state_machine() -> None:
    now = datetime(2026, 12, 10, 12, 0, 0, tzinfo=timezone.utc)
    cand = _make_candidate(num_comments=30)

    # 1. Never seen -> NEW
    assert decide_action(cand, None, now) == TriageAction.NEW

    # 2. Seen recently, few new comments -> METRICS_ONLY
    existing = ExistingItemState(
        id=cand.item_id,
        score=120,
        num_comments=25,
        last_summarized_comments=25,
        comment_refresh_count=0,
        ingested_at=(now - timedelta(hours=2)).isoformat(),
        extraction_status="html",
    )
    assert decide_action(cand, existing, now) == TriageAction.METRICS_ONLY

    # 3. 1st refresh triggered by >=50 comments and +15 delta
    cand_hot = _make_candidate(num_comments=55)
    assert decide_action(cand_hot, existing, now) == TriageAction.REFRESH_COMMENTS

    # 4. 1st refresh triggered by >=6h age and +15 delta even if <50 comments
    older = existing.model_copy(
        update={
            "ingested_at": (now - timedelta(hours=7)).isoformat(),
            "last_summarized_comments": 10,
        }
    )
    assert decide_action(_make_candidate(num_comments=26), older, now) == TriageAction.REFRESH_COMMENTS

    # 5. 2nd refresh requires >=150 comments and >=1.8x last_summarized_comments
    refreshed_once = existing.model_copy(
        update={"comment_refresh_count": 1, "last_summarized_comments": 80}
    )
    assert (
        decide_action(_make_candidate(num_comments=140), refreshed_once, now)
        == TriageAction.METRICS_ONLY
    )
    assert (
        decide_action(_make_candidate(num_comments=160), refreshed_once, now)
        == TriageAction.REFRESH_COMMENTS
    )

    # 6. Capped at 2 refreshes
    refreshed_twice = refreshed_once.model_copy(update={"comment_refresh_count": 2})
    assert (
        decide_action(_make_candidate(num_comments=500), refreshed_twice, now)
        == TriageAction.METRICS_ONLY
    )


def test_comment_pruner_and_hydration() -> None:
    roots = [
        RawCommentNode(
            id="100",
            author="shorty",
            created_at="2026-12-10T02:00:00Z",
            text="nice!",  # < 25 chars -> filtered
        ),
        RawCommentNode(
            id="200",
            author="silicon_vet",
            created_at="2026-12-10T02:05:00Z",
            text="<p>Having worked on switch silicon at Broadcom for 9 years, 80% of verification goes into QoS and microburst buffers.</p>",
            children=[
                RawCommentNode(
                    id="201",
                    author="TanZeng",
                    created_at="2026-12-10T02:20:00Z",
                    text="<p>100% agree! Preventing head-of-line starvation took three arbiter rewrites.</p>",
                )
            ],
        ),
    ]

    pruned = prune_comments(roots)
    assert "100" not in pruned.node_index
    assert "200" in pruned.node_index
    assert "201" in pruned.node_index
    assert "[id=200 | @silicon_vet]" in pruned.transcript
    assert "<p>" not in pruned.transcript

    # Hydrate LLM picks — fabricated id "999" must be dropped cleanly
    picks = [
        LlmThreadNodePick(
            id="200",
            zh="在 Broadcom 写了 9 年交换芯片，80% 验证成本都在 QoS 和微突发缓冲。",
            replies=[
                LlmThreadNodePick(id="201", zh="完全同意，防队头阻塞重写了三版仲裁器。"),
                LlmThreadNodePick(id="999", zh="编造的不存在评论"),
            ],
        ),
        LlmThreadNodePick(id="9999", zh="完全不存在的根评论"),
    ]
    hydrated = hydrate_featured_threads(picks, pruned.node_index)
    assert len(hydrated) == 1
    assert hydrated[0].author == "silicon_vet"
    assert "Broadcom" in hydrated[0].en
    assert len(hydrated[0].replies) == 1
    assert hydrated[0].replies[0].author == "TanZeng"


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

            res_text = await extract_article(
                client,
                None,
                "<p>We migrated our Postgres cluster to SQLite for read-heavy workloads.</p>",
            )
            assert res_text.status == "hn_text"
            assert "Postgres" in res_text.text

    asyncio.run(check_extract())


def _make_config(**overrides) -> CollectorConfig:
    base = dict(
        ingest_api_url="http://localhost:4173",
        ingest_api_token="test-token",
        openai_api_key="test-key",
        openai_base_url="https://api.openai.com/v1",
        openai_model="gpt-5-mini",
        openai_stream=False,
        openai_reasoning_effort=None,
        openai_temperature=None,
        github_token=None,
        story_min_points=100,
        show_hn_min_points=50,
        ask_hn_min_points=50,
        lookback_hours=48,
        max_llm_calls_per_run=20,
        max_llm_calls_per_day=120,
        max_daily_cost_usd=0.50,
        input_cost_per_1m=None,
        output_cost_per_1m=None,
    )
    base.update(overrides)
    return CollectorConfig(**base)


def test_llm_optional_params_and_streaming() -> None:
    # 1. Default: neither temperature nor reasoning_effort is sent
    synth_default = LlmSynthesizer(_make_config())
    kw_default = synth_default._build_completion_kwargs([{"role": "user", "content": "hi"}])
    assert "temperature" not in kw_default
    assert "reasoning_effort" not in kw_default
    assert "stream" not in kw_default

    # 2. Explicit temperature + reasoning_effort + stream
    synth_opts = LlmSynthesizer(
        _make_config(openai_stream=True, openai_reasoning_effort="low", openai_temperature=0.2)
    )
    kw_opts = synth_opts._build_completion_kwargs([{"role": "user", "content": "hi"}], stream=True)
    assert kw_opts["temperature"] == 0.2
    assert kw_opts["reasoning_effort"] == "low"
    assert kw_opts["stream"] is True
    assert kw_opts["stream_options"] == {"include_usage": True}

    # 3. Streaming reassembles chunks and captures usage
    async def fake_stream():
        yield SimpleNamespace(
            choices=[SimpleNamespace(delta=SimpleNamespace(content='{"comment_consensus_zh": "好'))],
            usage=None,
        )
        yield SimpleNamespace(
            choices=[
                SimpleNamespace(
                    delta=SimpleNamespace(
                        content='评", "comment_perspectives": [], "featured_threads": []}'
                    )
                )
            ],
            usage=None,
        )
        yield SimpleNamespace(
            choices=[],
            usage=SimpleNamespace(prompt_tokens=321, completion_tokens=45),
        )

    async def fake_create(**_kwargs):
        return fake_stream()

    synth_opts.client.chat.completions.create = fake_create  # type: ignore[method-assign]
    usage = LlmUsage()

    async def run_stream() -> str:
        return await synth_opts._complete_once([{"role": "user", "content": "hi"}], usage)

    raw = asyncio.run(run_stream())
    assert '"comment_consensus_zh": "好评"' in raw
    assert usage.calls == 1
    assert usage.prompt_tokens == 321
    assert usage.completion_tokens == 45
