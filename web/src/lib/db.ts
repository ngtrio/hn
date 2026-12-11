import { isCategoryId, type CategoryId } from './categories'
import type {
  CommentPerspective, CommentThread, ExtractionStatus, FeedItem, FeedListResult,
  FeedQuery, HnType, IngestBatchPayload, StatsSummary, SyncRunInput, SyncRunRecord,
} from './types'

type RawItemRow = Omit<
  FeedItem,
  'hn_type' | 'category' | 'tags' | 'article_points_zh' | 'comment_perspectives' | 'featured_threads' | 'extraction_status'
> & {
  hn_type: string; category: string; tags_json: string; article_points_json: string
  comment_perspectives_json: string; featured_threads_json: string; extraction_status: string
}

const parseJson = <T,>(raw: string | null | undefined, fallback: T): T => {
  try { return raw ? (JSON.parse(raw) as T) : fallback } catch { return fallback }
}

function hydrateItem(row: RawItemRow): FeedItem {
  const { tags_json, article_points_json, comment_perspectives_json, featured_threads_json, ...rest } = row
  return {
    ...rest,
    hn_type: (row.hn_type as HnType) || 'story',
    original_language: row.original_language || 'en',
    category: isCategoryId(row.category) ? row.category : 'other',
    tags: parseJson<string[]>(tags_json, []),
    article_points_zh: parseJson<string[]>(article_points_json, []),
    comment_perspectives: parseJson<CommentPerspective[]>(comment_perspectives_json, []),
    featured_threads: parseJson<CommentThread[]>(featured_threads_json, []),
    extraction_status: (row.extraction_status as ExtractionStatus) || 'html',
  }
}

function flattenCommentText(consensus: string | null, perspectives: CommentPerspective[], threads: CommentThread[]): string {
  const parts: string[] = [consensus ?? '', ...perspectives.map((p) => p.summary_zh)]
  const walk = (list: CommentThread[]) => {
    for (const n of list) {
      if (n.zh) parts.push(n.zh)
      if (n.en) parts.push(n.en)
      if (n.replies?.length) walk(n.replies)
    }
  }
  walk(threads)
  return parts.filter(Boolean).join('\n')
}

function buildSearchClause(q: string | undefined, where: string[], bindings: unknown[]) {
  const s = q?.trim()
  if (!s) return
  if (s.length >= 3) {
    where.push('i.id IN (SELECT item_id FROM items_fts WHERE items_fts MATCH ?)')
    bindings.push(`"${s.replace(/"/g, '""')}"`)
  } else {
    const like = `%${s}%`
    where.push(`(i.title_zh LIKE ? OR i.title_original LIKE ? OR i.tldr_zh LIKE ? OR IFNULL(i.domain, '') LIKE ? OR EXISTS (SELECT 1 FROM item_tags t WHERE t.item_id = i.id AND t.tag_norm = ?))`)
    bindings.push(like, like, like, like, s.toLowerCase())
  }
}

