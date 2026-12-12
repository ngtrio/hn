import { isCategoryId } from './categories'
import type {
  CommentThread, ExtractionStatus, FeedItem, FeedListResult,
  FeedQuery, HnType, IngestBatchPayload, SortMode, StatsSummary, SyncRunInput, SyncRunRecord,
} from './types'

type RawItemRow = Omit<
  FeedItem,
  'hn_type' | 'category' | 'tags' | 'article_points_zh' | 'featured_threads' | 'extraction_status'
> & {
  hn_type: string; category: string; tags_json: string; article_points_json: string
  featured_threads_json: string; extraction_status: string
}

const parseJson = <T,>(raw: string | null | undefined, fallback: T): T => {
  try { return raw ? (JSON.parse(raw) as T) : fallback } catch { return fallback }
}

function hydrateItem(row: RawItemRow): FeedItem {
  const { tags_json, article_points_json, featured_threads_json, ...rest } = row
  return {
    ...rest,
    hn_type: (row.hn_type as HnType) || 'story',
    original_language: row.original_language || 'en',
    category: isCategoryId(row.category) ? row.category : 'other',
    tags: parseJson<string[]>(tags_json, []),
    article_points_zh: parseJson<string[]>(article_points_json, []),
    featured_threads: parseJson<CommentThread[]>(featured_threads_json, []),
    extraction_status: (row.extraction_status as ExtractionStatus) || 'html',
  }
}

interface DecodedCursor {
  v: string | number
  p: string
  id: string
}

function encodeCursor(sort: SortMode, item: FeedItem): string {
  const v = sort === 'score' ? item.score : sort === 'comments' ? item.num_comments : item.ingested_at
  return JSON.stringify({ s: sort, v, p: item.published_at, id: item.id })
}

function decodeCursor(raw: string | undefined, sort: SortMode): DecodedCursor | null {
  if (!raw) return null
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>
    if (obj.s !== sort || typeof obj.p !== 'string' || !obj.p || typeof obj.id !== 'string' || !obj.id) return null
    if (sort === 'score' || sort === 'comments') {
      if (typeof obj.v !== 'number' || !Number.isFinite(obj.v)) return null
      return { v: obj.v, p: obj.p, id: obj.id }
    }
    if (typeof obj.v !== 'string' || !obj.v) return null
    return { v: obj.v, p: obj.p, id: obj.id }
  } catch {
    return null
  }
}

