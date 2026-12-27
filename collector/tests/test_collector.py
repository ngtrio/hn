from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import httpx

from hn_collector import main as collector_main
from hn_collector.config import CollectorConfig
from hn_collector.extractor import clean_html_text, extract_article
from hn_collector.hn_client import (
    _parse_comment,
    classify_hn_type,
    extract_clean_domain,
    format_comment_tree,
    parse_hn_external_id,
)
from hn_collector.llm import (
    LlmSynthesizer,
    LlmUsage,
    hydrate_featured_threads,
)
from hn_collector.main import decide_action
from hn_collector.models import (
    ExistingItemState,
    ExtractionResult,
    HnCandidate,
    LlmFeaturedThreadPick,
    LlmThreadNodePick,
    RawCommentNode,
)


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
    assert decide_action(cand, None, now) == "NEW"

    # 2. Delta < 30 -> METRICS_ONLY
    existing = ExistingItemState(
        id=cand.item_id,
        score=120,
        num_comments=25,
        last_summarized_comments=25,
        ingested_at=(now - timedelta(hours=3)).isoformat(),
        last_comment_refreshed_at=None,
    )
    assert decide_action(_make_candidate(num_comments=50), existing, now) == "METRICS_ONLY"

    # 3. Delta >= 30 AND elapsed >= 2h -> REFRESH_COMMENTS
    assert decide_action(_make_candidate(num_comments=55), existing, now) == "REFRESH_COMMENTS"

    # 4. Delta >= 30 BUT refreshed < 2h ago -> METRICS_ONLY (cooldown)
    recently_refreshed = existing.model_copy(
        update={
            "last_summarized_comments": 55,
            "last_comment_refreshed_at": (now - timedelta(minutes=45)).isoformat(),
        }
    )
    assert decide_action(_make_candidate(num_comments=120), recently_refreshed, now) == "METRICS_ONLY"

    # 5. Once cooldown passes and +30 new comments arrive, refreshes again
    cooled_down = recently_refreshed.model_copy(
        update={"last_comment_refreshed_at": (now - timedelta(hours=3)).isoformat()}
    )
    assert decide_action(_make_candidate(num_comments=120), cooled_down, now) == "REFRESH_COMMENTS"


def test_parse_comment_cleans_html_once_and_preserves_generics() -> None:
    node = _parse_comment(
        {
            "id": 500,
            "author": "cpp_dev",
            "created_at": "2026-12-10T02:00:00Z",
            "text": "<p>Use <code>std::vector&lt;int&gt;</code> &amp; move semantics.</p>",
            "children": [],
        }
    )
    assert node is not None
    assert node.text == "Use std::vector<int> & move semantics."

    transcript, ref_index = format_comment_tree([node])
    assert "std::vector<int>" in transcript
    assert ref_index[1].text == "Use std::vector<int> & move semantics."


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
            text=long_text.strip(),
            children=[
                RawCommentNode(
                    id="201",
                    author="TanZeng",
                    created_at="2026-12-10T02:20:00Z",
                    text="OP here, fixed in v2!",  # short OP reply must NOT be dropped!
                )
            ],
        ),
    ]

    transcript, ref_index = format_comment_tree(roots)
    assert len(ref_index) == 2
    assert ref_index[1].id == "200"
    assert ref_index[2].id == "201"
    assert "[1] (@silicon_vet)" in transcript
    assert "  [2] (@TanZeng) OP here, fixed in v2!" in transcript
    assert "...\n" not in transcript
    assert len(ref_index[1].text) > 1500

    hydrated = hydrate_featured_threads(
        [
            LlmFeaturedThreadPick(
                stance="debate",
                summary_zh="业内老兵指出商用交换机芯片验证复杂度高，原作者回应已在 v2 修复。",
                ref=1,
                zh="Broadcom 交换芯片完整深度复盘。",
                replies=[
                    LlmThreadNodePick(ref=2, zh="原作者回复：已在 v2 修复！"),
                    LlmThreadNodePick(ref=999, zh="编造评论"),
                ],
            ),
            LlmFeaturedThreadPick(stance="skeptical", summary_zh="不存在", ref=9999, zh="不存在根评论"),
        ],
        ref_index,
    )
    assert len(hydrated) == 1
    assert hydrated[0].id == "200"
    assert hydrated[0].author == "silicon_vet"
    assert hydrated[0].stance == "debate"
    assert hydrated[0].summary_zh is not None
    assert hydrated[0].en == ref_index[1].text
    assert len(hydrated[0].replies) == 1
    assert hydrated[0].replies[0].id == "201"
    assert hydrated[0].replies[0].stance is None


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
    assert synth_default.client.max_retries == 0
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


