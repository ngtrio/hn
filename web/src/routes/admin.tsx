import { Link, createFileRoute } from '@tanstack/react-router'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { SubpageMasthead } from '~/components/Masthead'
import { Time } from '~/components/Time'
import { useAdminToken, useReaderState } from '~/lib/local-state'
import {
  DEFAULT_COLLECTOR_SETTINGS,
  type AdminItemSummary,
  type AdminOverviewResponse,
  type CollectorSettings,
  type ManualJobRecord,
} from '~/lib/types'

export const Route = createFileRoute('/admin')({
  head: () => ({
    meta: [
      { title: '深读与采集控制台 — HN 深度电讯' },
      { name: 'robots', content: 'noindex, nofollow' },
    ],
  }),
  component: AdminPage,
})

const SETTING_FIELDS: Array<{
  key: keyof CollectorSettings
  label: string
  hint: string
  step?: string
}> = [
  { key: 'story_min_points', label: 'Story / Poll 入榜分数线', hint: '普通文章最低 HN 点赞数（默认 100）' },
  { key: 'show_hn_min_points', label: 'Show HN 入榜分数线', hint: 'Show HN 最低点赞数（默认 50）' },
  { key: 'ask_hn_min_points', label: 'Ask HN 入榜分数线', hint: 'Ask HN 最低点赞数（默认 50）' },
  { key: 'lookback_hours', label: '回溯时间窗口（小时）', hint: '扫描最近多少小时内的候选贴（默认 48）' },
  { key: 'refresh_min_new_comments', label: '精选刷新新增门槛（条）', hint: '新增评论满多少条重跑精选观点（默认 30）' },
  { key: 'refresh_min_interval_hours', label: '精选刷新最小间隔（小时）', hint: '距上次刷新至少间隔小时数（默认 2）', step: '0.5' },
  { key: 'max_items_per_run', label: '单次最大处理篇数', hint: '单轮常规同步最多调用 LLM 的条目数（默认 20）' },
]

const JOB_STATUS_LABELS: Record<ManualJobRecord['status'], string> = {
  queued: '排队中',
  running: '执行中',
  done: '已完成',
  error: '失败',
}

function deepActionLabel(item: AdminItemSummary, busy: boolean): string {
  if (busy) return '队列/执行中…'
  if (item.full_comments_count <= 0) return '加入深读'
  const delta = Math.max(0, item.num_comments - item.full_comments_count)
  return delta > 0 ? `更新深读 (+${delta})` : '刷新深读'
}

