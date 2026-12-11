import { createFileRoute } from '@tanstack/react-router'
import { SubpageMasthead } from '~/components/Masthead'
import { useReaderState } from '~/lib/local-state'
import { fetchStatsSummary } from '~/lib/server-fns'
import { formatDateTime } from '~/lib/time'

export const Route = createFileRoute('/stats')({
  loader: () => fetchStatsSummary(),
  head: () => ({ meta: [{ title: '同步与成本监控 — HN 深度电讯' }] }),
  component: StatsPage,
})

function StatsPage() {
  const s = Route.useLoaderData()
  const { prefs, updatePrefs } = useReaderState()
  const total7d = s.extractionOk7d + s.extractionRestricted7d
  const rate = total7d > 0 ? `${Math.round((s.extractionOk7d / total7d) * 100)}%` : '—'

  const cards = [
    { k: '站内总归档', v: String(s.totalItems), sub: `近 24h +${s.items24h} · 近 7d +${s.items7d}` },
    { k: '7 日正文抓取率', v: rate, sub: `成功 ${s.extractionOk7d} · 受限降级 ${s.extractionRestricted7d}` },
    { k: '近 24h LLM 调用', v: String(s.llmCalls24h), sub: `${(s.promptTokens24h / 1000).toFixed(1)}k in / ${(s.completionTokens24h / 1000).toFixed(1)}k out` },
    { k: '估算费用 (USD)', v: `$${s.cost30dUsd.toFixed(4)}`, sub: `24h $${s.cost24hUsd.toFixed(4)} · 7d $${s.cost7dUsd.toFixed(4)}` },
  ]

  return (
    <div className="shell-page">
      <SubpageMasthead
        backLabel="← 返回阅读"
        theme={prefs.theme}
        onToggleTheme={() => updatePrefs({ theme: prefs.theme === 'dark' ? 'light' : 'dark' })}
        rightExtra={
          <>
            <a href="/feed.xml" target="_blank" rel="noopener noreferrer" className="nav-btn">Atom</a>
            <a href="/feed.json" target="_blank" rel="noopener noreferrer" className="nav-btn">JSON Feed</a>
          </>
        }
      />

      <div className="c2c-single">
        <div className="stats-head">
          <div>
            <div className="tnum muted" style={{ fontSize: '11px', marginBottom: '4px' }}>
              PIPELINE OBSERVABILITY · CLOUDFLARE D1 + GITHUB ACTIONS
            </div>
            <h1 className="sheet-h1">同步状态与 LLM 成本监控</h1>
          </div>
          <div className="tnum muted" style={{ fontSize: '11.5px' }}>
            最近同步：{s.lastRun ? formatDateTime(s.lastRun.finished_at) : '暂无运行记录'}
          </div>
        </div>

        <div className="stats-grid">
          {cards.map((c) => (
            <div key={c.k} className="stat-cell">
              <div className="stat-k">{c.k}</div>
              <div className="stat-v">{c.v}</div>
              <div className="stat-sub">{c.sub}</div>
            </div>
          ))}
        </div>

        <div className="runs-table-wrap">
          <div className="sec-bar"><span>最近 20 次同步任务记录</span><span>{s.recentRuns.length} 条</span></div>
          {!s.recentRuns.length ? (
            <div className="empty-state">尚未收到采集器任务记录。</div>
          ) : (
            <table className="runs-table">
              <thead>
                <tr>
                  <th>开始时间 (CST)</th><th>状态</th><th>耗时</th><th>发现</th><th>新增</th>
                  <th>二次刷新</th><th>热度更新</th><th>抓取 OK/限</th><th>LLM</th><th>费用</th><th>模型</th>
                </tr>
              </thead>
              <tbody>
                {s.recentRuns.map((run) => (
                  <tr key={run.id} title={run.error_summary ?? undefined}>
                    <td>{formatDateTime(run.started_at)}</td>
                    <td><span className={`status-pill ${run.status}`}>{run.status}</span></td>
                    <td>{(run.duration_ms / 1000).toFixed(1)}s</td>
                    <td>{run.discovered_count}</td><td>{run.new_summarized}</td><td>{run.comments_refreshed}</td>
                    <td>{run.metrics_updated}</td><td>{run.extraction_ok}/{run.extraction_restricted}</td>
                    <td>{run.llm_calls}</td><td>${run.estimated_cost_usd.toFixed(4)}</td>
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