def test_parse_hn_external_id_and_remote_settings() -> None:
    assert parse_hn_external_id("50818230") == "50818230"
    assert parse_hn_external_id("hn:50818230") == "50818230"
    assert parse_hn_external_id("https://news.ycombinator.com/item?id=50818230") == "50818230"
    assert parse_hn_external_id("https://hn.ngtrio.com/post/hn:50818230") == "50818230"
    assert parse_hn_external_id("https://hn.ngtrio.com/post/50818230") == "50818230"
    assert parse_hn_external_id("https://hn.ngtrio.com/?post=50818230") == "50818230"

    cfg = _make_config()
    merged = cfg.with_remote_settings({
        "story_min_points": 150,
        "lookback_hours": 72,
        "refresh_min_interval_hours": 1.5,
        "concurrency": 6,
        "max_context_chars": 80000,
        "full_batch_max_items": 10,
        "full_batch_max_chars": 4000,
    })
    assert merged.story_min_points == 150
    assert merged.lookback_hours == 72
    assert merged.refresh_min_interval_hours == 1.5
    assert merged.show_hn_min_points == 50
    assert merged.concurrency == 6
    assert merged.max_context_chars == 80000
    assert merged.full_batch_max_items == 10
    assert merged.full_batch_max_chars == 4000


def test_translate_full_comments_preserves_hierarchy_and_deleted_parents() -> None:
    roots = [
        RawCommentNode(
            id="10",
            author="deleted",
            created_at="2026-12-10T01:00:00Z",
            text="[deleted]",
            children=[
                RawCommentNode(
                    id="11",
                    author="alice",
                    created_at="2026-12-10T01:05:00Z",
                    text="Reply under deleted parent.",
                )
            ],
        ),
        RawCommentNode(
            id="20",
            author="bob",
            created_at="2026-12-10T01:10:00Z",
            text="Root technical observation.",
            children=[
                RawCommentNode(
                    id="21",
                    author="carol",
                    created_at="2026-12-10T01:15:00Z",
                    text="Deep follow-up on latency.",
                )
            ],
        ),
    ]

    synth = LlmSynthesizer(_make_config(concurrency=2))

    async def fake_create(**kwargs):
        user_msg = kwargs["messages"][1]["content"]
        items = []
        for ref in (1, 2, 3):
            if f"[{ref}]" in user_msg:
                items.append(f'{{"ref":{ref},"zh":"中文翻译 #{ref}"}}')
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content=f'{{"translations":[{",".join(items)}]}}'))],
            usage=SimpleNamespace(prompt_tokens=300, completion_tokens=100),
        )

    synth.client.chat.completions.create = fake_create  # type: ignore[method-assign]
    usage = LlmUsage()
    tree, count = asyncio.run(synth.translate_full_comments(_make_candidate(), roots, usage))
    assert count == 3
    assert len(tree) == 2
    assert tree[0].id == "10"
    assert tree[0].zh == "（该条父评论已删除）"
    assert tree[0].replies[0].id == "11"
    assert tree[0].replies[0].zh == "中文翻译 #1"
    assert tree[1].id == "20"
    assert tree[1].zh == "中文翻译 #2"
    assert tree[1].replies[0].id == "21"
    assert tree[1].replies[0].zh == "中文翻译 #3"


def test_translate_full_comments_incremental_reuse() -> None:
    roots = [
        RawCommentNode(
            id="20",
            author="bob",
            created_at="2026-12-10T01:10:00Z",
            text="Unchanged root comment.",
            children=[
                RawCommentNode(
                    id="21",
                    author="carol",
                    created_at="2026-12-10T01:15:00Z",
                    text="Edited follow-up comment v2.",
                ),
                RawCommentNode(
                    id="22",
                    author="dave",
                    created_at="2026-12-10T01:20:00Z",
                    text="Brand new reply.",
                ),
            ],
        )
    ]
    existing_threads = [
        {
            "id": "20",
            "author": "bob",
            "created_at": "2026-12-10T01:10:00Z",
            "zh": "已缓存的旧译文",
            "en": "Unchanged root comment.",
            "replies": [
                {
                    "id": "21",
                    "author": "carol",
                    "created_at": "2026-12-10T01:15:00Z",
                    "zh": "旧版本译文",
                    "en": "Old follow-up comment v1.",
                    "replies": [],
                }
            ],
        }
    ]

    synth = LlmSynthesizer(_make_config(concurrency=2))
    prompts_seen: list[str] = []

    async def fake_create(**kwargs):
        user_msg = kwargs["messages"][1]["content"]
        prompts_seen.append(user_msg)
        return SimpleNamespace(
            choices=[
                SimpleNamespace(
                    message=SimpleNamespace(
                        content='{"translations":[{"ref":2,"zh":"更新后的译文 v2"},{"ref":3,"zh":"新增回复译文"}]}'
                    )
                )
            ],
            usage=SimpleNamespace(prompt_tokens=120, completion_tokens=60),
        )

    synth.client.chat.completions.create = fake_create  # type: ignore[method-assign]
    usage = LlmUsage()
    tree, count = asyncio.run(
        synth.translate_full_comments(_make_candidate(), roots, usage, existing_threads=existing_threads)
    )
    assert count == 3
    assert usage.calls == 1
    assert len(prompts_seen) == 1
    assert "[1]" not in prompts_seen[0]
    assert "(context: reply to @bob:" in prompts_seen[0]
    assert tree[0].zh == "已缓存的旧译文"
    assert tree[0].replies[0].zh == "更新后的译文 v2"
    assert tree[0].replies[1].zh == "新增回复译文"