function ftsStmts(
  db: D1Database,
  row: { id: string; title_original: string; title_zh: string; tldr_zh: string; points: string[]; commentText: string; tags: string[]; domain: string | null },
) {
  return [
    db.prepare('DELETE FROM items_fts WHERE item_id = ?').bind(row.id),
    db
      .prepare('INSERT INTO items_fts (item_id, title_original, title_zh, tldr_zh, article_points_text, comment_text, tags_text, domain) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(row.id, row.title_original, row.title_zh, row.tldr_zh, row.points.join('\n'), row.commentText, row.tags.join(' '), row.domain ?? ''),
  ]
}

export async function listItems(db: D1Database, query: FeedQuery = {}): Promise<FeedListResult> {
  const where: string[] = []
  const bindings: unknown[] = []
  if (query.type === 'show_hn' || query.type === 'ask_hn') { where.push('i.hn_type = ?'); bindings.push(query.type) }
  if (query.cat && query.cat !== 'all' && isCategoryId(query.cat)) { where.push('i.category = ?'); bindings.push(query.cat) }
  if (query.tag?.trim()) { where.push('EXISTS (SELECT 1 FROM item_tags t WHERE t.item_id = i.id AND t.tag_norm = ?)'); bindings.push(query.tag.trim().toLowerCase()) }
  if (query.date && /^\d{4}-\d{2}-\d{2}$/.test(query.date)) { where.push('i.ingested_date = ?'); bindings.push(query.date) }
  buildSearchClause(query.q, where, bindings)

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const orderSql = query.sort === 'score' ? 'ORDER BY i.score DESC, i.ingested_at DESC'
    : query.sort === 'comments' ? 'ORDER BY i.num_comments DESC, i.ingested_at DESC'
      : 'ORDER BY i.ingested_at DESC'
  const limit = Math.min(Math.max(query.limit ?? 80, 1), 200)

  const [itemsRes, catRes, typeRes] = await db.batch([
    db.prepare(`SELECT i.* FROM items i ${whereSql} ${orderSql} LIMIT ?`).bind(...bindings, limit),
    db.prepare('SELECT category, COUNT(*) AS cnt FROM items GROUP BY category ORDER BY cnt DESC'),
    db.prepare(`SELECT COUNT(*) AS all_cnt, SUM(CASE WHEN hn_type='show_hn' THEN 1 ELSE 0 END) AS show_cnt, SUM(CASE WHEN hn_type='ask_hn' THEN 1 ELSE 0 END) AS ask_cnt, MAX(ingested_at) AS last_updated FROM items`),
  ])

  const meta = ((typeRes.results ?? [])[0] ?? {}) as Record<string, number | string | null>
  return {
    items: ((itemsRes.results ?? []) as unknown as RawItemRow[]).map(hydrateItem),
    categoryCounts: ((catRes.results ?? []) as Array<{ category: string; cnt: number }>)
      .filter((r) => isCategoryId(r.category))
      .map((r) => ({ category: r.category as CategoryId, count: Number(r.cnt) })),
    typeCounts: { all: Number(meta.all_cnt ?? 0), show_hn: Number(meta.show_cnt ?? 0), ask_hn: Number(meta.ask_cnt ?? 0) },
    lastUpdatedAt: (meta.last_updated as string | null) ?? null,
  }
}

export async function searchItems(db: D1Database, q: string, limit = 12): Promise<FeedItem[]> {
  const where: string[] = []
  const bindings: unknown[] = []
  buildSearchClause(q, where, bindings)
  const sql = `SELECT i.* FROM items i ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY i.ingested_at DESC LIMIT ?`
  const res = await db.prepare(sql).bind(...bindings, Math.min(Math.max(limit, 1), 30)).all<RawItemRow>()
  return (res.results ?? []).map(hydrateItem)
}

export async function getItemById(db: D1Database, id: string): Promise<FeedItem | null> {
  const row = await db.prepare('SELECT * FROM items WHERE id = ? LIMIT 1').bind(id).first<RawItemRow>()
  return row ? hydrateItem(row) : null
}

export async function getInternalState(db: D1Database, ids: string[], budgetWindowHours = 24) {
  const uniqueIds = Array.from(new Set(ids.map((s) => s.trim()).filter(Boolean)))
  const items: Record<string, Record<string, unknown>> = {}
  for (let i = 0; i < uniqueIds.length; i += 80) {
    const chunk = uniqueIds.slice(i, i + 80)
    const res = await db
      .prepare(`SELECT id, score, num_comments, last_summarized_comments, comment_refresh_count, ingested_at, extraction_status FROM items WHERE id IN (${chunk.map(() => '?').join(',')})`)
      .bind(...chunk)
      .all<Record<string, unknown>>()
    for (const row of res.results ?? []) items[String(row.id)] = row
  }
  const cutoff = new Date(Date.now() - budgetWindowHours * 3600_000).toISOString()
  const budget = await db
    .prepare('SELECT COALESCE(SUM(llm_calls), 0) AS llm_calls, COALESCE(SUM(estimated_cost_usd), 0.0) AS estimated_cost_usd FROM sync_runs WHERE started_at >= ?')
    .bind(cutoff)
    .first<{ llm_calls: number; estimated_cost_usd: number }>()
  return {
    items,
    budget_24h: { llm_calls: Number(budget?.llm_calls ?? 0), estimated_cost_usd: Number(budget?.estimated_cost_usd ?? 0) },
  }
}

export async function ingestBatch(db: D1Database, payload: IngestBatchPayload) {
  const stmts: D1PreparedStatement[] = []
  let upserted = 0, refreshed = 0, metricsUpdated = 0

  for (const item of payload.upsert_full ?? []) {
    const tags = Array.from(new Map((item.tags ?? []).map((t) => t.trim()).filter(Boolean).slice(0, 5).map((t) => [t.toLowerCase(), t])).values())
    const points = item.article_points_zh ?? []
    const perspectives = item.comment_perspectives ?? []
    const threads = item.featured_threads ?? []

    stmts.push(
      db.prepare(
        `INSERT INTO items (id,source,external_id,hn_type,url,discussion_url,domain,author,title_original,original_language,title_zh,tldr_zh,category,tags_json,article_points_json,comment_consensus_zh,comment_perspectives_json,featured_threads_json,extraction_status,extraction_reason,score,num_comments,last_summarized_comments,comment_refresh_count,model_name,prompt_version,published_at,ingested_at,ingested_date,metrics_updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET hn_type=excluded.hn_type,url=excluded.url,discussion_url=excluded.discussion_url,domain=excluded.domain,author=excluded.author,title_original=excluded.title_original,title_zh=excluded.title_zh,tldr_zh=excluded.tldr_zh,category=excluded.category,tags_json=excluded.tags_json,article_points_json=excluded.article_points_json,comment_consensus_zh=excluded.comment_consensus_zh,comment_perspectives_json=excluded.comment_perspectives_json,featured_threads_json=excluded.featured_threads_json,extraction_status=excluded.extraction_status,extraction_reason=excluded.extraction_reason,score=excluded.score,num_comments=excluded.num_comments,last_summarized_comments=excluded.last_summarized_comments,model_name=excluded.model_name,prompt_version=excluded.prompt_version,metrics_updated_at=excluded.metrics_updated_at`,
      ).bind(
        item.id, item.source ?? 'hn', item.external_id, item.hn_type, item.url, item.discussion_url, item.domain, item.author,
        item.title_original, item.original_language ?? 'en', item.title_zh, item.tldr_zh,
        isCategoryId(item.category) ? item.category : 'other', JSON.stringify(tags), JSON.stringify(points),
        item.comment_consensus_zh, JSON.stringify(perspectives), JSON.stringify(threads),
        item.extraction_status, item.extraction_reason, item.score, item.num_comments, item.last_summarized_comments,
        item.model_name, item.prompt_version, item.published_at, item.ingested_at, item.ingested_date, item.metrics_updated_at,
      ),
      db.prepare('DELETE FROM item_tags WHERE item_id = ?').bind(item.id),
      ...tags.map((t) => db.prepare('INSERT OR REPLACE INTO item_tags (item_id, tag, tag_norm) VALUES (?, ?, ?)').bind(item.id, t, t.toLowerCase())),
      ...ftsStmts(db, {
        id: item.id, title_original: item.title_original, title_zh: item.title_zh, tldr_zh: item.tldr_zh,
        points, commentText: flattenCommentText(item.comment_consensus_zh, perspectives, threads), tags, domain: item.domain,
      }),
    )
    upserted++
  }

  for (const item of payload.refresh_comments ?? []) {
    const existing = await db
      .prepare('SELECT title_original, title_zh, tldr_zh, article_points_json, tags_json, domain FROM items WHERE id = ? LIMIT 1')
      .bind(item.id)
      .first<Pick<RawItemRow, 'title_original' | 'title_zh' | 'tldr_zh' | 'article_points_json' | 'tags_json' | 'domain'>>()
    if (!existing) continue
    const perspectives = item.comment_perspectives ?? []
    const threads = item.featured_threads ?? []
    stmts.push(
      db.prepare(
        `UPDATE items SET comment_consensus_zh=?,comment_perspectives_json=?,featured_threads_json=?,score=?,num_comments=?,last_summarized_comments=?,comment_refresh_count=?,last_comment_refreshed_at=?,metrics_updated_at=?,model_name=COALESCE(?,model_name),prompt_version=COALESCE(?,prompt_version) WHERE id=?`,
      ).bind(
        item.comment_consensus_zh, JSON.stringify(perspectives), JSON.stringify(threads),
        item.score, item.num_comments, item.last_summarized_comments, item.comment_refresh_count,
        item.last_comment_refreshed_at, item.metrics_updated_at, item.model_name ?? null, item.prompt_version ?? null, item.id,
      ),
      ...ftsStmts(db, {
        id: item.id, title_original: existing.title_original, title_zh: existing.title_zh, tldr_zh: existing.tldr_zh,
        points: parseJson<string[]>(existing.article_points_json, []),
        commentText: flattenCommentText(item.comment_consensus_zh, perspectives, threads),
        tags: parseJson<string[]>(existing.tags_json, []), domain: existing.domain,
      }),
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
      `INSERT INTO sync_runs (started_at,finished_at,duration_ms,status,discovered_count,new_summarized,comments_refreshed,metrics_updated,extraction_ok,extraction_restricted,llm_calls,prompt_tokens,completion_tokens,estimated_cost_usd,model_name,error_summary)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .bind(
      r.started_at, r.finished_at, r.duration_ms, r.status, r.discovered_count, r.new_summarized, r.comments_refreshed,
      r.metrics_updated, r.extraction_ok, r.extraction_restricted, r.llm_calls, r.prompt_tokens, r.completion_tokens,
      r.estimated_cost_usd, r.model_name, r.error_summary,
    )
    .run()
}

export async function getStatsSummary(db: D1Database): Promise<StatsSummary> {
  const now = Date.now()
  const [iso24h, iso7d, iso30d] = [24, 168, 720].map((h) => new Date(now - h * 3600_000).toISOString())
  const [itemRes, runAggRes, recentRes] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN ingested_at>=? THEN 1 ELSE 0 END) AS i24, SUM(CASE WHEN ingested_at>=? THEN 1 ELSE 0 END) AS i7, SUM(CASE WHEN ingested_at>=? AND extraction_status!='restricted' THEN 1 ELSE 0 END) AS ok7, SUM(CASE WHEN ingested_at>=? AND extraction_status='restricted' THEN 1 ELSE 0 END) AS res7 FROM items`).bind(iso24h, iso7d, iso7d, iso7d),
    db.prepare(`SELECT COALESCE(SUM(CASE WHEN started_at>=? THEN llm_calls ELSE 0 END),0) AS calls24, COALESCE(SUM(CASE WHEN started_at>=? THEN prompt_tokens ELSE 0 END),0) AS pin24, COALESCE(SUM(CASE WHEN started_at>=? THEN completion_tokens ELSE 0 END),0) AS pout24, COALESCE(SUM(CASE WHEN started_at>=? THEN estimated_cost_usd ELSE 0 END),0.0) AS c24, COALESCE(SUM(CASE WHEN started_at>=? THEN estimated_cost_usd ELSE 0 END),0.0) AS c7, COALESCE(SUM(estimated_cost_usd),0.0) AS c30 FROM sync_runs WHERE started_at>=?`).bind(iso24h, iso24h, iso24h, iso24h, iso7d, iso30d),
    db.prepare('SELECT * FROM sync_runs ORDER BY started_at DESC LIMIT 20'),
  ])

  const i = ((itemRes.results ?? [])[0] ?? {}) as Record<string, number | null>
  const r = ((runAggRes.results ?? [])[0] ?? {}) as Record<string, number | null>
  const recentRuns = (recentRes.results ?? []) as unknown as SyncRunRecord[]
  return {
    totalItems: Number(i.total ?? 0), items24h: Number(i.i24 ?? 0), items7d: Number(i.i7 ?? 0),
    extractionOk7d: Number(i.ok7 ?? 0), extractionRestricted7d: Number(i.res7 ?? 0),
    llmCalls24h: Number(r.calls24 ?? 0), promptTokens24h: Number(r.pin24 ?? 0), completionTokens24h: Number(r.pout24 ?? 0),
    cost24hUsd: Number(r.c24 ?? 0), cost7dUsd: Number(r.c7 ?? 0), cost30dUsd: Number(r.c30 ?? 0),
    lastRun: recentRuns[0] ?? null, recentRuns,
  }
}
