import { createFileRoute, Link } from '@tanstack/react-router'
import { Fragment, useMemo, useState } from 'react'
import { SubpageMasthead } from '~/components/Masthead'
import { useReaderState } from '~/lib/local-state'
import { fetchStatsSummary } from '~/lib/server-fns'
import { formatDateTimeTz } from '~/lib/time'
import type { StatsCalendarDay, StatsRangeKey, StatsWeekHourCell } from '~/lib/types'

export const Route = createFileRoute('/stats')({
  loader: () => fetchStatsSummary(),
  head: () => ({ meta: [{ title: '数据统计 — HN 深度电讯' }] }),
  component: StatsPage,
})

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'] as const
const DEFAULT_RUN_ROWS = 25

const fmtTok = (n: number): string => {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(Math.round(n))
}
const fmtSec = (ms: number): string => (ms > 0 ? `${(ms / 1000).toFixed(1)}s` : '—')
const fmtPct = (part: number, total: number): string => (total > 0 ? `${Math.round((part / total) * 100)}%` : '—')
const pctDelta = (cur: number, prev: number): number | null => (prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null)

const fmtShortDateTimeUtc8 = (iso: string): string => {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return iso
  const d = new Date(ms + 8 * 3600_000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`
}

const toUtc8DateStr = (iso: string): string => {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return ''
  const d = new Date(ms + 8 * 3600_000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`
}

function monotoneSmoothPath(pts: Array<{ x: number; y: number }>): string {
  const n = pts.length
  if (n === 0) return ''
  if (n === 1) return `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`
  const slopes: number[] = []
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1].x - pts[i].x
    slopes.push(dx !== 0 ? (pts[i + 1].y - pts[i].y) / dx : 0)
  }
  const tangents: number[] = Array(n).fill(0)
  tangents[0] = slopes[0]
  tangents[n - 1] = slopes[n - 2]
  for (let i = 1; i < n - 1; i++) {
    const m0 = slopes[i - 1]
    const m1 = slopes[i]
    tangents[i] = m0 * m1 <= 0 ? 0 : (2 * m0 * m1) / (m0 + m1)
  }
  let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`
  for (let i = 0; i < n - 1; i++) {
    const dx = (pts[i + 1].x - pts[i].x) / 3
    const c1x = pts[i].x + dx
    const c1y = pts[i].y + tangents[i] * dx
    const c2x = pts[i + 1].x - dx
    const c2y = pts[i + 1].y - tangents[i + 1] * dx
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${pts[i + 1].x.toFixed(1)},${pts[i + 1].y.toFixed(1)}`
  }
  return d
}

function CatSpark({ values, top = false }: { values: number[]; top?: boolean }) {
  if (values.length < 2) return null
  const w = 54
  const h = 14
  const padX = 1.5
  const padY = 2
  const max = Math.max(1, ...values)
  let peakIdx = 0
  values.forEach((v, i) => {
    if (v >= values[peakIdx]) peakIdx = i
  })
  const pts = values.map((v, i) => ({
    x: padX + (i / (values.length - 1)) * (w - padX * 2),
    y: h - padY - (v / max) * (h - padY * 2),
  }))
  const line = monotoneSmoothPath(pts)
  const area = `${line} L${pts[pts.length - 1].x.toFixed(1)},${h} L${pts[0].x.toFixed(1)},${h} Z`
  return (
    <svg className={`st-cat-spark ${top ? 'top' : ''}`} width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <path d={area} className="st-cat-spark-area" />
      <path d={line} className="st-cat-spark-line" />
      {values[peakIdx] > 0 && (
        <circle cx={pts[peakIdx].x} cy={pts[peakIdx].y} r="1.4" className="st-cat-spark-dot" />
      )}
    </svg>
  )
}

function TileSpark({ values, accent = false }: { values: number[]; accent?: boolean }) {
  const hasSignal = values.length >= 2 && values.some((v) => v > 0)
  if (!hasSignal) return null
  const w = 68
  const h = 20
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  let peakIdx = 0
  values.forEach((v, i) => {
    if (v >= values[peakIdx]) peakIdx = i
  })
  const pts = values.map((v, i) => ({
    x: 2 + (i / (values.length - 1)) * (w - 4),
    y: h - 3 - ((v - min) / span) * (h - 6),
  }))
  const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
  const area = `${d} L${pts[pts.length - 1].x.toFixed(1)},${h} L${pts[0].x.toFixed(1)},${h} Z`
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ flexShrink: 0 }} aria-hidden="true">
      <path d={area} fill={accent ? 'var(--accent)' : 'var(--ink)'} opacity="0.07" />
      <path d={d} fill="none" stroke={accent ? 'var(--accent)' : 'var(--ink-2)'} strokeWidth="1.25" />
      <circle cx={pts[peakIdx].x} cy={pts[peakIdx].y} r="1.8" fill="var(--accent)" />
    </svg>
  )
}

