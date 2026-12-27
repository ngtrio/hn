from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

CategoryId = Literal[
    "ai", "programming", "systems", "opensource", "web", "data",
    "security", "hardware", "business", "science", "culture", "other",
]
HnType = Literal["story", "show_hn", "ask_hn", "poll"]
ExtractionStatus = Literal["html", "github", "pdf", "hn_text", "restricted"]
Stance = Literal["insight", "skeptical", "debate", "support", "related"]


class HnCandidate(BaseModel):
    external_id: str
    hn_type: HnType
    title_original: str
    url: str | None = None
    discussion_url: str
    domain: str | None = None
    author: str | None = None
    score: int = 0
    num_comments: int = 0
    published_at: str
    story_text: str | None = None

    @property
    def item_id(self) -> str:
        return f"hn:{self.external_id}"


class RawCommentNode(BaseModel):
    id: str
    author: str
    created_at: str
    text: str
    children: list[RawCommentNode] = Field(default_factory=list)


class ExtractionResult(BaseModel):
    status: ExtractionStatus
    reason: str | None = None
    text: str = ""


class LlmThreadNodePick(BaseModel):
    ref: int
    zh: str
    replies: list[LlmThreadNodePick] = Field(default_factory=list)


class LlmFeaturedThreadPick(LlmThreadNodePick):
    stance: Stance = "insight"
    summary_zh: str = ""


class LlmCommentTranslationItem(BaseModel):
    ref: int
    zh: str


class LlmCommentTranslationBatch(BaseModel):
    translations: list[LlmCommentTranslationItem] = Field(default_factory=list)


class _LlmItemMeta(BaseModel):
    title_zh: str = Field(min_length=1)
    tldr_zh: str = Field(min_length=1)
    category: CategoryId = "other"
    tags: list[str] = Field(default_factory=list, max_length=5)


class LlmArticleOutput(_LlmItemMeta):
    article_points_zh: list[str] = Field(default_factory=list, max_length=10)


class LlmCommentsOutput(BaseModel):
    comment_consensus_zh: str = ""
    featured_threads: list[LlmFeaturedThreadPick] = Field(default_factory=list, max_length=6)


class LlmRestrictedOutput(_LlmItemMeta, LlmCommentsOutput):
    pass


class HydratedCommentThread(BaseModel):
    id: str
    author: str
    created_at: str
    zh: str
    en: str
    stance: Stance | None = None
    summary_zh: str | None = None
    replies: list[HydratedCommentThread] = Field(default_factory=list)


class ExistingItemState(BaseModel):
    id: str
    score: int
    num_comments: int
    last_summarized_comments: int
    comment_refresh_count: int
    full_comments_count: int = 0
    ingested_at: str
    last_comment_refreshed_at: str | None = None
    extraction_status: str


class InternalStateResponse(BaseModel):
    items: dict[str, ExistingItemState] = Field(default_factory=dict)


class TrackedDeepItem(BaseModel):
    id: str
    external_id: str
    score: int
    num_comments: int
    full_comments_count: int = 0


class InternalConfigResponse(BaseModel):
    settings: dict[str, int | float] = Field(default_factory=dict)
    tracked_deep: list[TrackedDeepItem] = Field(default_factory=list)
