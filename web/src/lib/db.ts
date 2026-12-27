import { CATEGORIES, isCategoryId, type CategoryId } from './categories'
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
  type StatsCalendarDay,
  type StatsCategoryStat,
  type StatsDailyPoint,
  type StatsDomainStat,
  type StatsSummary,
  type StatsWeekHourCell,
  type StatsWindowData,
  type SyncRunInput,
  type SyncRunRecord,
} from './types'

const FULL_COMMENTS_CHUNK_CHARS = 45_000
const STALE_JOB_MINUTES = 30
const STATS_CACHE_KEY = 'summary'
const ADMIN_ITEM_COLS =
  'id, external_id, hn_type, title_zh, title_original, score, num_comments, full_comments_count, full_comments_updated_at, ingested_at'
const TRACKED_DEEP_SQL = `SELECT ${ADMIN_ITEM_COLS} FROM items WHERE full_comments_count > 0 ORDER BY full_comments_updated_at DESC, published_at DESC, id DESC LIMIT 200`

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
    hn_type: row.hn_type as HnType,
    category: row.category as CategoryId,
    tags: parseJson<string[]>(tags_json, []),
    article_points_zh: parseJson<string[]>(article_points_json, []),
    featured_threads: parseJson<CommentThread[]>(featured_threads_json, []),
    extraction_status: row.extraction_status as ExtractionStatus,
  }
}

function encodeCursor(sort: SortMode, item: FeedItem, deepLatest: boolean): string {
  const v =
    sort === 'score'
      ? item.score
      : sort === 'comments'
        ? item.num_comments
        : deepLatest
          ? item.full_comments_updated_at!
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
    where.push("i.hn_type != 'story' AND i.hn_type = ?")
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
             last_summarized_comments, model_name, published_at, ingested_at, metrics_updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
               model_name=?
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
          item.model_name,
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

  if (stmts.length) {
    stmts.push(db.prepare('DELETE FROM stats_cache WHERE key = ?').bind(STATS_CACHE_KEY))
    await db.batch(stmts)
  }
  return { upserted, refreshed, metricsUpdated, fullCommentsSaved }
}

export async function recordSyncRun(db: D1Database, r: SyncRunInput): Promise<void> {
  await db.batch([
    db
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
      ),
    db.prepare('DELETE FROM stats_cache WHERE key = ?').bind(STATS_CACHE_KEY),
  ])
}

const UTC8_MS = 8 * 3600_000
const DAY_MS = 86_400_000
const pad2 = (n: number) => String(n).padStart(2, '0')
const toUtc8Date = (ms: number): string => {
  const d = new Date(ms + UTC8_MS)
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
}
const toUtc8DayStartMs = (ms: number): number => Math.floor((ms + UTC8_MS) / DAY_MS) * DAY_MS - UTC8_MS
// Strip fractional seconds & 'Z' so SQLite string comparison works identically for both 'Z' and '+00:00' UTC timestamps
const toUtcIsoBound = (ms: number): string => new Date(ms).toISOString().slice(0, 19)
const percentileAsc = (sorted: number[], p: number): number =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)))] : 0

const CAT_META = new Map<string, (typeof CATEGORIES)[number]>(CATEGORIES.map((c) => [c.id, c]))

type LightStatsItemRow = {
  id: string
  ingested_at: string
  hn_type: string
  category: string
  domain: string | null
  extraction_status: string
  score: number
  num_comments: number
  full_comments_count: number
  title_zh: string
}

interface WindowItemAcc {
  days: number
  items: number
  prevItems: number
  deepItems: number
  showHn: number
  askHn: number
  extractionOk: number
  extractionRestricted: number
  prevExtractionOk: number
  prevExtractionRestricted: number
  cats: Map<
    string,
    {
      count: number
      scoreSum: number
      deepCount: number
      dailyCounts: number[]
      topTitle: string | null
      topScore: number
      topId: string
    }
  >
  prevCats: Map<string, number>
  doms: Map<string, { count: number; okCount: number; scoreSum: number; commentsSum: number }>
}

