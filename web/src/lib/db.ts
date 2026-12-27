import { isCategoryId } from './categories'
import {
  DEFAULT_COLLECTOR_SETTINGS,
  type AdminItemSummary,
  type CollectorSettings,
  type CommentThread,
  type ExtractionStatus,
  type FeedItem,
  type FeedListResult,
  type FeedQuery,
  type HnType,
  type IngestBatchPayload,
  type InternalJobUpdateInput,
  type ManualJobRecord,
  type ManualJobType,
  type SortMode,
  type StatsSummary,
  type SyncRunInput,
  type SyncRunRecord,
} from './types'

const FULL_COMMENTS_CHUNK_CHARS = 45_000
const STALE_JOB_MINUTES = 30
const ADMIN_ITEM_COLS =
  'id, external_id, hn_type, title_zh, title_original, score, num_comments, full_comments_count, full_comments_updated_at, ingested_at'
const TRACKED_DEEP_SQL = `SELECT ${ADMIN_ITEM_COLS} FROM items WHERE full_comments_count > 0 ORDER BY full_comments_updated_at DESC, ingested_at DESC LIMIT 200`

type RawItemRow = Omit<
  FeedItem,
  'hn_type' | 'category' | 'tags' | 'article_points_zh' | 'featured_threads' | 'extraction_status' | 'full_threads'
> & {
  hn_type: string
  category: string
  tags_json: string
  article_points_json: string
  featured_threads_json: string
  extraction_status: string
}

