import type { CategoryId, Stance } from './categories'

export type HnType = 'story' | 'show_hn' | 'ask_hn' | 'poll'
export type ExtractionStatus = 'html' | 'github' | 'pdf' | 'hn_text' | 'restricted'
export type SortMode = 'latest' | 'score' | 'comments'

export interface CommentPerspective {
  stance: Stance
  author: string
  comment_id: string
  summary_zh: string
}

export interface CommentThread {
  id: string
  author: string
  created_at: string
  zh: string
  en?: string
  replies?: CommentThread[]
}

export interface FeedItem {
  id: string
  source: string
  external_id: string
  hn_type: HnType
  url: string | null
  discussion_url: string
  domain: string | null
  author: string | null
  title_original: string
  original_language: string
  title_zh: string
  tldr_zh: string
  category: CategoryId
  tags: string[]
  article_points_zh: string[]
  comment_consensus_zh: string | null
  comment_perspectives: CommentPerspective[]
  featured_threads: CommentThread[]
  extraction_status: ExtractionStatus
  extraction_reason: string | null
  score: number
  num_comments: number
  last_summarized_comments: number
  comment_refresh_count: number
  last_comment_refreshed_at: string | null
  model_name: string | null
  prompt_version: string | null
  published_at: string
  ingested_at: string
  ingested_date: string
  metrics_updated_at: string
}

export interface FeedQuery {
  type?: 'all' | 'show_hn' | 'ask_hn'
  cat?: string
  tag?: string
  sort?: SortMode
  date?: string
  q?: string
  limit?: number
}

export interface FeedListResult {
  items: FeedItem[]
  categoryCounts: Array<{ category: CategoryId; count: number }>
  typeCounts: {
    all: number
    show_hn: number
    ask_hn: number
  }
  lastUpdatedAt: string | null
}

export interface SyncRunRecord {
  id: number
  started_at: string
  finished_at: string
  duration_ms: number
  status: string
  discovered_count: number
  new_summarized: number
  comments_refreshed: number
  metrics_updated: number
  extraction_ok: number
  extraction_restricted: number
  llm_calls: number
  prompt_tokens: number
  completion_tokens: number
  estimated_cost_usd: number
  model_name: string | null
  error_summary: string | null
}

export interface StatsSummary {
  totalItems: number
  items24h: number
  items7d: number
  extractionOk7d: number
  extractionRestricted7d: number
  llmCalls24h: number
  promptTokens24h: number
  completionTokens24h: number
  cost24hUsd: number
  cost7dUsd: number
  cost30dUsd: number
  lastRun: SyncRunRecord | null
  recentRuns: SyncRunRecord[]
}

export interface UpsertFullItemInput {
  id: string
  source?: string
  external_id: string
  hn_type: HnType
  url: string | null
  discussion_url: string
  domain: string | null
  author: string | null
  title_original: string
  original_language?: string
  title_zh: string
  tldr_zh: string
  category: string
  tags: string[]
  article_points_zh: string[]
  comment_consensus_zh: string | null
  comment_perspectives: CommentPerspective[]
  featured_threads: CommentThread[]
  extraction_status: ExtractionStatus
  extraction_reason: string | null
  score: number
  num_comments: number
  last_summarized_comments: number
  model_name: string | null
  prompt_version: string | null
  published_at: string
  ingested_at: string
  ingested_date: string
  metrics_updated_at: string
}

export interface RefreshCommentsItemInput {
  id: string
  comment_consensus_zh: string | null
  comment_perspectives: CommentPerspective[]
  featured_threads: CommentThread[]
  score: number
  num_comments: number
  last_summarized_comments: number
  comment_refresh_count: number
  last_comment_refreshed_at: string
  metrics_updated_at: string
  model_name?: string | null
  prompt_version?: string | null
}

export interface UpdateMetricsItemInput {
  id: string
  score: number
  num_comments: number
  metrics_updated_at: string
}

export interface IngestBatchPayload {
  upsert_full?: UpsertFullItemInput[]
  refresh_comments?: RefreshCommentsItemInput[]
  update_metrics?: UpdateMetricsItemInput[]
}

export interface SyncRunInput {
  started_at: string
  finished_at: string
  duration_ms: number
  status: 'ok' | 'partial' | 'budget_capped' | 'error'
  discovered_count: number
  new_summarized: number
  comments_refreshed: number
  metrics_updated: number
  extraction_ok: number
  extraction_restricted: number
  llm_calls: number
  prompt_tokens: number
  completion_tokens: number
  estimated_cost_usd: number
  model_name: string | null
  error_summary: string | null
}