interface WindowRunAcc {
  promptTokens: number
  completionTokens: number
  prevTokens: number
  llmCalls: number
  refreshed: number
  prevRefreshed: number
  runCount: number
  okRunCount: number
  durs: number[]
  prevDurs: number[]
}

const createWindowItemAcc = (days: number): WindowItemAcc => ({
  days,
  items: 0,
  prevItems: 0,
  deepItems: 0,
  showHn: 0,
  askHn: 0,
  extractionOk: 0,
  extractionRestricted: 0,
  prevExtractionOk: 0,
  prevExtractionRestricted: 0,
  cats: new Map(),
  prevCats: new Map(),
  doms: new Map(),
})

const createWindowRunAcc = (): WindowRunAcc => ({
  promptTokens: 0,
  completionTokens: 0,
  prevTokens: 0,
  llmCalls: 0,
  refreshed: 0,
  prevRefreshed: 0,
  runCount: 0,
  okRunCount: 0,
  durs: [],
  prevDurs: [],
})

function recordWindowItem(
  acc: WindowItemAcc,
  row: LightStatsItemRow,
  catId: string,
  isOk: boolean,
  isDeep: boolean,
  score: number,
  comments: number,
  isCurrent: boolean,
  dayIdx = -1,
): void {
  if (!isCurrent) {
    acc.prevItems++
    if (isOk) acc.prevExtractionOk++
    else acc.prevExtractionRestricted++
    acc.prevCats.set(catId, (acc.prevCats.get(catId) ?? 0) + 1)
    return
  }
  acc.items++
  if (isDeep) acc.deepItems++
  if (row.hn_type === 'show_hn') acc.showHn++
  else if (row.hn_type === 'ask_hn') acc.askHn++
  if (isOk) acc.extractionOk++
  else acc.extractionRestricted++

  let cat = acc.cats.get(catId)
  if (!cat) {
    cat = {
      count: 0,
      scoreSum: 0,
      deepCount: 0,
      dailyCounts: Array<number>(acc.days).fill(0),
      topTitle: null,
      topScore: -1,
      topId: '',
    }
    acc.cats.set(catId, cat)
  }
  cat.count++
  cat.scoreSum += score
  if (isDeep) cat.deepCount++
  if (dayIdx >= 0 && dayIdx < acc.days) cat.dailyCounts[dayIdx]++
  if (score > cat.topScore || (score === cat.topScore && row.id > cat.topId)) {
    cat.topScore = score
    cat.topId = row.id
    cat.topTitle = row.title_zh
  }

  const dom = row.domain
  if (dom) {
    let d = acc.doms.get(dom)
    if (!d) {
      d = { count: 0, okCount: 0, scoreSum: 0, commentsSum: 0 }
      acc.doms.set(dom, d)
    }
    d.count++
    if (isOk) d.okCount++
    d.scoreSum += score
    d.commentsSum += comments
  }
}

function recordWindowRun(acc: WindowRunAcc, row: SyncRunRecord, isCurrent: boolean): void {
  const pt = Number(row.prompt_tokens || 0)
  const ct = Number(row.completion_tokens || 0)
  const ref = Number(row.comments_refreshed || 0)
  const dur = Number(row.duration_ms || 0)
  if (!isCurrent) {
    acc.prevTokens += pt + ct
    acc.prevRefreshed += ref
    acc.prevDurs.push(dur)
    return
  }
  acc.promptTokens += pt
  acc.completionTokens += ct
  acc.llmCalls += Number(row.llm_calls || 0)
  acc.refreshed += ref
  acc.runCount++
  if (row.status === 'ok') acc.okRunCount++
  acc.durs.push(dur)
}

