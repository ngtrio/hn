from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

CategoryId = Literal[
    "ai",
    "programming",
    "systems",
    "opensource",
    "web",
    "data",
    "security",
    "hardware",
    "business",
    "science",
    "culture",
    "other",
]

HnType = Literal["story", "show_hn", "ask_hn", "poll"]
ExtractionStatus = Literal["html", "github", "pdf", "hn_text", "restricted"]
Stance = Literal["insight", "support", "skeptical", "related"]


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


class LlmPerspective(BaseModel):
    stance: Stance
    author: str
    comment_id: str
    summary_zh: str


class LlmThreadNodePick(BaseModel):
    id: str
    zh: str
    replies: list[LlmThreadNodePick] = Field(default_factory=list)


class LlmFullOutput(BaseModel):
    title_zh: str = Field(min_length=1)
    tldr_zh: str = Field(min_length=1)
    category: CategoryId = "other"
    tags: list[str] = Field(default_factory=list, max_length=5)
    article_points_zh: list[str] = Field(default_factory=list, max_length=6)
    comment_consensus_zh: str = ""
    comment_perspectives: list[LlmPerspective] = Field(default_factory=list, max_length=6)
    featured_threads: list[LlmThreadNodePick] = Field(default_factory=list, max_length=4)


class LlmRefreshOutput(BaseModel):
    comment_consensus_zh: str = ""
    comment_perspectives: list[LlmPerspective] = Field(default_factory=list, max_length=6)
    featured_threads: list[LlmThreadNodePick] = Field(default_factory=list, max_length=4)


class HydratedCommentThread(BaseModel):
    id: str
    author: str
    created_at: str
    zh: str
    en: str
    replies: list[HydratedCommentThread] = Field(default_factory=list)


class ExistingItemState(BaseModel):
    id: str
    score: int
    num_comments: int
    last_summarized_comments: int
    comment_refresh_count: int
    ingested_at: str
    extraction_status: str


class BudgetWindowState(BaseModel):
    llm_calls: int = 0
    estimated_cost_usd: float = 0.0


class InternalStateResponse(BaseModel):
    items: dict[str, ExistingItemState] = Field(default_factory=dict)
    budget_24h: BudgetWindowState = Field(default_factory=BudgetWindowState)