function AdminPage() {
  const { prefs, toggleTheme } = useReaderState()
  const [adminToken, setAdminToken] = useAdminToken()

  const [tokenInput, setTokenInput] = useState('')
  const [authLoading, setAuthLoading] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)

  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null)
  const [loadingOverview, setLoadingOverview] = useState(false)

  const [targetInput, setTargetInput] = useState('')
  const [triggeringTarget, setTriggeringTarget] = useState<string | null>(null)
  const [triggerError, setTriggerError] = useState<string | null>(null)
  const [triggerNotice, setTriggerNotice] = useState<string | null>(null)

  const [checkingTracked, setCheckingTracked] = useState(false)
  const [trackedMsg, setTrackedMsg] = useState<string | null>(null)

  const [settingsForm, setSettingsForm] = useState<CollectorSettings>(DEFAULT_COLLECTOR_SETTINGS)
  const [settingsDirty, setSettingsDirty] = useState(false)
  const [savingSettings, setSavingSettings] = useState(false)
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null)

  const loadOverview = useCallback(
    async (tok: string, opts?: { syncForm?: boolean }) => {
      setLoadingOverview(true)
      try {
        const res = await fetch('/api/admin/overview', {
          headers: { Authorization: `Bearer ${tok}` },
        })
        if (res.status === 401 || res.status === 503) {
          const payload = (await res.json().catch(() => ({}))) as { error?: string }
          if (res.status === 401) {
            setAdminToken(null)
            setOverview(null)
            setAuthError('管理口令无效，请重新输入。')
          } else {
            setAuthError(payload.error || '服务端尚未配置 ADMIN_TOKEN Secret。')
          }
          return false
        }
        if (!res.ok) {
          setAuthError(`加载管理台失败 (HTTP ${res.status})`)
          return false
        }
        const data = (await res.json()) as AdminOverviewResponse
        setOverview(data)
        if (opts?.syncForm || !settingsDirty) {
          setSettingsForm(data.settings)
        }
        setAuthError(null)
        return true
      } catch (err) {
        setAuthError(`网络请求异常: ${err instanceof Error ? err.message : String(err)}`)
        return false
      } finally {
        setLoadingOverview(false)
      }
    },
    [setAdminToken, settingsDirty],
  )

  useEffect(() => {
    if (adminToken) {
      void loadOverview(adminToken, { syncForm: true })
    } else {
      setOverview(null)
    }
  }, [adminToken])

  // Auto-poll overview while any job is queued or running
  const hasActiveJobs = Boolean(overview?.jobs.some((j) => j.status === 'queued' || j.status === 'running'))
  useEffect(() => {
    if (!adminToken || !hasActiveJobs) return
    const timer = window.setInterval(() => {
      void loadOverview(adminToken)
    }, 3500)
    return () => window.clearInterval(timer)
  }, [adminToken, hasActiveJobs, loadOverview])

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault()
    const clean = tokenInput.trim()
    if (!clean || authLoading) return
    setAuthLoading(true)
    setAuthError(null)
    const ok = await loadOverview(clean, { syncForm: true })
    if (ok) {
      setAdminToken(clean)
      setTokenInput('')
    }
    setAuthLoading(false)
  }

  const triggerJob = async (payload: { type: 'full_comments' | 'sync_now'; target?: string }) => {
    if (!adminToken || triggeringTarget) return
    const key = payload.type === 'sync_now' ? 'sync_now' : payload.target || 'input'
    setTriggeringTarget(key)
    setTriggerError(null)
    setTriggerNotice(null)
    try {
      const res = await fetch('/api/admin/trigger', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      })
      const body = (await res.json().catch(() => ({}))) as {
        job?: ManualJobRecord
        deduplicated?: boolean
        error?: string
      }
      if (!res.ok) {
        setTriggerError(body.error || `触发失败 (HTTP ${res.status})`)
        await loadOverview(adminToken)
        return
      }
      if (payload.type === 'full_comments' && payload.target === targetInput.trim()) {
        setTargetInput('')
      }
      setTriggerNotice(
        body.deduplicated
          ? `任务 #${body.job?.id} 已在队列或执行中，无需重复提交。`
          : payload.type === 'sync_now'
            ? `已触发常规增量同步（任务 #${body.job?.id}）。`
            : `已下发深读完整评论任务 #${body.job?.id}（HN ${body.job?.external_id}，已有译文将自动增量复用）。`,
      )
      await loadOverview(adminToken)
    } catch (err) {
      setTriggerError(`请求失败: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setTriggeringTarget(null)
    }
  }

  const handleCheckTracked = async () => {
    if (!adminToken || checkingTracked) return
    setCheckingTracked(true)
    setTrackedMsg(null)
    try {
      const res = await fetch('/api/admin/refresh-tracked', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      })
      const data = (await res.json().catch(() => ({}))) as {
        checked?: number
        updated?: number
        withNewComments?: number
        trackedItems?: AdminItemSummary[]
        error?: string
      }
      if (!res.ok) {
        setTrackedMsg(data.error || `检测失败 (HTTP ${res.status})`)
        return
      }
      if (data.trackedItems) {
        setOverview((prev) => (prev ? { ...prev, trackedItems: data.trackedItems ?? prev.trackedItems } : prev))
      }
      setTrackedMsg(
        `已检测 ${data.checked ?? 0} 篇深读文章：更新 ${data.updated ?? 0} 篇最新热度，其中 ${data.withNewComments ?? 0} 篇有新评论可补抓。`,
      )
    } catch (err) {
      setTrackedMsg(`检测异常: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setCheckingTracked(false)
    }
  }

  const handleSubmitTarget = (e: FormEvent) => {
    e.preventDefault()
    if (!targetInput.trim()) return
    void triggerJob({ type: 'full_comments', target: targetInput.trim() })
  }

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault()
    if (!adminToken || savingSettings) return
    setSavingSettings(true)
    setSettingsMsg(null)
    try {
      const res = await fetch('/api/admin/settings', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(settingsForm),
      })
      const data = (await res.json().catch(() => ({}))) as { settings?: CollectorSettings; error?: string }
      if (!res.ok || !data.settings) {
        setSettingsMsg(data.error || `保存失败 (HTTP ${res.status})`)
        return
      }
      setSettingsForm(data.settings)
      setSettingsDirty(false)
      setSettingsMsg('策略已保存，下一次采集运行立即生效。')
    } catch (err) {
      setSettingsMsg(`保存异常: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSavingSettings(false)
    }
  }

  const handleResetDefaults = () => {
    setSettingsForm(DEFAULT_COLLECTOR_SETTINGS)
    setSettingsDirty(true)
    setSettingsMsg('已填充默认值，点击「保存策略配置」生效。')
  }

  const activeItemIds = new Set(
    (overview?.jobs ?? [])
      .filter((j) => (j.status === 'queued' || j.status === 'running') && j.item_id)
      .map((j) => j.item_id as string),
  )
  const trackedItems = overview?.trackedItems ?? []
  const trackedWithNew = trackedItems.filter((it) => it.num_comments > it.full_comments_count).length

  return (
    <div className="shell-page">
      <SubpageMasthead backLabel="← 返回阅读" theme={prefs.theme} onToggleTheme={toggleTheme} showStatsLink />

      <div className="c2c-single">
        {!adminToken || !overview ? (
          <div className="admin-login-wrap">
            <form className="admin-login-box" onSubmit={(e) => void handleLogin(e)}>
              <div className="sec-bar">
                <span>管理控制台鉴权</span>
                <span>ADMIN_TOKEN</span>
              </div>
              <h1 className="sheet-h1">输入管理口令</h1>
              <p className="admin-hint">
                验证通过后口令仅保存在当前浏览器本地，同时自动在文章阅读页解锁静默「开启深读 / 更新深读」按钮。
              </p>
              <div className="admin-input-row">
                <input
                  type="password"
                  className="admin-input"
                  placeholder="请输入 ADMIN_TOKEN"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  autoFocus
                />
                <button type="submit" className="act-primary" disabled={authLoading || !tokenInput.trim()}>
                  {authLoading ? '验证中…' : '进入管理台'}
                </button>
              </div>
              {authError && <div className="warn-inline" style={{ marginTop: 12 }}>{authError}</div>}
            </form>
          </div>
        ) : (
          <>
            <div className="stats-head">
              <div>
                <div className="row-wrap" style={{ marginBottom: 6 }}>
                  <span className={`status-pill ${overview.dispatchConfigured ? 'ok' : 'partial'}`}>
                    {overview.dispatchConfigured
                      ? `GitHub 即时触发已就绪 · ${overview.githubRepo}`
                      : '未配置 GITHUB_DISPATCH_TOKEN'}
                  </span>
                  <span className="muted tnum" style={{ fontSize: 'var(--fs-xs)' }}>
                    Workflow: {overview.githubWorkflow}
                  </span>
                </div>
                <h1 className="sheet-h1">深读追踪与采集控制台</h1>
              </div>

              <div className="row-wrap">
                <button
                  type="button"
                  className="act-btn"
                  disabled={Boolean(triggeringTarget)}
                  onClick={() => void triggerJob({ type: 'sync_now' })}
                >
                  {triggeringTarget === 'sync_now' ? '触发中…' : '立即触发常规同步'}
                </button>
                <button
                  type="button"
                  className="act-btn"
                  disabled={loadingOverview}
                  onClick={() => void loadOverview(adminToken)}
                >
                  {loadingOverview ? '刷新中…' : '刷新列表'}
                </button>
                <button
                  type="button"
                  className="act-btn"
                  onClick={() => {
                    setAdminToken(null)
                    setOverview(null)
                  }}
                >
                  退出管理
                </button>
              </div>
            </div>

            <section className="band-section">
              <div className="sec-bar">
                <span>指定单篇加入深读（翻译 HN 完整评论）</span>
                <span>不受分数与 48h 限制 · 重复更新自动增量补译</span>
              </div>
              <form className="admin-input-row" onSubmit={handleSubmitTarget}>
                <input
                  type="text"
                  className="admin-input"
                  placeholder="粘贴 HN 讨论链接或帖子 ID，如 https://news.ycombinator.com/item?id=42501234 或 42501234"
                  value={targetInput}
                  onChange={(e) => setTargetInput(e.target.value)}
                />
                <button
                  type="submit"
                  className="act-primary"
                  disabled={!targetInput.trim() || Boolean(triggeringTarget)}
                >
                  {triggeringTarget && triggeringTarget === targetInput.trim() ? '下发中…' : '立即加入深读'}
                </button>
              </form>
              {triggerError && <div className="warn-inline" style={{ marginTop: 10 }}>{triggerError}</div>}
              {triggerNotice && <div className="ok-inline" style={{ marginTop: 10 }}>{triggerNotice}</div>}
            </section>

            <section className="band-section">
              <div className="sec-bar">
                <span>深读追踪列表（{trackedItems.length} 篇{trackedWithNew > 0 ? ` · ${trackedWithNew} 篇有新评` : ''}）</span>
                <div className="row-wrap sec-bar-actions">
                  <Link to="/" search={{ deep: true }} className="nav-btn">去阅读流查看 ↗</Link>
                  <button
                    type="button"
                    className="act-btn"
                    disabled={checkingTracked || !trackedItems.length}
                    onClick={() => void handleCheckTracked()}
                  >
                    {checkingTracked ? '检测中…' : '检测新评论'}
                  </button>
                </div>
              </div>
              {trackedMsg && <div className="ok-inline" style={{ marginBottom: 10 }}>{trackedMsg}</div>}
              {!trackedItems.length ? (
                <div className="muted sheet-empty">还没有加入深读的文章。在上方粘贴 HN 链接，或在文章阅读页点击「开启深读」。</div>
              ) : (
                <div className="table-scroll">
                  <table className="runs-table">
                    <thead>
                      <tr>
                        <th>热度</th>
                        <th>文章</th>
                        <th>完整评论进度</th>
                        <th>上次更新</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {trackedItems.map((it) => {
                        const busy = activeItemIds.has(it.id) || triggeringTarget === it.external_id
                        const delta = Math.max(0, it.num_comments - it.full_comments_count)
                        return (
                          <tr key={it.id}>
                            <td>{it.score}p</td>
                            <td className="admin-title-cell">
                              <span className="row-wrap">
                                <Link to="/post/$id" params={{ id: it.id }} className="admin-post-link">
                                  {it.title_zh}
                                </Link>
                                <a
                                  href={`https://news.ycombinator.com/item?id=${encodeURIComponent(it.external_id)}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="muted"
                                  title="打开 HN 原帖"
                                >
                                  ↗
                                </a>
                              </span>
                            </td>
                            <td>
                              <span className="row-wrap">
                                <span>已译 {it.full_comments_count} / {it.num_comments}</span>
                                {delta > 0 ? (
                                  <span className="status-pill partial">+{delta} 新评</span>
                                ) : (
                                  <span className="status-pill ok">已最新</span>
                                )}
                              </span>
                            </td>
                            <td>
                              {it.full_comments_updated_at ? (
                                <Time iso={it.full_comments_updated_at} mode="full" />
                              ) : (
                                <span className="muted">—</span>
                              )}
                            </td>
                            <td>
                              <button
                                type="button"
                                className={delta > 0 ? 'act-primary' : 'act-btn'}
                                disabled={busy}
                                onClick={() => void triggerJob({ type: 'full_comments', target: it.external_id })}
                              >
                                {deepActionLabel(it, busy)}
                              </button>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="band-section">
              <div className="sec-bar">
                <span>手动触发任务队列 {hasActiveJobs ? '· 自动刷新中' : ''}</span>
                <span>最近 {overview.jobs.length} 条</span>
              </div>
              {!overview.jobs.length ? (
                <div className="muted sheet-empty">暂无手动触发任务记录。</div>
              ) : (
                <div className="table-scroll">
                  <table className="runs-table">
                    <thead>
                      <tr>
                        <th>#ID</th>
                        <th>类型</th>
                        <th>目标条目</th>
                        <th>状态</th>
                        <th>进度</th>
                        <th>提交时间</th>
                        <th>备注 / 结果</th>
                      </tr>
                    </thead>
                    <tbody>
                      {overview.jobs.map((job) => (
                        <tr key={job.id}>
                          <td>#{job.id}</td>
                          <td>{job.job_type === 'sync_now' ? '常规增量同步' : '深读完整评论'}</td>
                          <td>
                            {job.external_id ? (
                              <span className="row-wrap">
                                {job.status === 'done' && job.item_id ? (
                                  <Link to="/post/$id" params={{ id: job.item_id }} className="accent-link">
                                    {job.item_id}
                                  </Link>
                                ) : (
                                  <span>hn:{job.external_id}</span>
                                )}
                                <a
                                  href={`https://news.ycombinator.com/item?id=${encodeURIComponent(job.external_id)}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="muted"
                                  title="打开 HN 原帖"
                                >
                                  ↗
                                </a>
                              </span>
                            ) : (
                              <span className="muted">全站增量</span>
                            )}
                          </td>
                          <td>
                            <span className={`status-pill ${job.status === 'done' ? 'ok' : job.status === 'error' ? 'error' : 'partial'}`}>
                              {JOB_STATUS_LABELS[job.status]}
                            </span>
                          </td>
                          <td>
                            {job.progress_total > 0
                              ? `${job.progress_done} / ${job.progress_total}`
                              : job.status === 'done' && job.progress_done > 0
                                ? `${job.progress_done} 条`
                                : '—'}
                          </td>
                          <td><Time iso={job.created_at} mode="full" /></td>
                          <td className="admin-msg-cell">{job.message || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="band-section">
              <div className="sec-bar">
                <span>自动采集策略配置（持久化于 D1，实时覆盖默认门槛）</span>
                <span>API 密钥仍由环境变量托管</span>
              </div>
              <form onSubmit={(e) => void handleSaveSettings(e)}>
                <div className="admin-settings-grid">
                  {SETTING_FIELDS.map((f) => (
                    <label key={f.key} className="admin-field">
                      <span className="admin-field-label">{f.label}</span>
                      <input
                        type="number"
                        step={f.step || '1'}
                        min={f.step ? '0.1' : '1'}
                        className="admin-input tnum"
                        value={settingsForm[f.key]}
                        onChange={(e) => {
                          const v = e.target.valueAsNumber
                          setSettingsForm((prev) => ({ ...prev, [f.key]: Number.isFinite(v) ? v : 0 }))
                          setSettingsDirty(true)
                        }}
                      />
                      <span className="admin-field-hint">{f.hint}</span>
                    </label>
                  ))}
                </div>
                <div className="row-wrap" style={{ marginTop: 14 }}>
                  <button type="submit" className="act-primary" disabled={savingSettings}>
                    {savingSettings ? '保存中…' : '保存策略配置'}
                  </button>
                  <button type="button" className="act-btn" onClick={handleResetDefaults}>
                    恢复默认值
                  </button>
                  {settingsMsg && <span className="muted" style={{ fontSize: 'var(--fs-sm)' }}>{settingsMsg}</span>}
                </div>
              </form>
            </section>

            <section className="runs-table-wrap">
              <div className="sec-bar">
                <span>站内最近归档文章快捷操作</span>
                <span>最近 {overview.recentItems.length} 篇</span>
              </div>
              {!overview.recentItems.length ? (
                <div className="empty-state">站内尚无归档文章。</div>
              ) : (
                <div className="table-scroll">
                  <table className="runs-table">
                    <thead>
                      <tr>
                        <th>热度</th>
                        <th>标题</th>
                        <th>深读状态</th>
                        <th>入库时间</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {overview.recentItems.map((it) => {
                        const busy = activeItemIds.has(it.id) || triggeringTarget === it.external_id
                        const delta = it.full_comments_count > 0 ? Math.max(0, it.num_comments - it.full_comments_count) : 0
                        return (
                          <tr key={it.id}>
                            <td>{it.score}p / {it.num_comments}c</td>
                            <td className="admin-title-cell">
                              <Link to="/post/$id" params={{ id: it.id }} className="admin-post-link">
                                {it.title_zh}
                              </Link>
                            </td>
                            <td>
                              {it.full_comments_count > 0 ? (
                                <span className="row-wrap">
                                  <span className="status-pill ok">深读 · {it.full_comments_count} 条</span>
                                  {delta > 0 && <span className="status-pill partial">+{delta} 新评</span>}
                                </span>
                              ) : (
                                <span className="muted">仅精选</span>
                              )}
                            </td>
                            <td><Time iso={it.ingested_at} mode="full" /></td>
                            <td>
                              <button
                                type="button"
                                className="act-btn"
                                disabled={busy}
                                onClick={() => void triggerJob({ type: 'full_comments', target: it.external_id })}
                              >
                                {deepActionLabel(it, busy)}
                              </button>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  )
}