def test_single_item_full_comments_pipeline(monkeypatch) -> None:
    cand = _make_candidate(external_id="42501234", num_comments=2)
    roots = [
        RawCommentNode(
            id="901",
            author="dev1",
            created_at="2026-12-11T00:00:00Z",
            text="First comment",
            children=[
                RawCommentNode(
                    id="902",
                    author="dev2",
                    created_at="2026-12-11T00:05:00Z",
                    text="Second comment",
                )
            ],
        )
    ]
    posted: list[tuple[str, dict]] = []

    async def fake_single(_http, raw_id):
        assert raw_id == "https://news.ycombinator.com/item?id=42501234"
        return cand, None, roots

    async def fake_extract(_http, _url, _story_text, _gh, _max):
        return ExtractionResult(status="html", text="Article full text body")

    async def fake_get(self, url, **_kw):
        if url.endswith("/api/internal/config"):
            return SimpleNamespace(status_code=200, json=lambda: {"settings": {}}, raise_for_status=lambda: None)
        if url.endswith("/api/internal/state"):
            return SimpleNamespace(status_code=200, json=lambda: {"items": {}}, raise_for_status=lambda: None)
        raise AssertionError(f"Unexpected GET {url}")

    async def fake_post(self, url, json=None, **_kw):
        posted.append((url, json))
        return SimpleNamespace(status_code=200, json=lambda: {"ok": True}, raise_for_status=lambda: None)

    async def fake_create(self, **kwargs):
        sys_msg = kwargs["messages"][0]["content"]
        if "TARGET COMMENTS" in kwargs["messages"][1]["content"]:
            content = '{"translations":[{"ref":1,"zh":"第一条评论"},{"ref":2,"zh":"第二条评论"}]}'
        elif "summarizing a Hacker News article" in sys_msg:
            content = '{"title_zh":"测试标题","tldr_zh":"测试导读","category":"systems","tags":["Test"],"article_points_zh":["要点1"]}'
        else:
            content = '{"comment_consensus_zh":"社区一致好评","featured_threads":[{"stance":"insight","summary_zh":"核心洞察","ref":1,"zh":"第一条精选","replies":[]}]}'
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content=content))],
            usage=SimpleNamespace(prompt_tokens=200, completion_tokens=80),
        )

    monkeypatch.setattr(collector_main.CollectorConfig, "from_env", classmethod(lambda cls: _make_config()))
    monkeypatch.setattr(collector_main, "fetch_single_item", fake_single)
    monkeypatch.setattr(collector_main, "extract_article", fake_extract)
    monkeypatch.setattr(httpx.AsyncClient, "get", fake_get)
    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    monkeypatch.setattr("openai.resources.chat.completions.AsyncCompletions.create", fake_create)

    code = asyncio.run(
        collector_main.run_collector(
            item_id="https://news.ycombinator.com/item?id=42501234",
            full_comments=True,
            job_id=7,
        )
    )
    assert code == 0

    ingest_calls = [body for url, body in posted if url.endswith("/api/internal/ingest")]
    assert len(ingest_calls) == 1
    assert len(ingest_calls[0]["upsert_full"]) == 1
    assert len(ingest_calls[0]["upsert_full_comments"]) == 1
    assert ingest_calls[0]["upsert_full_comments"][0]["id"] == "hn:42501234"
    assert ingest_calls[0]["upsert_full_comments"][0]["full_comments_count"] == 2

    # Single-item deep-read runs should NOT pollute /stats sync_runs
    assert not [url for url, _ in posted if url.endswith("/api/internal/runs")]

    job_calls = [body for url, body in posted if url.endswith("/api/internal/job")]
    assert job_calls[0]["status"] == "running"
    assert job_calls[-1]["status"] == "done"
    assert "progress_done" not in job_calls[-1]


