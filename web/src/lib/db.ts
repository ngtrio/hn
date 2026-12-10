import { isCategoryId, type CategoryId } from './categories'
import type {
  CommentPerspective,
  CommentThread,
  ExtractionStatus,
  FeedItem,
  FeedListResult,
  FeedQuery,
  HnType,
  IngestBatchPayload,
  StatsSummary,
  SyncRunInput,
  SyncRunRecord,
} from './types'

interface RawItemRow {
  id: string
  source: string
  external_id: string
  hn_type: string
  url: string | null
  discussion_url: string
  domain: string | null
  author: string | null
  title_original: string
  original_language: string
  title_zh: string
  tldr_zh: string
  category: string
  tags_json: string
  article_points_json: string
  comment_consensus_zh: string | null
  comment_perspectives_json: string
  featured_threads_json: string
  extraction_status: string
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

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function hydrateItem(row: RawItemRow): FeedItem {
  return {
    id: row.id,
    source: row.source,
    external_id: row.external_id,
    hn_type: (row.hn_type as HnType) || 'story',
    url: row.url,
    discussion_url: row.discussion_url,
    domain: row.domain,
    author: row.author,
    title_original: row.title_original,
    original_language: row.original_language || 'en',
    title_zh: row.title_zh,
    tldr_zh: row.tldr_zh,
    category: isCategoryId(row.category) ? row.category : 'other',
    tags: safeParseJson<string[]>(row.tags_json, []),
    article_points_zh: safeParseJson<string[]>(row.article_points_json, []),
    comment_consensus_zh: row.comment_consensus_zh,
    comment_perspectives: safeParseJson<CommentPerspective[]>(row.comment_perspectives_json, []),
    featured_threads: safeParseJson<CommentThread[]>(row.featured_threads_json, []),
    extraction_status: (row.extraction_status as ExtractionStatus) || 'html',
    extraction_reason: row.extraction_reason,
    score: row.score ?? 0,
    num_comments: row.num_comments ?? 0,
    last_summarized_comments: row.last_summarized_comments ?? 0,
    comment_refresh_count: row.comment_refresh_count ?? 0,
    last_comment_refreshed_at: row.last_comment_refreshed_at,
    model_name: row.model_name,
    prompt_version: row.prompt_version,
    published_at: row.published_at,
    ingested_at: row.ingested_at,
    ingested_date: row.ingested_date,
    metrics_updated_at: row.metrics_updated_at,
  }
}

function flattenThreadsText(threads: CommentThread[]): string {
  const parts: string[] = []
  const walk = (list: CommentThread[]) => {
    for (const node of list) {
      if (node.zh) parts.push(node.zh)
      if (node.en) parts.push(node.en)
      if (node.replies?.length) walk(node.replies)
    }
  }
  walk(threads)
  return parts.join('\n')
}

function buildCommentFtsText(
  consensus: string | null,
  perspectives: CommentPerspective[],
  threads: CommentThread[],
): string {
  return [
    consensus ?? '',
    ...perspectives.map((p) => p.summary_zh),
    flattenThreadsText(threads),
  ]
    .filter(Boolean)
    .join('\n')
}

function toFtsPhrase(raw: string): string {
  const cleaned = raw.trim().replace(/"/g, '""')
  return `"${cleaned}"`
}

function applySearchFilter(
  q: string,
  where: string[],
  bindings: unknown[],
): void {
  const trimmed = q.trim()
  if (!trimmed) return
  if (trimmed.length >= 3) {
    where.push('i.id IN (SELECT item_id FROM items_fts WHERE items_fts MATCH ?)')
    bindings.push(toFtsPhrase(trimmed))
  } else {
    const like = `%${trimmed}%`
    where.push(
      `(i.title_zh LIKE ? OR i.title_original LIKE ? OR i.tldr_zh LIKE ? OR IFNULL(i.domain, '') LIKE ? OR EXISTS (SELECT 1 FROM item_tags t WHERE t.item_id = i.id AND t.tag_norm = ?))`,
    )
    bindings.push(like, like, like, like, trimmed.toLowerCase())
  }
}

export async function listItems(
  db: D1Database,
  query: FeedQuery = {},
): Promise<FeedListResult> {
  const where: string[] = []
  const bindings: unknown[] = []

  if (query.type === 'show_hn' || query.type === 'ask_hn') {
    where.push('i.hn_type = ?')
    bindings.push(query.type)
  }
  if (query.cat && query.cat !== 'all' && isCategoryId(query.cat)) {
    where.push('i.category = ?')
    bindings.push(query.cat)
  }
  if (query.tag && query.tag.trim()) {
    where.push('EXISTS (SELECT 1 FROM item_tags t WHERE t.item_id = i.id AND t.tag_norm = ?)')
    bindings.push(query.tag.trim().toLowerCase())
  }
  if (query.date && /^\d{4}-\d{2}-\d{2}$/.test(query.date)) {
    where.push('i.ingested_date = ?')
    bindings.push(query.date)
  }
  if (query.q && query.q.trim()) {
    applySearchFilter(query.q, where, bindings)
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const orderSql =
    query.sort === 'score'
      ? 'ORDER BY i.score DESC, i.ingested_at DESC'
      : query.sort === 'comments'
        ? 'ORDER BY i.num_comments DESC, i.ingested_at DESC'
        : 'ORDER BY i.ingested_at DESC'

  const limit = Math.min(Math.max(query.limit ?? 80, 1), 200)

  const itemsStmt = db
    .prepare(`SELECT i.* FROM items i ${whereSql} ${orderSql} LIMIT ?`)
    .bind(...bindings, limit)

  const catCountsStmt = db.prepare(
    `SELECT category, COUNT(*) AS cnt FROM items GROUP BY category ORDER BY cnt DESC`,
  )

  const typeCountsStmt = db.prepare(`
    SELECT
      COUNT(*) AS all_cnt,
      SUM(CASE WHEN hn_type = 'show_hn' THEN 1 ELSE 0 END) AS show_cnt,
      SUM(CASE WHEN hn_type = 'ask_hn' THEN 1 ELSE 0 END) AS ask_cnt,
      MAX(ingested_at) AS last_updated
    FROM items
  `)

  const [itemsRes, catRes, typeRes] = await db.batch([
    itemsStmt,
    catCountsStmt,
    typeCountsStmt,
  ])

  const items = ((itemsRes.results ?? []) as unknown as RawItemRow[]).map(hydrateItem)
  const categoryCounts = ((catRes.results ?? []) as Array<{ category: string; cnt: number }>)
    .filter((r) => isCategoryId(r.category))
    .map((r) => ({ category: r.category as CategoryId, count: Number(r.cnt) }))

  const metaRow = ((typeRes.results ?? [])[0] as
    | {
        all_cnt: number | null
        show_cnt: number | null
        ask_cnt: number | null
        last_updated: string | null
      }
    | undefined) ?? { all_cnt: 0, show_cnt: 0, ask_cnt: 0, last_updated: null }

  return {
    items,
    categoryCounts,
    typeCounts: {
      all: Number(metaRow.all_cnt ?? 0),
      show_hn: Number(metaRow.show_cnt ?? 0),
      ask_hn: Number(metaRow.ask_cnt ?? 0),
    },
    lastUpdatedAt: metaRow.last_updated,
  }
}

export async function searchItems(
  db: D1Database,
  q: string,
  limit = 12,
): Promise<FeedItem[]> {
  const trimmed = q.trim()
  const safeLimit = Math.min(Math.max(limit, 1), 30)
  if (!trimmed) {
    const res = await db
      .prepare('SELECT * FROM items ORDER BY ingested_at DESC LIMIT ?')
      .bind(safeLimit)
      .all<RawItemRow>()
    return (res.results ?? []).map(hydrateItem)
  }

  const where: string[] = []
  const bindings: unknown[] = []
  applySearchFilter(trimmed, where, bindings)
  const res = await db
    .prepare(
      `SELECT i.* FROM items i WHERE ${where.join(' AND ')} ORDER BY i.ingested_at DESC LIMIT ?`,
    )
    .bind(...bindings, safeLimit)
    .all<RawItemRow>()
  return (res.results ?? []).map(hydrateItem)
}

export async function getItemById(db: D1Database, id: string): Promise<FeedItem | null> {
  const row = await db
    .prepare('SELECT * FROM items WHERE id = ? LIMIT 1')
    .bind(id)
    .first<RawItemRow>()
  return row ? hydrateItem(row) : null
}

export async function getInternalState(
  db: D1Database,
  ids: string[],
  budgetWindowHours = 24,
) {
  const uniqueIds = Array.from(new Set(ids.map((s) => s.trim()).filter(Boolean)))
  const itemsMap: Record<
    string,
    {
      id: string
      score: number
      num_comments: number
      last_summarized_comments: number
      comment_refresh_count: number
      ingested_at: string
      extraction_status: string
    }
  > = {}

  const chunkSize = 80
  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const chunk = uniqueIds.slice(i, i + chunkSize)
    const placeholders = chunk.map(() => '?').join(', ')
    const res = await db
      .prepare(
        `SELECT id, score, num_comments, last_summarized_comments, comment_refresh_count, ingested_at, extraction_status
         FROM items WHERE id IN (${placeholders})`,
      )
      .bind(...chunk)
      .all<{
        id: string
        score: number
        num_comments: number
        last_summarized_comments: number
        comment_refresh_count: number
        ingested_at: string
        extraction_status: string
      }>()
    for (const row of res.results ?? []) {
      itemsMap[row.id] = row
    }
  }

  const cutoffIso = new Date(Date.now() - budgetWindowHours * 3600 * 1000).toISOString()
  const budgetRow = await db
    .prepare(
      `SELECT
         COALESCE(SUM(llm_calls), 0) AS llm_calls,
         COALESCE(SUM(estimated_cost_usd), 0.0) AS estimated_cost_usd
       FROM sync_runs
       WHERE started_at >= ?`,
    )
    .bind(cutoffIso)
    .first<{ llm_calls: number; estimated_cost_usd: number }>()

  return {
    items: itemsMap,
    budget_24h: {
      llm_calls: Number(budgetRow?.llm_calls ?? 0),
      estimated_cost_usd: Number(budgetRow?.estimated_cost_usd ?? 0),
    },
  }
}

export async function ingestBatch(db: D1Database, payload: IngestBatchPayload) {
  const stmts: D1PreparedStatement[] = []
  let upserted = 0
  let refreshed = 0
  let metricsUpdated = 0

  for (const item of payload.upsert_full ?? []) {
    const category = isCategoryId(item.category) ? item.category : 'other'
    const cleanTags = Array.from(
      new Map(
        (item.tags ?? [])
          .map((t) => t.trim())
          .filter(Boolean)
          .slice(0, 5)
          .map((t) => [t.toLowerCase(), t]),
      ).values(),
    )
    const points = item.article_points_zh ?? []
    const perspectives = item.comment_perspectives ?? []
    const threads = item.featured_threads ?? []

    stmts.push(
      db
        .prepare(
          `INSERT INTO items (
            id, source, external_id, hn_type,
            url, discussion_url, domain, author, title_original, original_language,
            title_zh, tldr_zh, category, tags_json, article_points_json,
            comment_consensus_zh, comment_perspectives_json, featured_threads_json,
            extraction_status, extraction_reason,
            score, num_comments, last_summarized_comments, comment_refresh_count,
            model_name, prompt_version,
            published_at, ingested_at, ingested_date, metrics_updated_at
          ) VALUES (
            ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?,
            ?, ?,
            ?, ?, ?, 0,
            ?, ?,
            ?, ?, ?, ?
          )
          ON CONFLICT(id) DO UPDATE SET
            hn_type = excluded.hn_type,
            url = excluded.url,
            discussion_url = excluded.discussion_url,
            domain = excluded.domain,
            author = excluded.author,
            title_original = excluded.title_original,
            title_zh = excluded.title_zh,
            tldr_zh = excluded.tldr_zh,
            category = excluded.category,
            tags_json = excluded.tags_json,
            article_points_json = excluded.article_points_json,
            comment_consensus_zh = excluded.comment_consensus_zh,
            comment_perspectives_json = excluded.comment_perspectives_json,
            featured_threads_json = excluded.featured_threads_json,
            extraction_status = excluded.extraction_status,
            extraction_reason = excluded.extraction_reason,
            score = excluded.score,
            num_comments = excluded.num_comments,
            last_summarized_comments = excluded.last_summarized_comments,
            model_name = excluded.model_name,
            prompt_version = excluded.prompt_version,
            metrics_updated_at = excluded.metrics_updated_at`,
        )
        .bind(
          item.id,
          item.source ?? 'hn',
          item.external_id,
          item.hn_type,
          item.url,
          item.discussion_url,
          item.domain,
          item.author,
          item.title_original,
          item.original_language ?? 'en',
          item.title_zh,
          item.tldr_zh,
          category,
          JSON.stringify(cleanTags),
          JSON.stringify(points),
          item.comment_consensus_zh,
          JSON.stringify(perspectives),
          JSON.stringify(threads),
          item.extraction_status,
          item.extraction_reason,
          item.score,
          item.num_comments,
          item.last_summarized_comments,
          item.model_name,
          item.prompt_version,
          item.published_at,
          item.ingested_at,
          item.ingested_date,
          item.metrics_updated_at,
        ),
    )

    stmts.push(db.prepare('DELETE FROM item_tags WHERE item_id = ?').bind(item.id))
    for (const tag of cleanTags) {
      stmts.push(
        db
          .prepare('INSERT OR REPLACE INTO item_tags (item_id, tag, tag_norm) VALUES (?, ?, ?)')
          .bind(item.id, tag, tag.toLowerCase()),
      )
    }

    const commentText = buildCommentFtsText(item.comment_consensus_zh, perspectives, threads)
    stmts.push(db.prepare('DELETE FROM items_fts WHERE item_id = ?').bind(item.id))
    stmts.push(
      db
        .prepare(
          `INSERT INTO items_fts (
            item_id, title_original, title_zh, tldr_zh,
            article_points_text, comment_text, tags_text, domain
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          item.id,
          item.title_original,
          item.title_zh,
          item.tldr_zh,
          points.join('\n'),
          commentText,
          cleanTags.join(' '),
          item.domain ?? '',
        ),
    )
    upserted++
  }

  for (const item of payload.refresh_comments ?? []) {
    const existing = await db
      .prepare(
        `SELECT title_original, title_zh, tldr_zh, article_points_json, tags_json, domain
         FROM items WHERE id = ? LIMIT 1`,
      )
      .bind(item.id)
      .first<{
        title_original: string
        title_zh: string
        tldr_zh: string
        article_points_json: string
        tags_json: string
        domain: string | null
      }>()

    if (!existing) continue

    const perspectives = item.comment_perspectives ?? []
    const threads = item.featured_threads ?? []

    stmts.push(
      db
        .prepare(
          `UPDATE items SET
            comment_consensus_zh = ?,
            comment_perspectives_json = ?,
            featured_threads_json = ?,
            score = ?,
            num_comments = ?,
            last_summarized_comments = ?,
            comment_refresh_count = ?,
            last_comment_refreshed_at = ?,
            metrics_updated_at = ?,
            model_name = COALESCE(?, model_name),
            prompt_version = COALESCE(?, prompt_version)
          WHERE id = ?`,
        )
        .bind(
          item.comment_consensus_zh,
          JSON.stringify(perspectives),
          JSON.stringify(threads),
          item.score,
          item.num_comments,
          item.last_summarized_comments,
          item.comment_refresh_count,
          item.last_comment_refreshed_at,
          item.metrics_updated_at,
          item.model_name ?? null,
          item.prompt_version ?? null,
          item.id,
        ),
    )

    const points = safeParseJson<string[]>(existing.article_points_json, [])
    const tags = safeParseJson<string[]>(existing.tags_json, [])
    const commentText = buildCommentFtsText(item.comment_consensus_zh, perspectives, threads)

    stmts.push(db.prepare('DELETE FROM items_fts WHERE item_id = ?').bind(item.id))
    stmts.push(
      db
        .prepare(
          `INSERT INTO items_fts (
            item_id, title_original, title_zh, tldr_zh,
            article_points_text, comment_text, tags_text, domain
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          item.id,
          existing.title_original,
          existing.title_zh,
          existing.tldr_zh,
          points.join('\n'),
          commentText,
          tags.join(' '),
          existing.domain ?? '',
        ),
    )
    refreshed++
  }

  for (const item of payload.update_metrics ?? []) {
    stmts.push(
      db
        .prepare(
          `UPDATE items SET score = ?, num_comments = ?, metrics_updated_at = ? WHERE id = ?`,
        )
        .bind(item.score, item.num_comments, item.metrics_updated_at, item.id),
    )
    metricsUpdated++
  }

  if (stmts.length > 0) {
    await db.batch(stmts)
  }

  return { upserted, refreshed, metricsUpdated }
}

export async function recordSyncRun(db: D1Database, run: SyncRunInput): Promise<void> {
  await db
    .prepare(
      `INSERT INTO sync_runs (
        started_at, finished_at, duration_ms, status,
        discovered_count, new_summarized, comments_refreshed, metrics_updated,
        extraction_ok, extraction_restricted,
        llm_calls, prompt_tokens, completion_tokens, estimated_cost_usd,
        model_name, error_summary
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      run.started_at,
      run.finished_at,
      run.duration_ms,
      run.status,
      run.discovered_count,
      run.new_summarized,
      run.comments_refreshed,
      run.metrics_updated,
      run.extraction_ok,
      run.extraction_restricted,
      run.llm_calls,
      run.prompt_tokens,
      run.completion_tokens,
      run.estimated_cost_usd,
      run.model_name,
      run.error_summary,
    )
    .run()
}

export async function getStatsSummary(db: D1Database): Promise<StatsSummary> {
  const now = Date.now()
  const iso24h = new Date(now - 24 * 3600 * 1000).toISOString()
  const iso7d = new Date(now - 7 * 24 * 3600 * 1000).toISOString()
  const iso30d = new Date(now - 30 * 24 * 3600 * 1000).toISOString()

  const [itemStatsRes, run24hRes, run7dRes, run30dRes, recentRunsRes] = await db.batch([
    db
      .prepare(
        `SELECT
          COUNT(*) AS total_items,
          SUM(CASE WHEN ingested_at >= ? THEN 1 ELSE 0 END) AS items_24h,
          SUM(CASE WHEN ingested_at >= ? THEN 1 ELSE 0 END) AS items_7d,
          SUM(CASE WHEN ingested_at >= ? AND extraction_status != 'restricted' THEN 1 ELSE 0 END) AS ok_7d,
          SUM(CASE WHEN ingested_at >= ? AND extraction_status = 'restricted' THEN 1 ELSE 0 END) AS restricted_7d
        FROM items`,
      )
      .bind(iso24h, iso7d, iso7d, iso7d),
    db
      .prepare(
        `SELECT
          COALESCE(SUM(llm_calls), 0) AS llm_calls,
          COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
          COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
          COALESCE(SUM(estimated_cost_usd), 0.0) AS cost_usd
        FROM sync_runs WHERE started_at >= ?`,
      )
      .bind(iso24h),
    db
      .prepare(
        `SELECT COALESCE(SUM(estimated_cost_usd), 0.0) AS cost_usd
         FROM sync_runs WHERE started_at >= ?`,
      )
      .bind(iso7d),
    db
      .prepare(
        `SELECT COALESCE(SUM(estimated_cost_usd), 0.0) AS cost_usd
         FROM sync_runs WHERE started_at >= ?`,
      )
      .bind(iso30d),
    db.prepare(`SELECT * FROM sync_runs ORDER BY started_at DESC LIMIT 20`),
  ])

  const iRow = ((itemStatsRes.results ?? [])[0] ?? {}) as Record<string, number | null>
  const r24 = ((run24hRes.results ?? [])[0] ?? {}) as Record<string, number | null>
  const r7 = ((run7dRes.results ?? [])[0] ?? {}) as Record<string, number | null>
  const r30 = ((run30dRes.results ?? [])[0] ?? {}) as Record<string, number | null>
  const recentRuns = (recentRunsRes.results ?? []) as unknown as SyncRunRecord[]

  return {
    totalItems: Number(iRow.total_items ?? 0),
    items24h: Number(iRow.items_24h ?? 0),
    items7d: Number(iRow.items_7d ?? 0),
    extractionOk7d: Number(iRow.ok_7d ?? 0),
    extractionRestricted7d: Number(iRow.restricted_7d ?? 0),
    llmCalls24h: Number(r24.llm_calls ?? 0),
    promptTokens24h: Number(r24.prompt_tokens ?? 0),
    completionTokens24h: Number(r24.completion_tokens ?? 0),
    cost24hUsd: Number(r24.cost_usd ?? 0),
    cost7dUsd: Number(r7.cost_usd ?? 0),
    cost30dUsd: Number(r30.cost_usd ?? 0),
    lastRun: recentRuns[0] ?? null,
    recentRuns,
  }
}