function finalizeWindowData(
  days: number,
  startDate: string,
  endDate: string,
  ia: WindowItemAcc,
  ra: WindowRunAcc,
): StatsWindowData {
  ra.durs.sort((a, b) => a - b)
  ra.prevDurs.sort((a, b) => a - b)

  const categoryStats: StatsCategoryStat[] = Array.from(ia.cats.entries())
    .map(([id, c]) => {
      const meta = CAT_META.get(id)!
      return {
        id: meta.id,
        label: meta.label,
        shortLabel: meta.shortLabel,
        count: c.count,
        prevCount: ia.prevCats.get(id) ?? 0,
        pct: ia.items > 0 ? Math.round((c.count / ia.items) * 1000) / 10 : 0,
        avgScore: c.count > 0 ? Math.round(c.scoreSum / c.count) : 0,
        deepCount: c.deepCount,
        dailyCounts: c.dailyCounts,
        topStoryTitle: c.topTitle,
        topStoryScore: c.topScore > 0 ? c.topScore : 0,
      }
    })
    .sort((a, b) => b.count - a.count)

  const topDomains: StatsDomainStat[] = Array.from(ia.doms.entries())
    .map(([domain, d]) => ({
      domain,
      count: d.count,
      okRate: d.count > 0 ? Math.round((d.okCount / d.count) * 100) : 0,
      avgScore: d.count > 0 ? Math.round(d.scoreSum / d.count) : 0,
      avgComments: d.count > 0 ? Math.round(d.commentsSum / d.count) : 0,
    }))
    .sort((a, b) => b.count - a.count || b.avgScore - a.avgScore || a.domain.localeCompare(b.domain))
    .slice(0, 6)

  return {
    days,
    startDate,
    endDate,
    items: ia.items,
    prevItems: ia.prevItems,
    deepItems: ia.deepItems,
    showHn: ia.showHn,
    askHn: ia.askHn,
    extractionOk: ia.extractionOk,
    extractionRestricted: ia.extractionRestricted,
    prevExtractionOk: ia.prevExtractionOk,
    prevExtractionRestricted: ia.prevExtractionRestricted,
    tokens: ra.promptTokens + ra.completionTokens,
    prevTokens: ra.prevTokens,
    promptTokens: ra.promptTokens,
    completionTokens: ra.completionTokens,
    llmCalls: ra.llmCalls,
    refreshed: ra.refreshed,
    prevRefreshed: ra.prevRefreshed,
    runCount: ra.runCount,
    okRunCount: ra.okRunCount,
    p50DurationMs: percentileAsc(ra.durs, 0.5),
    p95DurationMs: percentileAsc(ra.durs, 0.95),
    maxDurationMs: ra.durs[ra.durs.length - 1] ?? 0,
    prevP50DurationMs: percentileAsc(ra.prevDurs, 0.5),
    categoryStats,
    topDomains,
  }
}

