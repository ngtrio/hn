import { createFileRoute } from '@tanstack/react-router'
import { SubpageMasthead } from '~/components/Masthead'
import { Time } from '~/components/Time'
import { useReaderState } from '~/lib/local-state'
import { fetchStatsSummary } from '~/lib/server-fns'

export const Route = createFileRoute('/stats')({
  loader: () => fetchStatsSummary(),
  head: () => ({ meta: [{ title: '同步与 Token 监控 — HN 深度电讯' }] }),
  component: StatsPage,
})

const fmtTok = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : `${(n / 1000).toFixed(1)}k`)

function StatsPage() {
  const s = Route.useLoaderData()
  const { prefs, updatePrefs } = useReaderState()
  const total7d = s.extractionOk7d + s.extractionRestricted7d
  const rate = total7d > 0 ? `${Math.round((s.extractionOk7d / total7d) * 100)}%` : '—'

  const cards = [
    { k: '站内总归档', v: String(s.totalItems), sub: `近 24h +${s.items24h} · 近 7d +${s.items7d}` },
    { k: '7 日正文抓取率', v: rate, sub: `成功 ${s.extractionOk7d} · 受限降级 ${s.extractionRestricted7d}` },
    { k: '近 24h LLM 调用', v: String(s.llmCalls24h), sub: `${fmtTok(s.promptTokens24h)} in / ${fmtTok(s.completionTokens24h)} out` },
    { k: '30 日 Token 消耗', v: fmtTok(s.tokens30d), sub: `24h ${fmtTok(s.tokens24h)} · 7d ${fmtTok(s.tokens7d)}` },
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
            <h1 className="sheet-h1">同步状态与 Token 监控</h1>
          </div>
          <div className="tnum muted" style={{ fontSize: '11.5px' }}>
            最近同步：{s.lastRun ? <Time iso={s.lastRun.finished_at} mode="rfc3339" /> : '暂无运行记录'}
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
                  <th>开始时间</th><th>状态</th><th>耗时</th><th>发现</th><th>新增</th>
                  <th>二次刷新</th><th>热度更新</th><th>抓取 OK/限</th><th>LLM</th><th>Tokens (in/out)</th><th>模型</th>
                </tr>
              </thead>
              <tbody>
                {s.recentRuns.map((run) => (
                  <tr key={run.id} title={run.error_summary ?? undefined}>
                    <td><Time iso={run.started_at} mode="rfc3339" /></td>
                    <td><span className={`status-pill ${run.status}`}>{run.status}</span></td>
                    <td>{(run.duration_ms / 1000).toFixed(1)}s</td>
                    <td>{run.discovered_count}</td><td>{run.new_summarized}</td><td>{run.comments_refreshed}</td>
                    <td>{run.metrics_updated}</td><td>{run.extraction_ok}/{run.extraction_restricted}</td>
                    <td>{run.llm_calls}</td><td>{fmtTok(run.prompt_tokens)} / {fmtTok(run.completion_tokens)}</td>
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