export async function listItems(db: D1Database, query: FeedQuery = {}): Promise<FeedListResult> {
  const sort: SortMode = query.sort === 'score' || query.sort === 'comments' ? query.sort : 'latest'
  const sortCol = sort === 'score' ? 'score' : sort === 'comments' ? 'num_comments' : 'ingested_at'
  const tag = query.tag?.trim().toLowerCase()

  const where: string[] = []
  const bindings: unknown[] = []
  let fromSql = 'FROM items i'
  if (tag) {
    fromSql = 'FROM item_tags t JOIN items i ON i.id = t.item_id'
    where.push('t.tag_norm = ?')
    bindings.push(tag)
  }
  if (query.type === 'show_hn' || query.type === 'ask_hn') { where.push('i.hn_type = ?'); bindings.push(query.type) }
  if (query.cat && query.cat !== 'all' && isCategoryId(query.cat)) { where.push('i.category = ?'); bindings.push(query.cat) }
  if (query.date && /^\d{4}-\d{2}-\d{2}$/.test(query.date)) { where.push('i.ingested_date = ?'); bindings.push(query.date) }

  const cur = decodeCursor(query.cursor, sort)
  if (cur) {
    where.push(`(i.${sortCol}, i.published_at, i.id) < (?, ?, ?)`)
    bindings.push(cur.v, cur.p, cur.id)
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const orderSql = `ORDER BY i.${sortCol} DESC, i.published_at DESC, i.id DESC`
  const limit = Math.min(Math.max(query.limit ?? 40, 1), 200)

  const res = await db
    .prepare(`SELECT i.* ${fromSql} ${whereSql} ${orderSql} LIMIT ?`)
    .bind(...bindings, limit + 1)
    .all<RawItemRow>()

  const rows = res.results ?? []
  const hasMore = rows.length > limit
  const items = (hasMore ? rows.slice(0, limit) : rows).map(hydrateItem)
  const nextCursor = hasMore && items.length ? encodeCursor(sort, items[items.length - 1]) : null

  return { items, nextCursor }
}

export async function getItemById(db: D1Database, id: string): Promise<FeedItem | null> {
  const row = await db.prepare('SELECT * FROM items WHERE id = ? LIMIT 1').bind(id).first<RawItemRow>()
  return row ? hydrateItem(row) : null
}

export async function getInternalState(db: D1Database, ids: string[]) {
  const uniqueIds = Array.from(new Set(ids.map((s) => s.trim()).filter(Boolean)))
  const items: Record<string, Record<string, unknown>> = {}
  for (let i = 0; i < uniqueIds.length; i += 80) {
    const chunk = uniqueIds.slice(i, i + 80)
    const res = await db
      .prepare(`SELECT id, score, num_comments, last_summarized_comments, comment_refresh_count, ingested_at, last_comment_refreshed_at, extraction_status FROM items WHERE id IN (${chunk.map(() => '?').join(',')})`)
      .bind(...chunk)
      .all<Record<string, unknown>>()
    for (const row of res.results ?? []) items[String(row.id)] = row
  }
  return { items }
}

export async function ingestBatch(db: D1Database, payload: IngestBatchPayload) {
  const stmts: D1PreparedStatement[] = []
  let upserted = 0, refreshed = 0, metricsUpdated = 0

  for (const item of payload.upsert_full ?? []) {
    const tags = Array.from(new Map((item.tags ?? []).map((t) => t.trim()).filter(Boolean).slice(0, 5).map((t) => [t.toLowerCase(), t])).values())
    const points = item.article_points_zh ?? []
    const threads = item.featured_threads ?? []

    stmts.push(
      db.prepare(
        `INSERT INTO items (id,source,external_id,hn_type,url,discussion_url,domain,author,title_original,original_language,title_zh,tldr_zh,category,tags_json,article_points_json,comment_consensus_zh,featured_threads_json,extraction_status,extraction_reason,score,num_comments,last_summarized_comments,comment_refresh_count,model_name,prompt_version,published_at,ingested_at,ingested_date,metrics_updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET hn_type=excluded.hn_type,url=excluded.url,discussion_url=excluded.discussion_url,domain=excluded.domain,author=excluded.author,title_original=excluded.title_original,title_zh=excluded.title_zh,tldr_zh=excluded.tldr_zh,category=excluded.category,tags_json=excluded.tags_json,article_points_json=excluded.article_points_json,comment_consensus_zh=excluded.comment_consensus_zh,featured_threads_json=excluded.featured_threads_json,extraction_status=excluded.extraction_status,extraction_reason=excluded.extraction_reason,score=excluded.score,num_comments=excluded.num_comments,last_summarized_comments=excluded.last_summarized_comments,model_name=excluded.model_name,prompt_version=excluded.prompt_version,metrics_updated_at=excluded.metrics_updated_at`,
      ).bind(
        item.id, item.source ?? 'hn', item.external_id, item.hn_type, item.url, item.discussion_url, item.domain, item.author,
        item.title_original, item.original_language ?? 'en', item.title_zh, item.tldr_zh,
        isCategoryId(item.category) ? item.category : 'other', JSON.stringify(tags), JSON.stringify(points),
        item.comment_consensus_zh, JSON.stringify(threads),
        item.extraction_status, item.extraction_reason, item.score, item.num_comments, item.last_summarized_comments,
        item.model_name, item.prompt_version, item.published_at, item.ingested_at, item.ingested_date, item.metrics_updated_at,
      ),
      db.prepare('DELETE FROM item_tags WHERE item_id = ?').bind(item.id),
      ...tags.map((t) => db.prepare('INSERT OR REPLACE INTO item_tags (item_id, tag, tag_norm) VALUES (?, ?, ?)').bind(item.id, t, t.toLowerCase())),
    )
    upserted++
  }

  for (const item of payload.refresh_comments ?? []) {
    const threads = item.featured_threads ?? []
    stmts.push(
      db.prepare(
        `UPDATE items SET comment_consensus_zh=?,featured_threads_json=?,score=?,num_comments=?,last_summarized_comments=?,comment_refresh_count=?,last_comment_refreshed_at=?,metrics_updated_at=?,model_name=COALESCE(?,model_name),prompt_version=COALESCE(?,prompt_version) WHERE id=?`,
      ).bind(
        item.comment_consensus_zh, JSON.stringify(threads),
        item.score, item.num_comments, item.last_summarized_comments, item.comment_refresh_count,
        item.last_comment_refreshed_at, item.metrics_updated_at, item.model_name ?? null, item.prompt_version ?? null, item.id,
      ),
    )
    refreshed++
  }

  for (const item of payload.update_metrics ?? []) {
    stmts.push(db.prepare('UPDATE items SET score=?, num_comments=?, metrics_updated_at=? WHERE id=?').bind(item.score, item.num_comments, item.metrics_updated_at, item.id))
    metricsUpdated++
  }

  if (stmts.length) await db.batch(stmts)
  return { upserted, refreshed, metricsUpdated }
}

export async function recordSyncRun(db: D1Database, r: SyncRunInput): Promise<void> {
  await db
    .prepare(
      `INSERT INTO sync_runs (started_at,finished_at,duration_ms,status,discovered_count,new_summarized,comments_refreshed,metrics_updated,extraction_ok,extraction_restricted,llm_calls,prompt_tokens,completion_tokens,model_name,error_summary)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .bind(
      r.started_at, r.finished_at, r.duration_ms, r.status, r.discovered_count, r.new_summarized, r.comments_refreshed,
      r.metrics_updated, r.extraction_ok, r.extraction_restricted, r.llm_calls, r.prompt_tokens, r.completion_tokens,
      r.model_name, r.error_summary,
    )
    .run()
}

export async function getStatsSummary(db: D1Database): Promise<StatsSummary> {
  const now = Date.now()
  const [iso24h, iso7d, iso30d] = [24, 168, 720].map((h) => new Date(now - h * 3600_000).toISOString())
  const [itemRes, runAggRes, recentRes] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN ingested_at>=? THEN 1 ELSE 0 END) AS i24, SUM(CASE WHEN ingested_at>=? THEN 1 ELSE 0 END) AS i7, SUM(CASE WHEN ingested_at>=? AND extraction_status!='restricted' THEN 1 ELSE 0 END) AS ok7, SUM(CASE WHEN ingested_at>=? AND extraction_status='restricted' THEN 1 ELSE 0 END) AS res7 FROM items`).bind(iso24h, iso7d, iso7d, iso7d),
    db.prepare(`SELECT COALESCE(SUM(CASE WHEN started_at>=? THEN llm_calls ELSE 0 END),0) AS calls24, COALESCE(SUM(CASE WHEN started_at>=? THEN prompt_tokens ELSE 0 END),0) AS pin24, COALESCE(SUM(CASE WHEN started_at>=? THEN completion_tokens ELSE 0 END),0) AS pout24, COALESCE(SUM(CASE WHEN started_at>=? THEN prompt_tokens+completion_tokens ELSE 0 END),0) AS t7, COALESCE(SUM(prompt_tokens+completion_tokens),0) AS t30 FROM sync_runs WHERE started_at>=?`).bind(iso24h, iso24h, iso24h, iso7d, iso30d),
    db.prepare('SELECT id,started_at,finished_at,duration_ms,status,discovered_count,new_summarized,comments_refreshed,metrics_updated,extraction_ok,extraction_restricted,llm_calls,prompt_tokens,completion_tokens,model_name FROM sync_runs ORDER BY started_at DESC LIMIT 20'),
  ])

  const i = ((itemRes.results ?? [])[0] ?? {}) as Record<string, number | null>
  const r = ((runAggRes.results ?? [])[0] ?? {}) as Record<string, number | null>
  const recentRuns = (recentRes.results ?? []) as unknown as SyncRunRecord[]
  const pin24 = Number(r.pin24 ?? 0), pout24 = Number(r.pout24 ?? 0)
  return {
    totalItems: Number(i.total ?? 0), items24h: Number(i.i24 ?? 0), items7d: Number(i.i7 ?? 0),
    extractionOk7d: Number(i.ok7 ?? 0), extractionRestricted7d: Number(i.res7 ?? 0),
    llmCalls24h: Number(r.calls24 ?? 0), promptTokens24h: pin24, completionTokens24h: pout24,
    tokens7d: Number(r.t7 ?? 0), tokens30d: Number(r.t30 ?? 0),
    recentRuns,
  }
}