async function computeStatsSummary(
  db: D1Database,
  todayStartMs: number,
  todayDate: string,
): Promise<StatsSummary> {
  // All KPI / chart / topic / domain windows align strictly to UTC+8 calendar days
  const start7dMs = todayStartMs - 6 * DAY_MS
  const prev7dMs = todayStartMs - 13 * DAY_MS
  const start30dMs = todayStartMs - 29 * DAY_MS
  const prev30dMs = todayStartMs - 59 * DAY_MS

  const start7dIso = toUtcIsoBound(start7dMs)
  const prev7dIso = toUtcIsoBound(prev7dMs)
  const start30dIso = toUtcIsoBound(start30dMs)
  const prev30dIso = toUtcIsoBound(prev30dMs)

  // 28-week Monday-aligned calendar & 7x24 heatmap share the exact same start boundary
  const todayUtc8 = new Date(todayStartMs + UTC8_MS)
  const todayWeekday = (todayUtc8.getUTCDay() + 6) % 7 // 0=Mon..6=Sun
  const totalCalDays = 27 * 7 + (todayWeekday + 1)
  const calStartMs = todayStartMs - (totalCalDays - 1) * DAY_MS
  const calStartIso = toUtcIsoBound(calStartMs)
  const calStartDate = toUtc8Date(calStartMs)

  // Single-pass reads: 1 covering COUNT(*) + 1 scan of 28w items + 1 scan of 28w sync_runs
  const [totalRes, itemsRes, runsRes] = await db.batch([
    db.prepare('SELECT COUNT(*) AS total FROM items'),
    db
      .prepare(
        `SELECT id, ingested_at, hn_type, category, domain, extraction_status,
                score, num_comments, full_comments_count, title_zh
         FROM items
         WHERE ingested_at >= ?`,
      )
      .bind(calStartIso),
    db
      .prepare(
        `SELECT id, started_at, finished_at, duration_ms, status, discovered_count, new_summarized,
                comments_refreshed, metrics_updated, extraction_ok, extraction_restricted,
                llm_calls, prompt_tokens, completion_tokens, model_name, error_summary
         FROM sync_runs
         WHERE started_at >= ?
         ORDER BY started_at DESC`,
      )
      .bind(calStartIso),
  ])

  const totalItems = Number((((totalRes.results ?? [])[0] ?? {}) as { total?: number }).total ?? 0)
  const itemRows = (itemsRes.results ?? []) as unknown as LightStatsItemRow[]
  const runRows = (runsRes.results ?? []) as unknown as SyncRunRecord[]

  const itemAcc7 = createWindowItemAcc(7)
  const itemAcc30 = createWindowItemAcc(30)
  const todayDayNum = Math.floor((todayStartMs + UTC8_MS) / DAY_MS)
  const start7dDayNum = todayDayNum - 6
  const start30dDayNum = todayDayNum - 29
  const itemByDay = new Map<
    string,
    { count: number; okCount: number; topTitle: string | null; topScore: number; topId: string }
  >()
  const whBuckets = Array.from({ length: 7 * 24 }, () => ({ items: 0, scoreSum: 0 }))

  for (const row of itemRows) {
    const ms = Date.parse(row.ingested_at)
    if (Number.isNaN(ms)) continue
    const shiftedMs = ms + UTC8_MS
    const itemDayNum = Math.floor(shiftedMs / DAY_MS)
    const utc8 = new Date(shiftedMs)
    const day = `${utc8.getUTCFullYear()}-${pad2(utc8.getUTCMonth() + 1)}-${pad2(utc8.getUTCDate())}`
    const weekday = (utc8.getUTCDay() + 6) % 7
    const hour = utc8.getUTCHours()
    const score = Number(row.score || 0)
    const comments = Number(row.num_comments || 0)
    const isOk = row.extraction_status !== 'restricted'
    const isDeep = Number(row.full_comments_count || 0) > 0
    const catId = row.category as CategoryId

    let di = itemByDay.get(day)
    if (!di) {
      di = { count: 0, okCount: 0, topTitle: null, topScore: -1, topId: '' }
      itemByDay.set(day, di)
    }
    di.count++
    if (isOk) di.okCount++
    if (score > di.topScore || (score === di.topScore && row.id > di.topId)) {
      di.topScore = score
      di.topId = row.id
      di.topTitle = row.title_zh
    }

    const wh = whBuckets[weekday * 24 + hour]
    wh.items++
    wh.scoreSum += score

    if (row.ingested_at >= start7dIso) {
      recordWindowItem(itemAcc7, row, catId, isOk, isDeep, score, comments, true, itemDayNum - start7dDayNum)
    } else if (row.ingested_at >= prev7dIso) {
      recordWindowItem(itemAcc7, row, catId, isOk, isDeep, score, comments, false)
    }

    if (row.ingested_at >= start30dIso) {
      recordWindowItem(itemAcc30, row, catId, isOk, isDeep, score, comments, true, itemDayNum - start30dDayNum)
    } else if (row.ingested_at >= prev30dIso) {
      recordWindowItem(itemAcc30, row, catId, isOk, isDeep, score, comments, false)
    }
  }

  const runAcc7 = createWindowRunAcc()
  const runAcc30 = createWindowRunAcc()
  const runByDay = new Map<
    string,
    {
      promptTokens: number
      completionTokens: number
      llmCalls: number
      refreshedComments: number
      durSum: number
      runCount: number
      errorRuns: number
      partialRuns: number
    }
  >()
  const runsIn30d: SyncRunRecord[] = []

  for (const row of runRows) {
    if (row.started_at >= start30dIso && runsIn30d.length < 300) runsIn30d.push(row)
    const ms = Date.parse(row.started_at)
    if (!Number.isNaN(ms) && row.started_at >= calStartIso) {
      const day = toUtc8Date(ms)
      let dr = runByDay.get(day)
      if (!dr) {
        dr = {
          promptTokens: 0,
          completionTokens: 0,
          llmCalls: 0,
          refreshedComments: 0,
          durSum: 0,
          runCount: 0,
          errorRuns: 0,
          partialRuns: 0,
        }
        runByDay.set(day, dr)
      }
      dr.promptTokens += Number(row.prompt_tokens || 0)
      dr.completionTokens += Number(row.completion_tokens || 0)
      dr.llmCalls += Number(row.llm_calls || 0)
      dr.refreshedComments += Number(row.comments_refreshed || 0)
      dr.durSum += Number(row.duration_ms || 0)
      dr.runCount++
      if (row.status === 'error') dr.errorRuns++
      else if (row.status === 'partial') dr.partialRuns++
    }

    if (row.started_at >= start7dIso) recordWindowRun(runAcc7, row, true)
    else if (row.started_at >= prev7dIso) recordWindowRun(runAcc7, row, false)

    if (row.started_at >= start30dIso) recordWindowRun(runAcc30, row, true)
    else if (row.started_at >= prev30dIso) recordWindowRun(runAcc30, row, false)
  }

  const lastRun = runRows[0] ?? null
  const recentRuns = runsIn30d
  const recentRunsOldestDate = recentRuns.length
    ? toUtc8Date(Date.parse(recentRuns[recentRuns.length - 1].started_at))
    : null

  // Build contiguous 30-day series (oldest -> newest, exact UTC+8 calendar days matching windows['30d'])
  const dailySeries30d: StatsDailyPoint[] = []
  for (let d = 29; d >= 0; d--) {
    const date = toUtc8Date(todayStartMs - d * DAY_MS)
    const dr = runByDay.get(date)
    const di = itemByDay.get(date)
    const itemCnt = di?.count ?? 0
    const okCnt = di?.okCount ?? 0
    dailySeries30d.push({
      date,
      label: date.slice(5),
      promptTokens: dr?.promptTokens ?? 0,
      completionTokens: dr?.completionTokens ?? 0,
      llmCalls: dr?.llmCalls ?? 0,
      newItems: itemCnt,
      refreshedComments: dr?.refreshedComments ?? 0,
      avgDurationMs: dr && dr.runCount > 0 ? Math.round(dr.durSum / dr.runCount) : 0,
      extractionOkRate: itemCnt > 0 ? Math.round((okCnt / itemCnt) * 100) : null,
      errorRuns: dr?.errorRuns ?? 0,
      partialRuns: dr?.partialRuns ?? 0,
    })
  }

  // Build 28-week Monday-aligned calendar heatmap ending on today (UTC+8)
  const rawCal: Array<Omit<StatsCalendarDay, 'level'>> = []
  let lastMonth = -1
  let maxCalCount = 0
  for (let idx = 0; idx < totalCalDays; idx++) {
    const dayMs = calStartMs + idx * DAY_MS
    const dObj = new Date(dayMs + UTC8_MS)
    const date = toUtc8Date(dayMs)
    const weekday = idx % 7
    const weekIndex = Math.floor(idx / 7)
    const month = dObj.getUTCMonth() + 1
    let monthLabel: string | null = null
    if (weekday === 0 && month !== lastMonth) {
      monthLabel = `${month}月`
      lastMonth = month
    }
    const di = itemByDay.get(date)
    const dr = runByDay.get(date)
    const count = di?.count ?? 0
    if (count > maxCalCount) maxCalCount = count
    rawCal.push({
      date,
      monthLabel,
      weekday,
      weekIndex,
      count,
      tokens: (dr?.promptTokens ?? 0) + (dr?.completionTokens ?? 0),
      topStoryTitle: di?.topTitle ?? null,
      topStoryScore: di && di.topScore > 0 ? di.topScore : 0,
    })
  }
  const calendar196d: StatsCalendarDay[] = rawCal.map((c) => ({
    ...c,
    level:
      c.count <= 0 || maxCalCount <= 0
        ? 0
        : (Math.min(4, Math.max(1, Math.ceil((c.count / maxCalCount) * 4))) as 1 | 2 | 3 | 4),
  }))

  // Build full 7x24 Week x Hour matrix (168 cells, exact same 28-week span as calendar196d)
  const maxWhItems = whBuckets.reduce((m, b) => (b.items > m ? b.items : m), 0)
  const weekHourMatrix: StatsWeekHourCell[] = []
  for (let weekday = 0; weekday < 7; weekday++) {
    for (let hour = 0; hour < 24; hour++) {
      const b = whBuckets[weekday * 24 + hour]
      weekHourMatrix.push({
        weekday,
        hour,
        items: b.items,
        avgScore: b.items > 0 ? Math.round(b.scoreSum / b.items) : 0,
        level:
          b.items <= 0 || maxWhItems <= 0
            ? 0
            : (Math.min(4, Math.max(1, Math.ceil((b.items / maxWhItems) * 4))) as 1 | 2 | 3 | 4),
      })
    }
  }

  return {
    totalItems,
    lastRun,
    windows: {
      '7d': finalizeWindowData(7, toUtc8Date(start7dMs), todayDate, itemAcc7, runAcc7),
      '30d': finalizeWindowData(30, toUtc8Date(start30dMs), todayDate, itemAcc30, runAcc30),
    },
    recentRuns,
    recentRunsOldestDate,
    dailySeries30d,
    calendar196d,
    calendarStartDate: calStartDate,
    calendarEndDate: todayDate,
    weekHourMatrix,
  }
}

