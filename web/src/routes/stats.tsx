import { Link, createFileRoute } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { loadPrefs, savePrefs, type ReaderPrefs } from '~/lib/local-state'
import { fetchStatsSummary } from '~/lib/server-fns'
import { formatDateTime } from '~/lib/time'

export const Route = createFileRoute('/stats')({
  loader: async () => fetchStatsSummary(),
  head: () => ({
    meta: [{ title: '同步与成本监控 — HN 深度电讯' }],
  }),
  component: StatsPage,
})

function StatsPage() {
  const stats = Route.useLoaderData()
  const [prefs, setPrefs] = useState<ReaderPrefs>({
    theme: 'light',
    wireDensity: 'rich',
    hideRead: false,
  })

  useEffect(() => {
    const p = loadPrefs()
    setPrefs(p)
    document.documentElement.setAttribute('data-theme', p.theme)
  }, [])

  const handleToggleTheme = () => {
    const next: ReaderPrefs = {
      ...prefs,
      theme: prefs.theme === 'dark' ? 'light' : 'dark',
    }
    setPrefs(next)
    savePrefs(next)
  }

  const total7dExtract = stats.extractionOk7d + stats.extractionRestricted7d
  const extractRate =
    total7dExtract > 0 ? Math.round((stats.extractionOk7d / total7dExtract) * 100) : 0

  return (
    <div className="shell-page">
      <header className="mast-bar">
        <div className="mast-inner">
          <div className="mast-left">
            <Link to="/" className="brand-lockup">
              <span className="brand-dot" />
              <span>HN 深度电讯</span>
            </Link>
            <Link to="/" className="nav-btn">
              ← 返回阅读
            </Link>
          </div>
          <div className="mast-right">
            <a href="/feed.xml" target="_blank" rel="noopener noreferrer" className="nav-btn">
              Atom
            </a>
            <a href="/feed.json" target="_blank" rel="noopener noreferrer" className="nav-btn">
              JSON Feed
            </a>
            <button type="button" className="nav-btn" onClick={handleToggleTheme}>
              {prefs.theme === 'dark' ? '日间' : '深色'}
            </button>
          </div>
        </div>
      </header>

      <div className="c2c-single">
        <div className="stats-head">
          <div>
            <div className="tnum muted" style={{ fontSize: '11px', marginBottom: '4px' }}>
              PIPELINE OBSERVABILITY · CLOUDFLARE D1 + GITHUB ACTIONS
            </div>
            <h1 className="sheet-h1">同步状态与 LLM 成本监控</h1>
          </div>
          <div className="tnum muted" style={{ fontSize: '11.5px' }}>
            最近同步：{stats.lastRun ? formatDateTime(stats.lastRun.finished_at) : '暂无运行记录'}
          </div>
        </div>

        <div className="stats-grid">
          <div className="stat-cell">
            <div className="stat-k">站内总归档</div>
            <div className="stat-v">{stats.totalItems}</div>
            <div className="stat-sub">
              近 24h +{stats.items24h} · 近 7d +{stats.items7d}
            </div>
          </div>

          <div className="stat-cell">
            <div className="stat-k">7 日正文抓取率</div>
            <div className="stat-v">{total7dExtract > 0 ? `${extractRate}%` : '—'}</div>
            <div className="stat-sub">
              成功 {stats.extractionOk7d} · 受限降级 {stats.extractionRestricted7d}
            </div>
          </div>

          <div className="stat-cell">
            <div className="stat-k">近 24h LLM 调用</div>
            <div className="stat-v">{stats.llmCalls24h}</div>
            <div className="stat-sub">
              {(stats.promptTokens24h / 1000).toFixed(1)}k in /{' '}
              {(stats.completionTokens24h / 1000).toFixed(1)}k out
            </div>
          </div>

          <div className="stat-cell">
            <div className="stat-k">估算费用 (USD)</div>
            <div className="stat-v">${stats.cost30dUsd.toFixed(4)}</div>
            <div className="stat-sub">
              24h ${stats.cost24hUsd.toFixed(4)} · 7d ${stats.cost7dUsd.toFixed(4)}
            </div>
          </div>
        </div>

        <div className="runs-table-wrap">
          <div className="sec-bar">
            <span>最近 20 次同步任务记录</span>
            <span>{stats.recentRuns.length} 条</span>
          </div>

          {stats.recentRuns.length === 0 ? (
            <div className="empty-state">尚未收到采集器任务记录。</div>
          ) : (
            <table className="runs-table">
              <thead>
                <tr>
                  <th>开始时间 (CST)</th>
                  <th>状态</th>
                  <th>耗时</th>
                  <th>发现</th>
                  <th>新增</th>
                  <th>二次刷新</th>
                  <th>热度更新</th>
                  <th>抓取 OK/限</th>
                  <th>LLM</th>
                  <th>费用</th>
                  <th>模型</th>
                </tr>
              </thead>
              <tbody>
                {stats.recentRuns.map((run) => (
                  <tr key={run.id} title={run.error_summary ?? undefined}>
                    <td>{formatDateTime(run.started_at)}</td>
                    <td>
                      <span className={`status-pill ${run.status}`}>{run.status}</span>
                    </td>
                    <td>{(run.duration_ms / 1000).toFixed(1)}s</td>
                    <td>{run.discovered_count}</td>
                    <td>{run.new_summarized}</td>
                    <td>{run.comments_refreshed}</td>
                    <td>{run.metrics_updated}</td>
                    <td>
                      {run.extraction_ok}/{run.extraction_restricted}
                    </td>
                    <td>{run.llm_calls}</td>
                    <td>${run.estimated_cost_usd.toFixed(4)}</td>
                    <td className="muted">{run.model_name || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  )
}