def test_single_item_full_comments_update_skips_featured_reanalysis(monkeypatch) -> None:
    cand = _make_candidate(external_id="42501234", score=260, num_comments=32)
    roots = [
        RawCommentNode(id="901", author="dev1", created_at="2026-12-11T00:00:00Z", text="Old comment"),
        RawCommentNode(id="902", author="dev2", created_at="2026-12-11T00:05:00Z", text="New comment"),
    ]
    posted: list[tuple[str, dict]] = []
    llm_systems: list[str] = []

    async def fake_single(_http, _raw_id):
        return cand, None, roots

    async def fake_get(self, url, **_kw):
        if url.endswith("/api/internal/config"):
            return SimpleNamespace(status_code=200, json=lambda: {"settings": {}}, raise_for_status=lambda: None)
        if url.endswith("/api/internal/state"):
            return SimpleNamespace(
                status_code=200,
                json=lambda: {
                    "items": {
                        "hn:42501234": {
                            "id": "hn:42501234",
                            "score": 210,
                            "num_comments": 30,
                            "last_summarized_comments": 30,
                            "full_comments_count": 1,
                            "ingested_at": "2026-12-10T00:00:00Z",
                            "last_comment_refreshed_at": None,
                        }
                    }
                },
                raise_for_status=lambda: None,
            )
        if url.endswith("/api/internal/full-comments"):
            return SimpleNamespace(
                status_code=200,
                json=lambda: {"threads": [{"id": "901", "author": "dev1", "created_at": "2026-12-11T00:00:00Z", "zh": "旧评论译文", "en": "Old comment", "replies": []}]},
                raise_for_status=lambda: None,
            )
        raise AssertionError(f"Unexpected GET {url}")

    async def fake_post(self, url, json=None, **_kw):
        posted.append((url, json))
        return SimpleNamespace(status_code=200, json=lambda: {"ok": True}, raise_for_status=lambda: None)

    async def fake_create(self, **kwargs):
        llm_systems.append(kwargs["messages"][0]["content"])
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content='{"translations":[{"ref":2,"zh":"新评论译文"}]}'))],
            usage=SimpleNamespace(prompt_tokens=80, completion_tokens=30),
        )

    monkeypatch.setattr(collector_main.CollectorConfig, "from_env", classmethod(lambda cls: _make_config()))
    monkeypatch.setattr(collector_main, "fetch_single_item", fake_single)
    monkeypatch.setattr(httpx.AsyncClient, "get", fake_get)
    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    monkeypatch.setattr("openai.resources.chat.completions.AsyncCompletions.create", fake_create)

    code = asyncio.run(collector_main.run_collector(item_id="42501234", full_comments=True, job_id=9))
    assert code == 0
    # Only full-comment translation ran; featured-comment reanalysis was skipped!
    assert len(llm_systems) == 1
    assert "translating a full Hacker News discussion thread" in llm_systems[0]

    ingest_body = [body for url, body in posted if url.endswith("/api/internal/ingest")][0]
    assert "refresh_comments" not in ingest_body
    assert ingest_body["update_metrics"][0]["score"] == 260
    assert ingest_body["update_metrics"][0]["num_comments"] == 32
    assert ingest_body["upsert_full_comments"][0]["full_comments_count"] == 2


def test_regular_sync_auto_refreshes_tracked_deep_metrics(monkeypatch) -> None:
    posted: list[tuple[str, dict]] = []

    async def fake_discover(_http, _cfg):
        return []

    async def fake_live_metrics(_http, ext_ids):
        assert ext_ids == ["40000123"]
        return {"40000123": (520, 310)}

    async def fake_get(self, url, **_kw):
        if url.endswith("/api/internal/config"):
            return SimpleNamespace(
                status_code=200,
                json=lambda: {
                    "settings": {},
                    "tracked_deep": [
                        {
                            "id": "hn:40000123",
                            "external_id": "40000123",
                            "score": 480,
                            "num_comments": 260,
                            "full_comments_count": 260,
                        }
                    ],
                },
                raise_for_status=lambda: None,
            )
        raise AssertionError(f"Unexpected GET {url}")

    async def fake_post(self, url, json=None, **_kw):
        posted.append((url, json))
        return SimpleNamespace(status_code=200, json=lambda: {"ok": True}, raise_for_status=lambda: None)

    monkeypatch.setattr(collector_main.CollectorConfig, "from_env", classmethod(lambda cls: _make_config()))
    monkeypatch.setattr(collector_main, "discover_candidates", fake_discover)
    monkeypatch.setattr(collector_main, "fetch_live_metrics", fake_live_metrics)
    monkeypatch.setattr(httpx.AsyncClient, "get", fake_get)
    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    code = asyncio.run(collector_main.run_collector())
    assert code == 0

    ingest_calls = [body for url, body in posted if url.endswith("/api/internal/ingest")]
    assert len(ingest_calls) == 1
    assert ingest_calls[0]["update_metrics"][0]["id"] == "hn:40000123"
    assert ingest_calls[0]["update_metrics"][0]["score"] == 520
    assert ingest_calls[0]["update_metrics"][0]["num_comments"] == 310
    assert len([url for url, _ in posted if url.endswith("/api/internal/runs")]) == 1