export async function getStatsSummary(db: D1Database): Promise<StatsSummary> {
  const now = Date.now()
  const todayStartMs = toUtc8DayStartMs(now)
  const todayDate = toUtc8Date(todayStartMs)

  const cached = await db
    .prepare('SELECT day, payload_json FROM stats_cache WHERE key = ? LIMIT 1')
    .bind(STATS_CACHE_KEY)
    .first<{ day: string; payload_json: string }>()
  if (cached && cached.day === todayDate) {
    return JSON.parse(cached.payload_json) as StatsSummary
  }

  const summary = await computeStatsSummary(db, todayStartMs, todayDate)
  await db
    .prepare(
      `INSERT INTO stats_cache (key, day, payload_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET day=excluded.day, payload_json=excluded.payload_json, updated_at=excluded.updated_at`,
    )
    .bind(STATS_CACHE_KEY, todayDate, JSON.stringify(summary), new Date(now).toISOString())
    .run()
  return summary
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
    .bind(new Date(now).toISOString(), toUtcIsoBound(now - STALE_JOB_MINUTES * 60_000))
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
      ? "SELECT * FROM manual_jobs WHERE status IN ('queued','running') AND job_type='sync_now' ORDER BY created_at DESC LIMIT 1"
      : "SELECT * FROM manual_jobs WHERE status IN ('queued','running') AND job_type='full_comments' AND item_id=? ORDER BY created_at DESC LIMIT 1"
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
  const cutoff = toUtcIsoBound(Date.now() - maxAgeDays * DAY_MS)
  const rows =
    (
      await db
        .prepare(
          `SELECT id, external_id, score, num_comments, full_comments_count
           FROM items
           WHERE full_comments_count > 0 AND published_at >= ?
           ORDER BY full_comments_updated_at DESC, published_at DESC, id DESC
           LIMIT 200`,
        )
        .bind(cutoff)
        .all<{ id: string; external_id: string; score: number; num_comments: number; full_comments_count: number }>()
    ).results ?? []
  return rows
}

export async function getAdminOverviewData(db: D1Database) {
  await expireStaleManualJobs(db)
  const [settingsRes, jobsRes, trackedRes] = await db.batch([
    db.prepare('SELECT key, value FROM collector_settings'),
    db.prepare('SELECT * FROM manual_jobs ORDER BY created_at DESC LIMIT 25'),
    db.prepare(TRACKED_DEEP_SQL),
  ])
  const settingsRows = (settingsRes.results ?? []) as Array<{ key: string; value: string }>
  return {
    settings: sanitizeCollectorSettings(Object.fromEntries(settingsRows.map((r) => [r.key, r.value]))),
    jobs: (jobsRes.results ?? []) as unknown as ManualJobRecord[],
    trackedItems: (trackedRes.results ?? []) as unknown as AdminItemSummary[],
  }
}
