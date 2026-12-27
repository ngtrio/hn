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
  error_summary: string | null
}

export interface StatsDailyPoint {
  date: string
  label: string
  promptTokens: number
  completionTokens: number
  llmCalls: number
  newItems: number
  refreshedComments: number
  avgDurationMs: number
  extractionOkRate: number | null
  errorRuns: number
  partialRuns: number
}

export interface StatsCalendarDay {
  date: string
  monthLabel: string | null
  weekday: number
  weekIndex: number
  count: number
  tokens: number
  topStoryTitle: string | null
  topStoryScore: number
  level: 0 | 1 | 2 | 3 | 4
}

export interface StatsWeekHourCell {
  weekday: number
  hour: number
  items: number
  avgScore: number
  level: 0 | 1 | 2 | 3 | 4
}

export type StatsRangeKey = '7d' | '30d'

export interface StatsCategoryStat {
  id: CategoryId
  label: string
  shortLabel: string
  count: number
  prevCount: number
  pct: number
  avgScore: number
  deepCount: number
  dailyCounts: number[]
  topStoryTitle: string | null
  topStoryScore: number
}

export interface StatsDomainStat {
  domain: string
  count: number
  okRate: number
  avgScore: number
  avgComments: number
}

export interface StatsWindowData {
  days: number
  startDate: string
  endDate: string
  items: number
  prevItems: number
  deepItems: number
  showHn: number
  askHn: number
  extractionOk: number
  extractionRestricted: number
  prevExtractionOk: number
  prevExtractionRestricted: number
  tokens: number
  prevTokens: number
  promptTokens: number
  completionTokens: number
  llmCalls: number
  refreshed: number
  prevRefreshed: number
  runCount: number
  okRunCount: number
  p50DurationMs: number
  p95DurationMs: number
  maxDurationMs: number
  prevP50DurationMs: number
  categoryStats: StatsCategoryStat[]
  topDomains: StatsDomainStat[]
}

export interface StatsSummary {
  totalItems: number
  lastRun: SyncRunRecord | null
  windows: Record<StatsRangeKey, StatsWindowData>
  recentRuns: SyncRunRecord[]
  recentRunsOldestDate: string | null
  dailySeries30d: StatsDailyPoint[]
  calendar196d: StatsCalendarDay[]
  calendarStartDate: string
  calendarEndDate: string
  weekHourMatrix: StatsWeekHourCell[]
}

export const toItemId = (externalId: string): string => `hn:${externalId.trim()}`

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
> & { last_comment_refreshed_at: string; model_name: string }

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