const parseJson = <T,>(raw: string | null | undefined, fallback: T): T => {
  try {
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function hydrateItem(row: RawItemRow): FeedItem {
  const { tags_json, article_points_json, featured_threads_json, ...rest } = row
  return {
    ...rest,
    hn_type: (row.hn_type as HnType) || 'story',
    category: isCategoryId(row.category) ? row.category : 'other',
    tags: parseJson<string[]>(tags_json, []),
    article_points_zh: parseJson<string[]>(article_points_json, []),
    featured_threads: parseJson<CommentThread[]>(featured_threads_json, []),
    full_comments_count: Number(row.full_comments_count ?? 0),
    full_comments_updated_at: row.full_comments_updated_at ?? null,
    extraction_status: (row.extraction_status as ExtractionStatus) || 'html',
  }
}

function encodeCursor(sort: SortMode, item: FeedItem, deepLatest: boolean): string {
  const v =
    sort === 'score'
      ? item.score
      : sort === 'comments'
        ? item.num_comments
        : deepLatest
          ? (item.full_comments_updated_at ?? item.ingested_at)
          : item.ingested_at
  return JSON.stringify({ s: deepLatest ? 'deep_latest' : sort, v, p: item.published_at, id: item.id })
}

function decodeCursor(
  raw: string | undefined,
  sort: SortMode,
  deepLatest: boolean,
): { v: string | number; p: string; id: string } | null {
  if (!raw) return null
  try {
    const o = JSON.parse(raw) as Record<string, unknown>
    if (o.s !== (deepLatest ? 'deep_latest' : sort) || typeof o.p !== 'string' || !o.p || typeof o.id !== 'string' || !o.id) {
      return null
    }
    const validV =
      sort === 'score' || sort === 'comments'
        ? typeof o.v === 'number' && Number.isFinite(o.v)
        : typeof o.v === 'string' && Boolean(o.v)
    return validV ? { v: o.v as string | number, p: o.p, id: o.id } : null
  } catch {
    return null
  }
}

export async function listItems(db: D1Database, query: FeedQuery = {}): Promise<FeedListResult> {
  const isDeep = query.type === 'deep'
  const sort: SortMode = query.sort === 'score' || query.sort === 'comments' ? query.sort : 'latest'
  const deepLatest = isDeep && sort === 'latest'
  const sortCol =
    sort === 'score'
      ? 'score'
      : sort === 'comments'
        ? 'num_comments'
        : deepLatest
          ? 'full_comments_updated_at'
          : 'ingested_at'
  const tag = query.tag?.trim().toLowerCase()

  const where: string[] = []
  const bindings: unknown[] = []
  const fromSql = tag ? 'FROM item_tags t JOIN items i ON i.id = t.item_id' : 'FROM items i'
  if (tag) {
    where.push('t.tag_norm = ?')
    bindings.push(tag)
  }
  if (query.type === 'show_hn' || query.type === 'ask_hn') {
    where.push('i.hn_type = ?')
    bindings.push(query.type)
  }
  if (isDeep) where.push('i.full_comments_count > 0')
  if (query.cat && query.cat !== 'all' && isCategoryId(query.cat)) {
    where.push('i.category = ?')
    bindings.push(query.cat)
  }

  const cur = decodeCursor(query.cursor, sort, deepLatest)
  if (cur) {
    where.push(`(i.${sortCol}, i.published_at, i.id) < (?, ?, ?)`)
    bindings.push(cur.v, cur.p, cur.id)
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const limit = Math.min(Math.max(query.limit ?? 40, 1), 200)
  const res = await db
    .prepare(`SELECT i.* ${fromSql} ${whereSql} ORDER BY i.${sortCol} DESC, i.published_at DESC, i.id DESC LIMIT ?`)
    .bind(...bindings, limit + 1)
    .all<RawItemRow>()

  const rows = res.results ?? []
  const hasMore = rows.length > limit
  const items = (hasMore ? rows.slice(0, limit) : rows).map(hydrateItem)
  return { items, nextCursor: hasMore && items.length ? encodeCursor(sort, items[items.length - 1], deepLatest) : null }
}

export async function getFullCommentsByItemId(db: D1Database, itemId: string): Promise<CommentThread[]> {
  const rows =
    (
      await db
        .prepare('SELECT chunk_text FROM item_full_comment_chunks WHERE item_id = ? ORDER BY chunk_idx ASC')
        .bind(itemId)
        .all<{ chunk_text: string }>()
    ).results ?? []
  return rows.length ? parseJson<CommentThread[]>(rows.map((r) => r.chunk_text).join(''), []) : []
}

export async function getItemById(db: D1Database, id: string): Promise<FeedItem | null> {
  const [itemRes, chunkRes] = await db.batch([
    db.prepare('SELECT * FROM items WHERE id = ? LIMIT 1').bind(id),
    db.prepare('SELECT chunk_text FROM item_full_comment_chunks WHERE item_id = ? ORDER BY chunk_idx ASC').bind(id),
  ])
  const row = ((itemRes.results ?? [])[0] as RawItemRow | undefined) ?? null
  if (!row) return null
  const item = hydrateItem(row)
  const chunks = (chunkRes.results ?? []) as Array<{ chunk_text: string }>
  if (chunks.length) item.full_threads = parseJson<CommentThread[]>(chunks.map((c) => c.chunk_text).join(''), [])
  return item
}

export async function getInternalState(db: D1Database, ids: string[]) {
  const uniqueIds = Array.from(new Set(ids.map((s) => s.trim()).filter(Boolean)))
  const items: Record<string, Record<string, unknown>> = {}
  for (let i = 0; i < uniqueIds.length; i += 80) {
    const chunk = uniqueIds.slice(i, i + 80)
    const res = await db
      .prepare(
        `SELECT id, score, num_comments, last_summarized_comments, full_comments_count, ingested_at, last_comment_refreshed_at
         FROM items WHERE id IN (${chunk.map(() => '?').join(',')})`,
      )
      .bind(...chunk)
      .all<Record<string, unknown>>()
    for (const row of res.results ?? []) items[String(row.id)] = row
  }
  return { items }
}

export async function ingestBatch(db: D1Database, payload: IngestBatchPayload) {
  const stmts: D1PreparedStatement[] = []
  let upserted = 0
  let refreshed = 0
  let metricsUpdated = 0
  let fullCommentsSaved = 0

  for (const item of payload.upsert_full ?? []) {
    const tags = Array.from(
      new Map(
        (item.tags ?? [])
          .map((t) => t.trim())
          .filter(Boolean)
          .slice(0, 5)
          .map((t) => [t.toLowerCase(), t]),
      ).values(),
    )
    stmts.push(
      db
        .prepare(
          `INSERT INTO items (
             id, external_id, hn_type, url, discussion_url, domain, author, title_original,
             title_zh, tldr_zh, category, tags_json, article_points_json, comment_consensus_zh,
             featured_threads_json, extraction_status, extraction_reason, score, num_comments,
             last_summarized_comments, model_name, published_at, ingested_at, ingested_date, metrics_updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             hn_type=excluded.hn_type, url=excluded.url, discussion_url=excluded.discussion_url,
             domain=excluded.domain, author=excluded.author, title_original=excluded.title_original,
             title_zh=excluded.title_zh, tldr_zh=excluded.tldr_zh, category=excluded.category,
             tags_json=excluded.tags_json, article_points_json=excluded.article_points_json,
             comment_consensus_zh=excluded.comment_consensus_zh, featured_threads_json=excluded.featured_threads_json,
             extraction_status=excluded.extraction_status, extraction_reason=excluded.extraction_reason,
             score=excluded.score, num_comments=excluded.num_comments,
             last_summarized_comments=excluded.last_summarized_comments,
             model_name=excluded.model_name, metrics_updated_at=excluded.metrics_updated_at`,
        )
        .bind(
          item.id,
          item.external_id,
          item.hn_type,
          item.url,
          item.discussion_url,
          item.domain,
          item.author,
          item.title_original,
          item.title_zh,
          item.tldr_zh,
          isCategoryId(item.category) ? item.category : 'other',
          JSON.stringify(tags),
          JSON.stringify(item.article_points_zh ?? []),
          item.comment_consensus_zh,
          JSON.stringify(item.featured_threads ?? []),
          item.extraction_status,
          item.extraction_reason,
          item.score,
          item.num_comments,
          item.last_summarized_comments,
          item.model_name,
          item.published_at,
          item.ingested_at,
          item.ingested_date,
          item.metrics_updated_at,
        ),
      db.prepare('DELETE FROM item_tags WHERE item_id = ?').bind(item.id),
      ...tags.map((t) =>
        db.prepare('INSERT OR REPLACE INTO item_tags (item_id, tag, tag_norm) VALUES (?, ?, ?)').bind(item.id, t, t.toLowerCase()),
      ),
    )
    upserted++
  }

  for (const item of payload.refresh_comments ?? []) {
    stmts.push(
      db
        .prepare(
          `UPDATE items
           SET comment_consensus_zh=?, featured_threads_json=?, score=?, num_comments=?,
               last_summarized_comments=?, last_comment_refreshed_at=?, metrics_updated_at=?,
               model_name=COALESCE(?, model_name)
           WHERE id=?`,
        )
        .bind(
          item.comment_consensus_zh,
          JSON.stringify(item.featured_threads ?? []),
          item.score,
          item.num_comments,
          item.last_summarized_comments,
          item.last_comment_refreshed_at,
          item.metrics_updated_at,
          item.model_name ?? null,
          item.id,
        ),
    )
    refreshed++
  }

  for (const item of payload.update_metrics ?? []) {
    stmts.push(
      db
        .prepare('UPDATE items SET score=?, num_comments=?, metrics_updated_at=? WHERE id=?')
        .bind(item.score, item.num_comments, item.metrics_updated_at, item.id),
    )
    metricsUpdated++
  }

  for (const fc of payload.upsert_full_comments ?? []) {
    const raw = JSON.stringify(fc.full_threads ?? [])
    stmts.push(
      db
        .prepare('UPDATE items SET full_comments_count=?, full_comments_updated_at=? WHERE id=?')
        .bind(Math.max(0, Math.trunc(fc.full_comments_count)), fc.updated_at, fc.id),
      db.prepare('DELETE FROM item_full_comment_chunks WHERE item_id=?').bind(fc.id),
    )
    if (fc.full_comments_count > 0 && raw !== '[]') {
      for (let idx = 0, pos = 0; pos < raw.length; pos += FULL_COMMENTS_CHUNK_CHARS, idx++) {
        stmts.push(
          db
            .prepare('INSERT INTO item_full_comment_chunks (item_id, chunk_idx, chunk_text) VALUES (?, ?, ?)')
            .bind(fc.id, idx, raw.slice(pos, pos + FULL_COMMENTS_CHUNK_CHARS)),
        )
      }
    }
    fullCommentsSaved++
  }

  if (stmts.length) await db.batch(stmts)
  return { upserted, refreshed, metricsUpdated, fullCommentsSaved }
}

export async function recordSyncRun(db: D1Database, r: SyncRunInput): Promise<void> {
  await db
    .prepare(
      `INSERT INTO sync_runs (
         started_at, finished_at, duration_ms, status, discovered_count, new_summarized,
         comments_refreshed, metrics_updated, extraction_ok, extraction_restricted,
         llm_calls, prompt_tokens, completion_tokens, model_name, error_summary
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      r.started_at,
      r.finished_at,
      r.duration_ms,
      r.status,
      r.discovered_count,
      r.new_summarized,
      r.comments_refreshed,
      r.metrics_updated,
      r.extraction_ok,
      r.extraction_restricted,
      r.llm_calls,
      r.prompt_tokens,
      r.completion_tokens,
      r.model_name,
      r.error_summary,
    )
    .run()
}

export async function getStatsSummary(db: D1Database): Promise<StatsSummary> {
  const now = Date.now()
  const [iso24h, iso7d, iso30d] = [24, 168, 720].map((h) => new Date(now - h * 3600_000).toISOString())
  const [itemRes, runAggRes, recentRes] = await db.batch([
    db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN ingested_at>=? THEN 1 ELSE 0 END) AS i24,
                SUM(CASE WHEN ingested_at>=? THEN 1 ELSE 0 END) AS i7,
                SUM(CASE WHEN ingested_at>=? AND extraction_status!='restricted' THEN 1 ELSE 0 END) AS ok7,
                SUM(CASE WHEN ingested_at>=? AND extraction_status='restricted' THEN 1 ELSE 0 END) AS res7
         FROM items`,
      )
      .bind(iso24h, iso7d, iso7d, iso7d),
    db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN started_at>=? THEN llm_calls ELSE 0 END), 0) AS calls24,
                COALESCE(SUM(CASE WHEN started_at>=? THEN prompt_tokens ELSE 0 END), 0) AS pin24,
                COALESCE(SUM(CASE WHEN started_at>=? THEN completion_tokens ELSE 0 END), 0) AS pout24,
                COALESCE(SUM(CASE WHEN started_at>=? THEN prompt_tokens+completion_tokens ELSE 0 END), 0) AS t7,
                COALESCE(SUM(prompt_tokens+completion_tokens), 0) AS t30
         FROM sync_runs WHERE started_at>=?`,
      )
      .bind(iso24h, iso24h, iso24h, iso7d, iso30d),
    db.prepare(
      `SELECT id, started_at, finished_at, duration_ms, status, discovered_count, new_summarized,
              comments_refreshed, metrics_updated, extraction_ok, extraction_restricted,
              llm_calls, prompt_tokens, completion_tokens, model_name
       FROM sync_runs ORDER BY started_at DESC LIMIT 20`,
    ),
  ])

  const i = ((itemRes.results ?? [])[0] ?? {}) as Record<string, number | null>
  const r = ((runAggRes.results ?? [])[0] ?? {}) as Record<string, number | null>
  return {
    totalItems: Number(i.total ?? 0),
    items24h: Number(i.i24 ?? 0),
    items7d: Number(i.i7 ?? 0),
    extractionOk7d: Number(i.ok7 ?? 0),
    extractionRestricted7d: Number(i.res7 ?? 0),
    llmCalls24h: Number(r.calls24 ?? 0),
    promptTokens24h: Number(r.pin24 ?? 0),
    completionTokens24h: Number(r.pout24 ?? 0),
    tokens7d: Number(r.t7 ?? 0),
    tokens30d: Number(r.t30 ?? 0),
    recentRuns: (recentRes.results ?? []) as unknown as SyncRunRecord[],
  }
}

const SETTINGS_BOUNDS: Record<keyof CollectorSettings, [number, number, boolean]> = {
  story_min_points: [1, 5000, false],
  show_hn_min_points: [1, 5000, false],
  ask_hn_min_points: [1, 5000, false],
  lookback_hours: [1, 720, false],
  refresh_min_new_comments: [1, 2000, false],
  refresh_min_interval_hours: [0.1, 168, true],
  max_items_per_run: [1, 100, false],
  concurrency: [1, 16, false],
  max_context_chars: [0, 500000, false],
  full_batch_max_items: [1, 50, false],
  full_batch_max_chars: [500, 30000, false],
}

export function sanitizeCollectorSettings(raw: Partial<Record<keyof CollectorSettings, unknown>>): CollectorSettings {
  const out = { ...DEFAULT_COLLECTOR_SETTINGS }
  for (const [k, [min, max, isFloat]] of Object.entries(SETTINGS_BOUNDS) as Array<
    [keyof CollectorSettings, [number, number, boolean]]
  >) {
    const v = raw[k]
    if (v === undefined || v === null || v === '') continue
    const n = Number(v)
    if (Number.isFinite(n)) out[k] = Math.min(max, Math.max(min, isFloat ? Math.round(n * 100) / 100 : Math.round(n)))
  }
  return out
}

export async function getCollectorSettings(db: D1Database): Promise<CollectorSettings> {
  const rows =
    (await db.prepare('SELECT key, value FROM collector_settings').all<{ key: string; value: string }>()).results ?? []
  return sanitizeCollectorSettings(Object.fromEntries(rows.map((r) => [r.key, r.value])))
}

export async function saveCollectorSettings(
  db: D1Database,
  input: Partial<Record<keyof CollectorSettings, unknown>>,
): Promise<CollectorSettings> {
  const clean = sanitizeCollectorSettings(input)
  const now = new Date().toISOString()
  await db.batch(
    Object.entries(clean).map(([k, v]) =>
      db
        .prepare(
          'INSERT INTO collector_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at',
        )
        .bind(k, String(v), now),
    ),
  )
  return clean
}

async function expireStaleManualJobs(db: D1Database): Promise<void> {
  const now = Date.now()
  await db
    .prepare(
      `UPDATE manual_jobs
       SET status='error', finished_at=?, message=COALESCE(message, '任务超时未响应')
       WHERE status IN ('queued', 'running') AND created_at < ?`,
    )
    .bind(new Date(now).toISOString(), new Date(now - STALE_JOB_MINUTES * 60_000).toISOString())
    .run()
}

export async function findActiveManualJob(
  db: D1Database,
  jobType: ManualJobType,
  itemId: string | null,
): Promise<ManualJobRecord | null> {
  await expireStaleManualJobs(db)
  if (jobType === 'full_comments' && !itemId) return null
  const sql =
    jobType === 'sync_now'
      ? "SELECT * FROM manual_jobs WHERE job_type='sync_now' AND status IN ('queued','running') ORDER BY id DESC LIMIT 1"
      : "SELECT * FROM manual_jobs WHERE job_type='full_comments' AND item_id=? AND status IN ('queued','running') ORDER BY id DESC LIMIT 1"
  const stmt = jobType === 'sync_now' ? db.prepare(sql) : db.prepare(sql).bind(itemId)
  return (await stmt.first<ManualJobRecord>()) ?? null
}

export async function createManualJob(
  db: D1Database,
  params: { jobType: ManualJobType; externalId: string | null; itemId: string | null },
): Promise<ManualJobRecord> {
  const res = await db
    .prepare(
      `INSERT INTO manual_jobs (job_type, external_id, item_id, status, created_at)
       VALUES (?, ?, ?, 'queued', ?) RETURNING *`,
    )
    .bind(params.jobType, params.externalId, params.itemId, new Date().toISOString())
    .first<ManualJobRecord>()
  if (!res) throw new Error('Failed to insert manual_jobs row')
  return res
}

export async function updateManualJob(db: D1Database, input: InternalJobUpdateInput): Promise<ManualJobRecord | null> {
  const now = new Date().toISOString()
  await db
    .prepare(
      `UPDATE manual_jobs
       SET status=?, external_id=COALESCE(?, external_id), item_id=COALESCE(?, item_id),
           message=COALESCE(?, message),
           started_at=CASE WHEN ? AND started_at IS NULL THEN ? ELSE started_at END,
           finished_at=CASE WHEN ? THEN ? ELSE finished_at END
       WHERE id=?`,
    )
    .bind(
      input.status,
      input.external_id ?? null,
      input.item_id ?? null,
      input.message ?? null,
      input.status === 'running' ? 1 : 0,
      now,
      input.status === 'done' || input.status === 'error' ? 1 : 0,
      now,
      input.id,
    )
    .run()
  return (await db.prepare('SELECT * FROM manual_jobs WHERE id = ? LIMIT 1').bind(input.id).first<ManualJobRecord>()) ?? null
}

export async function getActiveTrackedDeepItems(db: D1Database, maxAgeDays = 14) {
  const cutoff = new Date(Date.now() - maxAgeDays * 86_400_000).toISOString()
  const rows =
    (
      await db
        .prepare(
          `SELECT id, external_id, score, num_comments, full_comments_count
           FROM items
           WHERE full_comments_count > 0 AND published_at >= ?
           ORDER BY full_comments_updated_at DESC, ingested_at DESC
           LIMIT 200`,
        )
        .bind(cutoff)
        .all<{ id: string; external_id: string; score: number; num_comments: number; full_comments_count: number }>()
    ).results ?? []
  return rows
}

export async function getAdminOverviewData(db: D1Database) {
  await expireStaleManualJobs(db)
  const settings = await getCollectorSettings(db)
  const [jobsRes, trackedRes] = await db.batch([
    db.prepare('SELECT * FROM manual_jobs ORDER BY id DESC LIMIT 25'),
    db.prepare(TRACKED_DEEP_SQL),
  ])
  return {
    settings,
    jobs: (jobsRes.results ?? []) as unknown as ManualJobRecord[],
    trackedItems: (trackedRes.results ?? []) as unknown as AdminItemSummary[],
  }
}