function StatsPage() {
  const s = Route.useLoaderData()
  const { prefs, toggleTheme } = useReaderState()

  const [range, setRange] = useState<StatsRangeKey>('7d')
  const [heatmapMode, setHeatmapMode] = useState<'calendar' | 'weekhour'>('calendar')
  const [pinnedDayKey, setPinnedDayKey] = useState<string | null>(null)
  const [hoverCalDay, setHoverCalDay] = useState<StatsCalendarDay | null>(null)
  const [hoverWhCell, setHoverWhCell] = useState<StatsWeekHourCell | null>(null)
  const [hoverRibbonIdx, setHoverRibbonIdx] = useState<number | null>(null)
  const [hoverCatId, setHoverCatId] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<'all' | 'ok' | 'issue'>('all')
  const [expandedRunId, setExpandedRunId] = useState<number | null>(null)
  const [showAllRuns, setShowAllRuns] = useState(false)

  const win = s.windows[range]
  const winLabel = range.toUpperCase()
  const prevShort = range === '7d' ? '环比上7日' : '环比上30日'
  const rangeSpan = `${win.startDate.slice(5)} ~ ${win.endDate.slice(5)}`

  const series = useMemo(
    () => (range === '7d' ? s.dailySeries30d.slice(-7) : s.dailySeries30d),
    [s.dailySeries30d, range],
  )

  const todayPt = series[series.length - 1] ?? null
  const winIssueCount = win.runCount - win.okRunCount
  const extTotal = win.extractionOk + win.extractionRestricted
  const extPrevTotal = win.prevExtractionOk + win.prevExtractionRestricted
  const extRate = extTotal > 0 ? Math.round((win.extractionOk / extTotal) * 100) : null
  const extRatePrev = extPrevTotal > 0 ? Math.round((win.prevExtractionOk / extPrevTotal) * 100) : null

  const avgRunDur = s.recentRuns.length
    ? s.recentRuns.reduce((sum, r) => sum + r.duration_ms, 0) / s.recentRuns.length
    : 0

  // 2x3 Sparkline Metric Tiles — strictly bound to the active [7D | 30D] natural-day window
  const tiles = useMemo(() => {
    const itemSpark = series.map((d) => d.newItems)
    const tokSpark = series.map((d) => d.promptTokens + d.completionTokens)
    const tokPerItemSpark = series.map((d) =>
      d.newItems > 0 ? Math.round((d.promptTokens + d.completionTokens) / d.newItems) : 0,
    )
    const durSpark = series.map((d) => d.avgDurationMs)
    const extSpark = series.map((d) => d.extractionOkRate ?? 0)
    const refSpark = series.map((d) => d.refreshedComments)

    const todayItems = todayPt?.newItems ?? 0
    const todayTokens = todayPt ? todayPt.promptTokens + todayPt.completionTokens : 0
    const todayRefreshed = todayPt?.refreshedComments ?? 0
    const todayTokPerItem = todayItems > 0 ? Math.round(todayTokens / todayItems) : 0

    const avgTokItem = win.items > 0 ? Math.round(win.tokens / win.items) : 0
    const prevAvgTokItem = win.prevItems > 0 ? Math.round(win.prevTokens / win.prevItems) : 0
    const avgDailyTok = win.days > 0 ? win.tokens / win.days : 0
    const avgDailyRef = win.days > 0 ? (win.refreshed / win.days).toFixed(1) : '0'
    const maxItem = Math.max(0, ...itemSpark)
    const maxTokItem = Math.max(0, ...tokPerItemSpark)
    const validExt = series
      .map((d) => d.extractionOkRate)
      .filter((v): v is number => v != null)
    const minExt = validExt.length ? Math.min(...validExt) : null

    return [
      {
        id: 'items',
        label: '新增归档',
        val: `+${win.items}`,
        subL: `今日 +${todayItems}`,
        subR: `日峰 ${maxItem}`,
        delta: pctDelta(win.items, win.prevItems),
        unit: '%' as const,
        spark: itemSpark,
        accent: true,
        invert: false,
      },
      {
        id: 'tokens',
        label: 'Token 消耗',
        val: fmtTok(win.tokens),
        subL: `今日 ${fmtTok(todayTokens)}`,
        subR: `日均 ${fmtTok(avgDailyTok)}`,
        delta: pctDelta(win.tokens, win.prevTokens),
        unit: '%' as const,
        spark: tokSpark,
        accent: true,
        invert: true,
      },
      {
        id: 'tok_item',
        label: '单篇均摊 Token',
        val: avgTokItem > 0 ? fmtTok(avgTokItem) : '—',
        subL: `今日 ${todayTokPerItem > 0 ? fmtTok(todayTokPerItem) : '—'}`,
        subR: maxTokItem > 0 ? `日峰 ${fmtTok(maxTokItem)}` : `${win.llmCalls} 次调用`,
        delta: pctDelta(avgTokItem, prevAvgTokItem),
        unit: '%' as const,
        spark: tokPerItemSpark,
        accent: false,
        invert: true,
      },
      {
        id: 'duration',
        label: '同步耗时 (中位)',
        val: fmtSec(win.p50DurationMs),
        subL: `P95 ${fmtSec(win.p95DurationMs)}`,
        subR: `最长 ${fmtSec(win.maxDurationMs)}`,
        delta: pctDelta(win.p50DurationMs, win.prevP50DurationMs),
        unit: '%' as const,
        spark: durSpark,
        accent: false,
        invert: true,
      },
      {
        id: 'extraction',
        label: '正文抓取率',
        val: extRate != null ? `${extRate}%` : '—',
        subL: `成功 ${win.extractionOk} · 受限 ${win.extractionRestricted}`,
        subR: minExt != null ? `日最低 ${minExt}%` : '—',
        delta: extRate != null && extRatePrev != null ? extRate - extRatePrev : null,
        unit: 'pp' as const,
        spark: extSpark,
        accent: false,
        invert: false,
      },
      {
        id: 'refreshed',
        label: '评论二次刷新',
        val: String(win.refreshed),
        subL: `今日 ${todayRefreshed}`,
        subR: `日均 ${avgDailyRef}`,
        delta: pctDelta(win.refreshed, win.prevRefreshed),
        unit: '%' as const,
        spark: refSpark,
        accent: false,
        invert: false,
      },
    ]
  }, [series, todayPt, win, extRate, extRatePrev])

  const hasChartData = series.some((d) => d.promptTokens + d.completionTokens > 0 || d.newItems > 0)
  const maxRibTok = Math.max(1, ...series.map((d) => d.promptTokens + d.completionTokens)) * 1.14
  const avgRibTok = series.length
    ? series.reduce((sum, d) => sum + d.promptTokens + d.completionTokens, 0) / series.length
    : 0
  const maxRibNew = Math.max(1, ...series.map((d) => d.newItems)) * 1.25
  const peakRibIdx = useMemo(() => {
    let best = 0
    series.forEach((d, i) => {
      const cur = d.promptTokens + d.completionTokens
      const top = (series[best]?.promptTokens ?? 0) + (series[best]?.completionTokens ?? 0)
      if (cur > top) best = i
    })
    return best
  }, [series])
  const activeRibPt = hoverRibbonIdx != null ? series[hoverRibbonIdx] ?? null : series[series.length - 1] ?? null

  // Calendar Heatmap helpers (fixed 28-week UTC+8 span)
  const calMonths = useMemo(() => {
    const out: Array<string | null> = Array(28).fill(null)
    for (const d of s.calendar196d) {
      if (d.monthLabel && d.weekIndex >= 0 && d.weekIndex < 28) out[d.weekIndex] = d.monthLabel
    }
    return out
  }, [s.calendar196d])

  const activeCalDay: StatsCalendarDay | null = useMemo(() => {
    if (hoverCalDay) return hoverCalDay
    if (pinnedDayKey) return s.calendar196d.find((d) => d.date === pinnedDayKey) ?? null
    for (let i = s.calendar196d.length - 1; i >= 0; i--) {
      if (s.calendar196d[i].count > 0) return s.calendar196d[i]
    }
    return s.calendar196d[s.calendar196d.length - 1] ?? null
  }, [hoverCalDay, pinnedDayKey, s.calendar196d])

  const peakWhCell = useMemo(
    () => s.weekHourMatrix.reduce<StatsWeekHourCell | null>((b, c) => (c.items > (b?.items ?? -1) ? c : b), null),
    [s.weekHourMatrix],
  )
  const activeWhCell = hoverWhCell ?? (peakWhCell && peakWhCell.items > 0 ? peakWhCell : null)

  // Filtered sync runs (recentRuns covers full 30D window; pinnedDayKey filters across all loaded runs)
  const pinnedOutOfRunsRange = Boolean(
    pinnedDayKey && s.recentRunsOldestDate && pinnedDayKey < s.recentRunsOldestDate,
  )
  const filteredRuns = useMemo(
    () =>
      s.recentRuns.filter((r) => {
        if (statusFilter === 'ok' && r.status !== 'ok') return false
        if (statusFilter === 'issue' && r.status === 'ok') return false
        if (pinnedDayKey && toUtc8DateStr(r.started_at) !== pinnedDayKey) return false
        return true
      }),
    [s.recentRuns, statusFilter, pinnedDayKey],
  )
  const visibleRuns = showAllRuns ? filteredRuns : filteredRuns.slice(0, DEFAULT_RUN_ROWS)
  const maxRunTok = Math.max(1, ...filteredRuns.map((r) => r.prompt_tokens + r.completion_tokens))

  const maxCat = Math.max(1, ...win.categoryStats.map((c) => c.count))
  const spotlightCat = win.categoryStats.find((c) => c.id === hoverCatId) ?? win.categoryStats[0] ?? null

  // SVG chart dimensions
  const RW = 400
  const RH = 112
  const PL = 4
  const PR = 4
  const PT = 16
  const PH = 78
  const PW = RW - PL - PR

  const handleRangeChange = (next: StatsRangeKey) => {
    setRange(next)
    setHoverRibbonIdx(null)
    setHoverCatId(null)
  }

  const handlePinDay = (date: string) => {
    setPinnedDayKey((cur) => (cur === date ? null : date))
    setShowAllRuns(false)
  }

  return (
    <div className="shell-page">
      <SubpageMasthead backLabel="← 返回阅读" theme={prefs.theme} onToggleTheme={toggleTheme} />

      <div className="c2c-single">
        {/* Masthead with unified global [7D | 30D] window switcher */}
        <div className="st-mast">
          <div className="row-wrap" style={{ gap: 10 }}>
            <h1 className="st-title">数据统计</h1>
            <div className="st-seg" role="group" aria-label="统计时间范围">
              {(['7d', '30d'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  className={`st-seg-btn ${range === r ? 'active' : ''}`}
                  onClick={() => handleRangeChange(r)}
                >
                  {r.toUpperCase()}
                </button>
              ))}
            </div>
            <span className="tnum muted" style={{ fontSize: 11 }}>
              {rangeSpan}
            </span>
            <span className="st-tape-kv tnum" style={{ fontSize: 11.5 }}>
              <span className="muted">全站归档</span>
              <b>{s.totalItems.toLocaleString()}</b>
              <span className="muted">篇</span>
            </span>
            {win.runCount > 0 && (
              <span className={`st-pill ${winIssueCount === 0 ? 'ok' : 'partial'}`}>
                {winLabel} {win.runCount} 次 · {fmtPct(win.okRunCount, win.runCount)} 正常
              </span>
            )}
          </div>
          <div className="tnum muted" style={{ fontSize: 11 }}>
            最近同步：
            {s.lastRun ? (
              <time dateTime={s.lastRun.finished_at}>{formatDateTimeTz(s.lastRun.finished_at, false)}</time>
            ) : (
              '暂无运行记录'
            )}
          </div>
        </div>

        {/* 3-Column Balanced Single-Viewport Grid */}
        <div className="st-cols3">
          {/* COL 1: Core Sparkline Tiles + Token/Output Trend + Top Domains */}
          <div className="st-col">
            <section>
              <div className="st-sec">
                <span className="st-sec-t">01 · 核心指标脉搏 ({winLabel})</span>
                <span className="st-sec-m">
                  {prevShort} · {winLabel} 日走势
                </span>
              </div>
              <div className="st-tile-grid">
                {tiles.map((t) => {
                  const bad = t.delta != null && (t.invert ? t.delta > 15 : t.delta < -10)
                  const hi = t.delta != null && !bad && (t.invert ? t.delta < -10 : t.delta > 10)
                  const deltaStr =
                    t.delta == null ? null : `${t.delta >= 0 ? `+${t.delta}` : t.delta}${t.unit}`
                  return (
                    <div key={t.id} className="st-tile">
                      <div className="st-tile-top">
                        <span>{t.label}</span>
                        {deltaStr != null && (
                          <span className={`st-delta ${bad ? 'neg' : hi ? 'hi' : 'pos'}`}>{deltaStr}</span>
                        )}
                      </div>
                      <div className="st-tile-val-row">
                        <span className={`st-tile-val ${t.accent ? 'acc' : ''}`}>{t.val}</span>
                        <TileSpark values={t.spark} accent={t.accent} />
                      </div>
                      <div className="st-tile-sub">
                        <span>{t.subL}</span>
                        <span>{t.subR}</span>
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>

            <section>
              <div className="st-sec">
                <span className="st-sec-t">02 · Token 消耗与新增趋势 ({winLabel})</span>
                <span className="st-sec-m">{rangeSpan} · UTC+8</span>
              </div>
              {hasChartData && (
                <div className="st-legend">
                  <span className="st-legend-items">
                    <span className="st-leg">
                      <span className="st-leg-box in" />
                      柱(灰)=输入Token
                    </span>
                    <span className="st-leg">
                      <span className="st-leg-box out" />
                      柱(橙)=输出Token
                    </span>
                    <span className="st-leg">
                      <span className="st-leg-line" />
                      折线=新增篇数
                    </span>
                  </span>
                  {pinnedDayKey ? (
                    <button type="button" className="st-pill deep" onClick={() => setPinnedDayKey(null)}>
                      筛选 {pinnedDayKey.slice(5)} ✕
                    </button>
                  ) : (
                    <span>点击柱子筛右栏</span>
                  )}
                </div>
              )}
              {activeRibPt && hasChartData && (
                <div className="row-wrap tnum" style={{ justifyContent: 'space-between', fontSize: 10, marginTop: 3 }}>
                  <span>
                    <b>{activeRibPt.label}</b> · 输入 {fmtTok(activeRibPt.promptTokens)} + 输出{' '}
                    <b style={{ color: 'var(--accent)' }}>{fmtTok(activeRibPt.completionTokens)}</b> · 新增{' '}
                    <b>{activeRibPt.newItems} 篇</b>
                  </span>
                  <span className="muted">均耗 {fmtSec(activeRibPt.avgDurationMs)}</span>
                </div>
              )}
              {hasChartData ? (
                <svg
                  className="st-svg"
                  viewBox={`0 0 ${RW} ${RH}`}
                  style={{ marginTop: 3 }}
                  onMouseLeave={() => setHoverRibbonIdx(null)}
                >
                  {avgRibTok > 0 && (
                    <>
                      <line
                        x1={PL}
                        x2={RW - PR}
                        y1={PT + PH * (1 - avgRibTok / maxRibTok)}
                        y2={PT + PH * (1 - avgRibTok / maxRibTok)}
                        className="st-ref-l"
                      />
                      <text
                        x={RW - PR}
                        y={PT + PH * (1 - avgRibTok / maxRibTok) - 3}
                        textAnchor="end"
                        className="st-ax"
                      >
                        Token日均 {fmtTok(avgRibTok)}
                      </text>
                    </>
                  )}
                  {series.map((d, i) => {
                    const slot = PW / series.length
                    const bw = Math.max(4, Math.min(24, slot * 0.65))
                    const cx = PL + slot * (i + 0.5)
                    const x = cx - bw / 2
                    const yb = PT + PH
                    const pH = (d.promptTokens / maxRibTok) * PH
                    const cH = (d.completionTokens / maxRibTok) * PH
                    const tok = d.promptTokens + d.completionTokens
                    const isPin = pinnedDayKey === d.date
                    return (
                      <g
                        key={d.date}
                        style={{ cursor: 'pointer' }}
                        opacity={pinnedDayKey && !isPin ? 0.32 : hoverRibbonIdx == null || hoverRibbonIdx === i ? 1 : 0.45}
                        onMouseEnter={() => setHoverRibbonIdx(i)}
                        onClick={() => handlePinDay(d.date)}
                      >
                        <rect x={x} y={yb - pH} width={bw} height={pH} fill="var(--ink-3)" opacity="0.3" />
                        <rect x={x} y={yb - pH - cH} width={bw} height={cH} fill="var(--accent)" />
                        {i === peakRibIdx && tok > 0 && (
                          <text x={cx} y={Math.max(10, yb - pH - cH - 3)} textAnchor="middle" className="st-ann">
                            峰 {fmtTok(tok)}
                          </text>
                        )}
                      </g>
                    )
                  })}
                  {series.length > 1 && (
                    <>
                      <path
                        d={series
                          .map(
                            (d, i) =>
                              `${i === 0 ? 'M' : 'L'}${(PL + (PW / series.length) * (i + 0.5)).toFixed(1)},${(
                                PT +
                                PH * (1 - d.newItems / maxRibNew)
                              ).toFixed(1)}`,
                          )
                          .join(' ')}
                        fill="none"
                        stroke="var(--ink-2)"
                        strokeWidth="1.3"
                        opacity="0.78"
                        pointerEvents="none"
                      />
                      {series.map((d, i) => {
                        const cx = PL + (PW / series.length) * (i + 0.5)
                        const cy = PT + PH * (1 - d.newItems / maxRibNew)
                        const active = hoverRibbonIdx === i || (hoverRibbonIdx == null && i === series.length - 1)
                        return (
                          <circle
                            key={`pt-${d.date}`}
                            cx={cx}
                            cy={cy}
                            r={active ? 3 : 1.7}
                            fill={active ? 'var(--ink)' : 'var(--paper-flat)'}
                            stroke="var(--ink-2)"
                            strokeWidth="1.2"
                            pointerEvents="none"
                          />
                        )
                      })}
                    </>
                  )}
                  {series.map((d, i) => {
                    const step = series.length <= 7 ? 1 : Math.ceil(series.length / 5)
                    if (i % step !== 0 && i !== series.length - 1) return null
                    return (
                      <text key={d.date} x={PL + (PW / series.length) * (i + 0.5)} y={RH - 2} textAnchor="middle" className="st-ax">
                        {d.label}
                      </text>
                    )
                  })}
                </svg>
              ) : (
                <div className="st-empty-inline">暂无近 {winLabel} 同步趋势数据</div>
              )}
            </section>

            <section>
              <div className="st-sec">
                <span className="st-sec-t">03 · 热门来源网站 ({winLabel})</span>
                <span className="st-sec-m">篇数 · 正文抓取率</span>
              </div>
              {win.topDomains.length > 0 ? (
                <div className="st-dom-grid">
                  {win.topDomains.map((dom) => (
                    <div key={dom.domain} className="st-dom-chip">
                      <div className="st-dom-top">
                        <span className="ellipsis" style={{ fontWeight: 650, color: 'var(--ink)' }}>
                          {dom.domain}
                        </span>
                        <span style={{ color: dom.okRate < 50 ? 'var(--contra)' : 'var(--ink-3)', fontWeight: 700 }}>
                          抓正文 {dom.okRate}%
                        </span>
                      </div>
                      <div className="st-dom-top muted" style={{ fontSize: 9.5 }}>
                        <span>{dom.count} 篇</span>
                        <span>
                          均分 ▲{dom.avgScore} · {dom.avgComments}评
                        </span>
                      </div>
                      <div className={`st-dom-bar ${dom.okRate < 50 ? 'low' : ''}`}>
                        <span style={{ width: `${dom.okRate}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="st-empty-inline">暂无 {winLabel} 来源网站统计</div>
              )}
            </section>
          </div>

          {/* COL 2: Topic Ranking ([7D | 30D]) + Fixed 28-Week Unified Heatmap ([日历 | 时段]) */}
          <div className="st-col">
            <section>
              <div className="st-sec">
                <span className="st-sec-t">04 · 话题热度排行 ({winLabel})</span>
                <div className="row-wrap tnum" style={{ gap: 6, fontSize: 10 }}>
                  <Link to="/" search={{ type: 'show_hn' }} className="muted">
                    Show {win.showHn}
                  </Link>
                  <Link to="/" search={{ type: 'ask_hn' }} className="muted">
                    Ask {win.askHn}
                  </Link>
                  <Link to="/" search={{ type: 'deep' }} className="accent-link" style={{ fontWeight: 700 }}>
                    深读 {win.deepItems}
                  </Link>
                </div>
              </div>
              {win.categoryStats.length > 0 ? (
                <>
                  <div className="st-cat-bars" onMouseLeave={() => setHoverCatId(null)}>
                    <div className="st-cat-head">
                      <span>话题</span>
                      <span>占比</span>
                      <span style={{ textAlign: 'right' }}>篇数</span>
                      <span style={{ textAlign: 'center' }}>走势</span>
                      <span style={{ textAlign: 'right' }}>{range === '7d' ? '周环比' : '月环比'}</span>
                      <span style={{ textAlign: 'right' }}>均分</span>
                    </div>
                    {win.categoryStats.map((cat, idx) => {
                      const d = pctDelta(cat.count, cat.prevCount)
                      return (
                        <Link
                          key={cat.id}
                          to="/"
                          search={{ cat: cat.id }}
                          className="st-cat-item"
                          onMouseEnter={() => setHoverCatId(cat.id)}
                        >
                          <span className="st-cat-lbl">{cat.shortLabel}</span>
                          <div className="st-cat-track">
                            <div
                              className={`st-cat-fill ${idx < 2 ? 'top' : ''}`}
                              style={{ width: `${Math.round((cat.count / maxCat) * 100)}%` }}
                            />
                          </div>
                          <span className="tnum" style={{ textAlign: 'right', fontWeight: 750 }}>
                            {cat.count}
                          </span>
                          <CatSpark values={cat.dailyCounts} top={idx < 2} />
                          <span
                            className={`st-delta ${d == null ? 'dim' : d < 0 ? 'neg' : d > 12 ? 'hi' : 'pos'}`}
                            style={{ textAlign: 'right' }}
                          >
                            {d == null ? '—' : d >= 0 ? `+${d}%` : `${d}%`}
                          </span>
                          <span className="tnum muted" style={{ textAlign: 'right', fontSize: 10 }}>
                            ▲{cat.avgScore}
                          </span>
                        </Link>
                      )
                    })}
                  </div>
                  {spotlightCat?.topStoryTitle && (
                    <div className="st-spotlight">
                      <span className="ellipsis">
                        <b className="tnum" style={{ color: 'var(--accent)', marginRight: 5 }}>
                          [{spotlightCat.shortLabel} · 深{spotlightCat.deepCount}]
                        </b>
                        {spotlightCat.topStoryTitle}
                      </span>
                      <span className="tnum" style={{ fontWeight: 750, flexShrink: 0 }}>
                        ▲{spotlightCat.topStoryScore}
                      </span>
                    </div>
                  )}
                </>
              ) : (
                <div className="st-empty-inline">暂无 {winLabel} 话题归档数据</div>
              )}
            </section>

            {/* Fixed 28-Week Heatmap Slot with [日历 | 时段] Switch (both share exact same 28-week UTC+8 range) */}
            <section>
              <div className="st-sec">
                <span className="st-sec-t">
                  05 · {heatmapMode === 'calendar' ? '归档热力 (近 28 周)' : '归档时段 (近 28 周 · UTC+8)'}
                </span>
                <div className="st-seg">
                  <button
                    type="button"
                    className={`st-seg-btn ${heatmapMode === 'calendar' ? 'active' : ''}`}
                    onClick={() => setHeatmapMode('calendar')}
                  >
                    日历
                  </button>
                  <button
                    type="button"
                    className={`st-seg-btn ${heatmapMode === 'weekhour' ? 'active' : ''}`}
                    onClick={() => setHeatmapMode('weekhour')}
                  >
                    时段
                  </button>
                </div>
              </div>

              {heatmapMode === 'calendar' ? (
                <div className="st-hm-shell">
                  <div className="st-hm-months">
                    <span />
                    {calMonths.map((m, idx) => (
                      <span key={idx} style={{ whiteSpace: 'nowrap', overflow: 'visible' }}>
                        {m ?? ''}
                      </span>
                    ))}
                  </div>
                  <div className="st-hm-body">
                    <div className="st-hm-ydays">
                      <span>一</span>
                      <span />
                      <span>三</span>
                      <span />
                      <span>五</span>
                      <span />
                      <span>日</span>
                    </div>
                    <div className="st-hm-grid28" onMouseLeave={() => setHoverCalDay(null)}>
                      {s.calendar196d.map((day) => (
                        <button
                          key={day.date}
                          type="button"
                          className={`st-hm-px ${day.level > 0 ? `l${day.level}` : ''} ${pinnedDayKey === day.date ? 'pinned' : ''}`}
                          aria-label={`${day.date}: ${day.count} 篇`}
                          onMouseEnter={() => setHoverCalDay(day)}
                          onClick={() => handlePinDay(day.date)}
                        />
                      ))}
                    </div>
                  </div>
                  <div className="st-hm-foot">
                    <span>
                      {s.recentRunsOldestDate
                        ? `点击 ${s.recentRunsOldestDate.slice(5)} 起日期格筛右栏流水`
                        : '点击日期格查看当日摘要'}
                    </span>
                    <span className="st-hm-legend">
                      少
                      <span className="st-hm-legend-sq" />
                      <span className="st-hm-legend-sq l1" />
                      <span className="st-hm-legend-sq l2" />
                      <span className="st-hm-legend-sq l3" />
                      <span className="st-hm-legend-sq l4" />多
                    </span>
                  </div>
                  {activeCalDay && (
                    <div className="st-spotlight" style={{ marginTop: 1, padding: '4px 6px', fontSize: 10.5 }}>
                      <span className="ellipsis">
                        <b className="tnum" style={{ color: 'var(--accent)', marginRight: 5 }}>
                          {activeCalDay.date} · +{activeCalDay.count}篇
                        </b>
                        {activeCalDay.topStoryTitle ?? '当日暂无归档热帖'}
                      </span>
                      {activeCalDay.tokens > 0 && (
                        <span className="tnum muted" style={{ flexShrink: 0 }}>
                          {fmtTok(activeCalDay.tokens)}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="st-hm-shell">
                  <div className="st-hm-body">
                    <div className="st-hm-ydays">
                      {WEEKDAYS.map((w) => (
                        <span key={w}>{w}</span>
                      ))}
                    </div>
                    <div className="st-hm-grid24" onMouseLeave={() => setHoverWhCell(null)}>
                      {s.weekHourMatrix.map((cell) => (
                        <button
                          key={`${cell.weekday}-${cell.hour}`}
                          type="button"
                          className={`st-hm-px ${cell.level > 0 ? `l${cell.level}` : ''}`}
                          aria-label={`周${WEEKDAYS[cell.weekday]} ${cell.hour}点: ${cell.items} 篇`}
                          onMouseEnter={() => setHoverWhCell(cell)}
                        />
                      ))}
                    </div>
                  </div>
                  <div className="st-hm-xhrs">
                    <span />
                    <span>00h</span>
                    <span>04h</span>
                    <span>08h</span>
                    <span>12h</span>
                    <span>16h</span>
                    <span>20h</span>
                  </div>
                  <div className="st-hm-foot">
                    <span>
                      {activeWhCell ? (
                        <>
                          <b style={{ color: 'var(--ink)' }}>
                            周{WEEKDAYS[activeWhCell.weekday]} {String(activeWhCell.hour).padStart(2, '0')}:00
                          </b>{' '}
                          · <b style={{ color: 'var(--accent)' }}>{activeWhCell.items} 篇</b> · 均分 ▲{activeWhCell.avgScore}
                        </>
                      ) : (
                        '暂无近 28 周时段分布数据'
                      )}
                    </span>
                    <span className="st-hm-legend">
                      少
                      <span className="st-hm-legend-sq" />
                      <span className="st-hm-legend-sq l1" />
                      <span className="st-hm-legend-sq l2" />
                      <span className="st-hm-legend-sq l3" />
                      <span className="st-hm-legend-sq l4" />多
                    </span>
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* COL 3 (Single Table): Live Sync Runs Log (covers full 30D clickable range) */}
          <div className="st-col">
            <section>
              <div className="st-sec">
                <div className="row-wrap" style={{ gap: 6 }}>
                  <span className="st-sec-t">
                    06 · 同步流水 (
                    {pinnedDayKey || statusFilter !== 'all'
                      ? `${filteredRuns.length}/${s.recentRuns.length}`
                      : `近 ${s.recentRuns.length} 次`}
                    )
                  </span>
                  {pinnedDayKey && (
                    <button type="button" className="st-pill deep" onClick={() => setPinnedDayKey(null)}>
                      {pinnedDayKey.slice(5)} ✕
                    </button>
                  )}
                </div>
                <div className="st-seg">
                  {(
                    [
                      ['all', '全'],
                      ['ok', 'OK'],
                      ['issue', '异'],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      className={`st-seg-btn ${statusFilter === k ? 'active' : ''}`}
                      onClick={() => {
                        setStatusFilter(k)
                        setShowAllRuns(false)
                      }}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              {!filteredRuns.length ? (
                <div className="empty-state" style={{ padding: '24px 8px' }}>
                  {pinnedOutOfRunsRange && pinnedDayKey && s.recentRunsOldestDate
                    ? `同步流水仅保留近 30 日（最早至 ${s.recentRunsOldestDate.slice(5)}），${pinnedDayKey.slice(5)} 无流水明细。`
                    : s.recentRuns.length
                      ? '当前筛选条件下暂无流水记录。'
                      : '尚未收到采集器任务记录。'}
                  {(pinnedDayKey || statusFilter !== 'all') && (
                    <div className="empty-actions">
                      <button
                        type="button"
                        className="act-btn"
                        onClick={() => {
                          setPinnedDayKey(null)
                          setStatusFilter('all')
                        }}
                      >
                        重置筛选
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <table className="st-tbl">
                    <thead>
                      <tr>
                        <th>时间 (UTC+8)</th>
                        <th>状态</th>
                        <th className="r">耗时</th>
                        <th className="r">新/刷</th>
                        <th className="r">Tokens</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleRuns.map((run) => {
                        const tok = run.prompt_tokens + run.completion_tokens
                        const isSlow = avgRunDur > 0 && run.duration_ms > avgRunDur * 1.35
                        const isOpen = expandedRunId === run.id
                        return (
                          <Fragment key={run.id}>
                            <tr
                              className={`clickable ${isOpen ? 'active-row' : ''}`}
                              onClick={() => setExpandedRunId(isOpen ? null : run.id)}
                            >
                              <td>
                                <span className="muted" style={{ marginRight: 3 }}>
                                  {isOpen ? '▾' : '▸'}
                                </span>
                                {fmtShortDateTimeUtc8(run.started_at)}
                              </td>
                              <td>
                                <span className={`st-pill ${run.status}`}>
                                  {run.status === 'ok' ? 'OK' : run.status === 'partial' ? '部分' : '失败'}
                                </span>
                              </td>
                              <td className="r" style={{ color: isSlow ? 'var(--contra)' : undefined }}>
                                {fmtSec(run.duration_ms)}
                              </td>
                              <td className="r">
                                <b>+{run.new_summarized}</b>
                                <span className="muted">/{run.comments_refreshed}</span>
                              </td>
                              <td className="r">
                                <div className="st-bar-cell">
                                  <span
                                    className="st-bar-bg"
                                    style={{ width: `${Math.round((tok / maxRunTok) * 100)}%` }}
                                  />
                                  <span className="st-bar-fg">{fmtTok(tok)}</span>
                                </div>
                              </td>
                            </tr>
                            {isOpen && (
                              <tr>
                                <td colSpan={5} className="st-exp-td">
                                  <div
                                    className="tnum muted"
                                    style={{ fontSize: 10, marginBottom: run.error_summary ? 4 : 0 }}
                                  >
                                    #{run.id} · 发现 {run.discovered_count} → 新增 {run.new_summarized} · 刷新{' '}
                                    {run.comments_refreshed} · 热度 {run.metrics_updated} · 抓取 {run.extraction_ok}/
                                    {run.extraction_restricted} · {run.llm_calls} calls ({fmtTok(run.prompt_tokens)}/
                                    {fmtTok(run.completion_tokens)})
                                  </div>
                                  {run.error_summary && (
                                    <div className="warn-inline" style={{ padding: '4px 7px', fontSize: 11 }}>
                                      {run.error_summary}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        )
                      })}
                    </tbody>
                  </table>
                  {filteredRuns.length > DEFAULT_RUN_ROWS && (
                    <button
                      type="button"
                      className="st-tbl-more"
                      onClick={() => setShowAllRuns((v) => !v)}
                    >
                      {showAllRuns
                        ? `收起至前 ${DEFAULT_RUN_ROWS} 条`
                        : `展开全部 ${filteredRuns.length} 条（当前显示前 ${DEFAULT_RUN_ROWS} 条）`}
                    </button>
                  )}
                </>
              )}
            </section>
          </div>
        </div>
      </div>
    </div>
  )
}
