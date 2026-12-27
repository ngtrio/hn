import type { CategoryId, Stance } from './categories'

export type HnType = 'story' | 'show_hn' | 'ask_hn' | 'poll'
export type ChannelFilter = 'all' | 'show_hn' | 'ask_hn' | 'deep'
export type ExtractionStatus = 'html' | 'github' | 'pdf' | 'hn_text' | 'restricted'
export type SortMode = 'latest' | 'score' | 'comments'
export type ManualJobStatus = 'queued' | 'running' | 'done' | 'error'
export type ManualJobType = 'full_comments' | 'sync_now'

export interface CommentThread {
  id: string
  author: string
  created_at: string
  zh: string
  en?: string
  stance?: Stance
  summary_zh?: string
  replies?: CommentThread[]
}

export interface FeedItem {
  id: string
  external_id: string
  hn_type: HnType
  url: string | null
  discussion_url: string
  domain: string | null
  author: string | null
  title_original: string
  title_zh: string
  tldr_zh: string
  category: CategoryId
  tags: string[]
  article_points_zh: string[]
  comment_consensus_zh: string | null
  featured_threads: CommentThread[]
  full_comments_count: number
  full_comments_updated_at: string | null
  full_threads?: CommentThread[]
  extraction_status: ExtractionStatus
  extraction_reason: string | null
  score: number
  num_comments: number
  last_summarized_comments: number
  last_comment_refreshed_at: string | null
  model_name: string | null
  published_at: string
  ingested_at: string
  ingested_date: string
  metrics_updated_at: string
}

export interface FeedQuery {
  type?: ChannelFilter
  cat?: string
  tag?: string
  sort?: SortMode
  cursor?: string
  limit?: number
}

export interface FeedListResult {
  items: FeedItem[]
  nextCursor: string | null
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
  model_name: string | null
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
  tokens7d: number
  tokens30d: number
  recentRuns: SyncRunRecord[]
}

export const toPostSlug = (id: string): string => {
  let s = id.trim()
  try { s = decodeURIComponent(s) } catch {}
  return s.replace(/^hn:/i, '')
}

export const toItemId = (raw: string): string => {
  const slug = toPostSlug(raw)
  return /^\d+$/.test(slug) ? `hn:${slug}` : slug
}

export interface CollectorSettings {
  story_min_points: number
  show_hn_min_points: number
  ask_hn_min_points: number
  lookback_hours: number
  refresh_min_new_comments: number
  refresh_min_interval_hours: number
  max_items_per_run: number
  concurrency: number
  max_context_chars: number
  full_batch_max_items: number
  full_batch_max_chars: number
}

export const DEFAULT_COLLECTOR_SETTINGS: CollectorSettings = {
  story_min_points: 100,
  show_hn_min_points: 50,
  ask_hn_min_points: 50,
  lookback_hours: 48,
  refresh_min_new_comments: 30,
  refresh_min_interval_hours: 2,
  max_items_per_run: 20,
  concurrency: 4,
  max_context_chars: 0,
  full_batch_max_items: 15,
  full_batch_max_chars: 6000,
}

export interface ManualJobRecord {
  id: number
  job_type: ManualJobType
  external_id: string | null
  item_id: string | null
  status: ManualJobStatus
  message: string | null
  created_at: string
  started_at: string | null
  finished_at: string | null
}

export type AdminItemSummary = Pick<
  FeedItem,
  | 'id'
  | 'external_id'
  | 'hn_type'
  | 'title_zh'
  | 'title_original'
  | 'score'
  | 'num_comments'
  | 'full_comments_count'
  | 'full_comments_updated_at'
  | 'ingested_at'
>

export interface AdminOverviewResponse {
  dispatchConfigured: boolean
  githubRepo: string
  githubWorkflow: string
  settings: CollectorSettings
  jobs: ManualJobRecord[]
  trackedItems: AdminItemSummary[]
}

export type UpsertFullItemInput = Omit<
  FeedItem,
  'category' | 'last_comment_refreshed_at' | 'full_comments_count' | 'full_comments_updated_at' | 'full_threads'
> & { category: string }

export type RefreshCommentsItemInput = Pick<
  FeedItem,
  'id' | 'comment_consensus_zh' | 'featured_threads' | 'score' | 'num_comments' | 'last_summarized_comments' | 'metrics_updated_at'
> & { last_comment_refreshed_at: string; model_name?: string | null }

export type UpdateMetricsItemInput = Pick<FeedItem, 'id' | 'score' | 'num_comments' | 'metrics_updated_at'>

export interface UpsertFullCommentsInput {
  id: string
  full_threads: CommentThread[]
  full_comments_count: number
  updated_at: string
}

export type SyncRunInput = Omit<SyncRunRecord, 'id'> & { error_summary: string | null }

export interface IngestBatchPayload {
  upsert_full?: UpsertFullItemInput[]
  refresh_comments?: RefreshCommentsItemInput[]
  update_metrics?: UpdateMetricsItemInput[]
  upsert_full_comments?: UpsertFullCommentsInput[]
}

export interface InternalJobUpdateInput {
  id: number
  status: ManualJobStatus
  external_id?: string | null
  item_id?: string | null
  message?: string | null
}
