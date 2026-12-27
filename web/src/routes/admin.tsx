import { Link, createFileRoute } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { ArrowUpRightIcon } from '~/components/icons'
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

type AdminTab = 'tracked' | 'recent' | 'jobs' | 'settings'

interface SettingFieldDef {
  key: keyof CollectorSettings
  label: string
  unit: string
  hint: string
  step?: string
}

const DISCOVERY_FIELDS: SettingFieldDef[] = [
  { key: 'story_min_points', label: 'Story / Poll 门槛', unit: 'pts', hint: '普通文章最低 HN 点赞数（默认 100）' },
  { key: 'show_hn_min_points', label: 'Show HN 门槛', unit: 'pts', hint: 'Show HN 最低点赞数（默认 50）' },
  { key: 'ask_hn_min_points', label: 'Ask HN 门槛', unit: 'pts', hint: 'Ask HN 最低点赞数（默认 50）' },
  { key: 'lookback_hours', label: '回溯时间窗口', unit: '小时', hint: '每轮扫描近多少小时候选贴（默认 48）' },
]

const REFRESH_FIELDS: SettingFieldDef[] = [
  { key: 'refresh_min_new_comments', label: '精选刷新新增门槛', unit: '条', hint: '新增评论满多少条重跑精选观点（默认 30）' },
  { key: 'refresh_min_interval_hours', label: '精选刷新最小间隔', unit: '小时', hint: '距上次刷新至少间隔时长（默认 2）', step: '0.5' },
  { key: 'max_items_per_run', label: '单次处理篇数上限', unit: '篇', hint: '单轮常规同步最多调用 LLM 篇数（默认 20）' },
]

const JOB_STATUS_LABELS: Record<ManualJobRecord['status'], string> = {
  queued: '排队中',
  running: '执行中',
  done: '已完成',
  error: '失败',
}

function deepActionLabel(item: AdminItemSummary, busy: boolean): string {
  if (busy) return '处理中…'
  if (item.full_comments_count <= 0) return '加入深读'
  const delta = Math.max(0, item.num_comments - item.full_comments_count)
  return delta > 0 ? `更新深读 (+${delta})` : '刷新深读'
}

function calcProgressPct(done: number, total: number): number {
  if (total <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((done / total) * 100)))
}

let cachedOverview: { token: string; data: AdminOverviewResponse } | null = null

function AdminPage() {
  const { prefs, toggleTheme } = useReaderState()
  const [adminToken, setAdminToken, authReady] = useAdminToken()

  const [activeTab, setActiveTab] = useState<AdminTab>('tracked')
  const [recentQuery, setRecentQuery] = useState('')
  const [trackedOnlyNew, setTrackedOnlyNew] = useState(false)

  const [tokenInput, setTokenInput] = useState('')
  const [authLoading, setAuthLoading] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)

  const initialOverview =
    authReady && adminToken && cachedOverview?.token === adminToken ? cachedOverview.data : null
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(initialOverview)
  const [loadingOverview, setLoadingOverview] = useState(false)

  const [targetInput, setTargetInput] = useState('')
  const [triggeringTarget, setTriggeringTarget] = useState<string | null>(null)
  const [triggerError, setTriggerError] = useState<string | null>(null)
  const [triggerNotice, setTriggerNotice] = useState<string | null>(null)

  const [checkingTracked, setCheckingTracked] = useState(false)
  const [trackedMsg, setTrackedMsg] = useState<string | null>(null)

  const [settingsForm, setSettingsForm] = useState<CollectorSettings>(
    () => initialOverview?.settings ?? DEFAULT_COLLECTOR_SETTINGS,
  )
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
            cachedOverview = null
            setAdminToken(null)
            setOverview(null)
            setAuthError('口令验证未通过，请确认后重新输入。')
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
        cachedOverview = { token: tok, data }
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
    if (!authReady) return
    if (adminToken) {
      if (cachedOverview?.token === adminToken) {
        setOverview(cachedOverview.data)
      }
      void loadOverview(adminToken, { syncForm: true })
    } else {
      cachedOverview = null
      setOverview(null)
    }
  }, [authReady, adminToken])

  const activeJobs = useMemo(
    () => (overview?.jobs ?? []).filter((j) => j.status === 'queued' || j.status === 'running'),
    [overview?.jobs],
  )
  const hasActiveJobs = activeJobs.length > 0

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
          ? `任务 #${body.job?.id} 已在队列或执行中，无需重复下发。`
          : payload.type === 'sync_now'
            ? `已触发全站常规增量同步（任务 #${body.job?.id}）。`
            : `已下发深读任务 #${body.job?.id}（HN ${body.job?.external_id}），已有译文会自动复用。`,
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
        setOverview((prev) => {
          if (!prev) return prev
          const next = { ...prev, trackedItems: data.trackedItems ?? prev.trackedItems }
          if (adminToken) cachedOverview = { token: adminToken, data: next }
          return next
        })
      }
      setTrackedMsg(
        `已完成 ${data.checked ?? 0} 篇深读检测：${data.updated ?? 0} 篇热度有变动，${data.withNewComments ?? 0} 篇有新评论可更新。`,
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
      setSettingsMsg('策略已保存，下一次采集运行生效。')
    } catch (err) {
      setSettingsMsg(`保存异常: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSavingSettings(false)
    }
  }

  const handleResetDefaults = () => {
    setSettingsForm(DEFAULT_COLLECTOR_SETTINGS)
    setSettingsDirty(true)
    setSettingsMsg('已填充默认值，点击「保存策略」生效。')
  }

  const activeJobByItem = useMemo(() => {
    const map = new Map<string, ManualJobRecord>()
    for (const j of activeJobs) {
      if (j.item_id) map.set(j.item_id, j)
    }
    return map
  }, [activeJobs])

  const trackedItems = overview?.trackedItems ?? []
  const trackedWithNew = useMemo(
    () => trackedItems.filter((it) => it.num_comments > it.full_comments_count),
    [trackedItems],
  )
  const visibleTracked = trackedOnlyNew ? trackedWithNew : trackedItems

  const filteredRecent = useMemo(() => {
    const q = recentQuery.trim().toLowerCase()
    const list = overview?.recentItems ?? []
    if (!q) return list
    return list.filter(
      (it) =>
        it.title_zh.toLowerCase().includes(q) ||
        it.title_original.toLowerCase().includes(q) ||
        it.external_id.includes(q),
    )
  }, [overview?.recentItems, recentQuery])

  const renderSettingCard = (f: SettingFieldDef) => (
    <label key={f.key} className="adm-field">
      <span className="adm-field-top">
        <span className="adm-field-label">{f.label}</span>
        <span className="adm-field-unit tnum">{f.unit}</span>
      </span>
      <input
        type="number"
        step={f.step || '1'}
        min={f.step ? '0.1' : '1'}
        className="adm-num-input tnum"
        value={settingsForm[f.key]}
        onChange={(e) => {
          const v = e.target.valueAsNumber
          setSettingsForm((prev) => ({ ...prev, [f.key]: Number.isFinite(v) ? v : 0 }))
          setSettingsDirty(true)
          setSettingsMsg(null)
        }}
      />
      <span className="adm-field-hint">{f.hint}</span>
    </label>
  )

  return (
    <div className="shell-page">
      <SubpageMasthead
        backLabel="← 返回阅读"
        theme={prefs.theme}
        onToggleTheme={toggleTheme}
        showStatsLink
        showAdminLink={false}
      />

      <div className="c2c-single">
        {!authReady || (adminToken && !overview && !authError) ? (
          <div className="empty-state tnum">正在加载控制台…</div>
        ) : adminToken && !overview && authError ? (
          <div className="adm-auth-wrap">
            <div className="adm-auth-card">
              <div className="adm-eyebrow tnum">
                <span className="adm-dot warn" />
                <span>LOAD ERROR</span>
              </div>
              <h1 className="sheet-h1">控制台加载失败</h1>
              <div className="warn-inline adm-mt-sm">{authError}</div>
              <div className="row-wrap adm-mt-sm">
                <button
                  type="button"
                  className="act-primary"
                  disabled={loadingOverview}
                  onClick={() => void loadOverview(adminToken, { syncForm: true })}
                >
                  {loadingOverview ? '重试中…' : '重试加载'}
                </button>
                <button
                  type="button"
                  className="act-btn"
                  onClick={() => {
                    cachedOverview = null
                    setAdminToken(null)
                    setAuthError(null)
                  }}
                >
                  重新输入口令
                </button>
              </div>
            </div>
          </div>
        ) : !adminToken || !overview ? (
          <div className="adm-auth-wrap">
            <form className="adm-auth-card" onSubmit={(e) => void handleLogin(e)}>
              <div className="adm-eyebrow tnum">
                <span className="brand-dot" />
                <span>EDITORIAL CONSOLE</span>
              </div>
              <h1 className="sheet-h1">进入深读管理台</h1>
              <p className="adm-auth-desc">
                验证站长口令后可追踪深读文章新评论、指定任意 HN 帖子翻译完整评论、在线调整采集门槛，并在阅读页解锁快捷更新按钮。
              </p>
              <div className="adm-input-group">
                <input
                  type="password"
                  className="adm-input"
                  placeholder="输入管理口令…"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  autoFocus
                />
                <button type="submit" className="act-primary adm-btn-h" disabled={authLoading || !tokenInput.trim()}>
                  {authLoading ? '验证中…' : '验证进入'}
                </button>
              </div>
              {authError && <div className="warn-inline adm-mt-sm">{authError}</div>}
            </form>
          </div>
        ) : (
          <>
            <div className="adm-head">
              <div>
                <div className="adm-eyebrow tnum">
                  <span className={`adm-dot ${overview.dispatchConfigured ? 'ok' : 'warn'}`} />
                  <span>
                    {overview.dispatchConfigured
                      ? `GITHUB DISPATCH READY · ${overview.githubRepo}`
                      : 'GITHUB_DISPATCH_TOKEN NOT SET'}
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
                  {triggeringTarget === 'sync_now' ? '触发中…' : '立即常规同步'}
                </button>
                <button
                  type="button"
                  className="act-btn"
                  disabled={loadingOverview}
                  onClick={() => void loadOverview(adminToken)}
                >
                  {loadingOverview ? '刷新中…' : '刷新'}
                </button>
                <button
                  type="button"
                  className="nav-btn"
                  onClick={() => {
                    cachedOverview = null
                    setAdminToken(null)
                    setOverview(null)
                  }}
                >
                  退出
                </button>
              </div>
            </div>

            <div className="stats-grid">
              <div className="stat-cell">
                <div className="stat-k">深读追踪</div>
                <div className="stat-v">{trackedItems.length}</div>
                <div className="stat-sub">已翻译完整评论文章</div>
              </div>
              <div className="stat-cell">
                <div className="stat-k">待补抓更新</div>
                <div className={`stat-v ${trackedWithNew.length > 0 ? 'accent-link' : ''}`}>{trackedWithNew.length}</div>
                <div className="stat-sub">HN 已有新增评论</div>
              </div>
              <div className="stat-cell">
                <div className="stat-k">进行中任务</div>
                <div className="stat-v">{activeJobs.length}</div>
                <div className="stat-sub">{hasActiveJobs ? '每 3.5 秒自动同步进度' : '当前空闲'}</div>
              </div>
              <div className="stat-cell">
                <div className="stat-k">触发通道</div>
                <div className="stat-v">{overview.dispatchConfigured ? '就绪' : '待配置'}</div>
                <div className="stat-sub tnum">{overview.githubWorkflow}</div>
              </div>
            </div>

            {hasActiveJobs && (
              <div className="adm-live-strip">
                {activeJobs.map((job) => {
                  const pct = calcProgressPct(job.progress_done, job.progress_total)
                  const indeterminate = job.status === 'queued' || job.progress_total <= 0
                  return (
                    <div key={job.id} className="adm-live-item">
                      <div className="adm-live-top">
                        <div className="row-wrap">
                          <span className={`adm-dot pulse ${job.status === 'running' ? 'accent' : 'muted'}`} />
                          <strong>
                            {job.job_type === 'sync_now'
                              ? `常规增量同步 #${job.id}`
                              : `深读任务 #${job.id} · hn:${job.external_id}`}
                          </strong>
                          <span className={`job-pill ${job.status}`}>{JOB_STATUS_LABELS[job.status]}</span>
                        </div>
                        <span className="tnum muted adm-live-stat">
                          {job.status === 'queued'
                            ? '等待 GitHub Actions 启动…'
                            : job.progress_total > 0
                              ? `${job.progress_done} / ${job.progress_total} 条 (${pct}%)`
                              : '拉取正文与评论树中…'}
                        </span>
                      </div>
                      <div className="adm-pbar">
                        <div
                          className={`adm-pbar-fill ${indeterminate ? 'indeterminate' : ''}`}
                          style={indeterminate ? undefined : { width: `${Math.max(pct, 6)}%` }}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            )}

            <div className="adm-cmd-bar">
              <form className="adm-input-group" onSubmit={handleSubmitTarget}>
                <input
                  type="text"
                  className="adm-input"
                  placeholder="粘贴任意 Hacker News 链接或帖子 ID 加入深读（如 https://news.ycombinator.com/item?id=42501234）"
                  value={targetInput}
                  onChange={(e) => setTargetInput(e.target.value)}
                />
                <button
                  type="submit"
                  className="act-primary adm-btn-h"
                  disabled={!targetInput.trim() || Boolean(triggeringTarget)}
                >
                  {triggeringTarget && triggeringTarget === targetInput.trim() ? '下发中…' : '加入深读'}
                </button>
              </form>
              {triggerError && <div className="warn-inline adm-mt-sm">{triggerError}</div>}
              {triggerNotice && <div className="ok-inline adm-mt-sm">{triggerNotice}</div>}
            </div>

            <nav className="adm-tabs" role="tablist" aria-label="控制台分区">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'tracked'}
                className={`adm-tab ${activeTab === 'tracked' ? 'active' : ''}`}
                onClick={() => setActiveTab('tracked')}
              >
                <span>深读追踪</span>
                <span className="adm-tab-n tnum">{trackedItems.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'recent'}
                className={`adm-tab ${activeTab === 'recent' ? 'active' : ''}`}
                onClick={() => setActiveTab('recent')}
              >
                <span>最近归档</span>
                <span className="adm-tab-n tnum">{overview.recentItems.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'jobs'}
                className={`adm-tab ${activeTab === 'jobs' ? 'active' : ''}`}
                onClick={() => setActiveTab('jobs')}
              >
                <span>任务记录</span>
                <span className={`adm-tab-n tnum ${hasActiveJobs ? 'accent' : ''}`}>{overview.jobs.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'settings'}
                className={`adm-tab ${activeTab === 'settings' ? 'active' : ''}`}
                onClick={() => setActiveTab('settings')}
              >
                <span>采集策略</span>
                {settingsDirty && <span className="dot-ind" />}
              </button>
            </nav>

            {activeTab === 'tracked' && (
              <section className="adm-panel">
                <div className="adm-toolbar">
                  <div className="row-wrap">
                    <button
                      type="button"
                      className={`wire-unread ${!trackedOnlyNew ? 'active' : ''}`}
                      onClick={() => setTrackedOnlyNew(false)}
                    >
                      全部 ({trackedItems.length})
                    </button>
                    <button
                      type="button"
                      className={`wire-unread ${trackedOnlyNew ? 'active' : ''}`}
                      onClick={() => setTrackedOnlyNew(true)}
                    >
                      {trackedOnlyNew && <span className="dot-ind" />}
                      有新评 ({trackedWithNew.length})
                    </button>
                  </div>
                  <div className="row-wrap">
                    <Link to="/" search={{ type: 'deep' }} className="nav-btn">
                      在阅读流打开 ↗
                    </Link>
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

                {trackedMsg && <div className="ok-inline adm-banner-pad">{trackedMsg}</div>}

                {!visibleTracked.length ? (
                  <div className="empty-state">
                    {trackedOnlyNew
                      ? '所有深读文章目前均已同步至最新评论。'
                      : '暂无深读文章。可在上方粘贴 HN 链接，或在任意文章页点击「开启深读」。'}
                  </div>
                ) : (
                  <div className="adm-list">
                    {visibleTracked.map((it) => {
                      const active = activeJobByItem.get(it.id)
                      const busy = Boolean(active) || triggeringTarget === it.external_id
                      const delta = Math.max(0, it.num_comments - it.full_comments_count)
                      const covPct = it.num_comments > 0
                        ? Math.min(100, Math.round((it.full_comments_count / it.num_comments) * 100))
                        : 100
                      return (
                        <div key={it.id} className="adm-item">
                          <div className="adm-item-score tnum">
                            <span className={`wr-pts ${it.score >= 350 ? 'hot' : ''}`}>{it.score}</span>
                            <span className="wr-cmts">pts</span>
                          </div>

                          <div className="adm-item-main">
                            <div className="adm-item-title-row">
                              <Link to="/post/$id" params={{ id: it.id }} className="adm-item-title">
                                {it.title_zh}
                              </Link>
                              <a
                                href={`https://news.ycombinator.com/item?id=${encodeURIComponent(it.external_id)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="hn-ext"
                                title="在 HN 查看原帖"
                              >
                                <ArrowUpRightIcon />
                              </a>
                            </div>
                            <div className="adm-item-sub">
                              <span className="ellipsis">{it.title_original}</span>
                            </div>
                            <div className="adm-item-meta tnum">
                              <span>
                                上次深读：
                                {it.full_comments_updated_at ? (
                                  <Time iso={it.full_comments_updated_at} mode="full" />
                                ) : '—'}
                              </span>
                              <span>·</span>
                              <span>hn:{it.external_id}</span>
                            </div>
                          </div>

                          <div className="adm-item-right">
                            <div className="adm-cov">
                              <div className="adm-cov-nums tnum">
                                <span>已译 {it.full_comments_count} / {it.num_comments}</span>
                                {delta > 0 ? (
                                  <span className="adm-delta">+{delta} 新评</span>
                                ) : (
                                  <span className="adm-synced">已最新</span>
                                )}
                              </div>
                              <div className="adm-cov-bar">
                                <div className={`adm-cov-fill ${delta > 0 ? 'stale' : ''}`} style={{ width: `${covPct}%` }} />
                              </div>
                            </div>
                            <button
                              type="button"
                              className={delta > 0 ? 'act-primary' : 'act-btn'}
                              disabled={busy}
                              onClick={() => void triggerJob({ type: 'full_comments', target: it.external_id })}
                            >
                              {active?.status === 'running' && active.progress_total > 0
                                ? `翻译中 ${active.progress_done}/${active.progress_total}`
                                : deepActionLabel(it, busy)}
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            )}

            {activeTab === 'recent' && (
              <section className="adm-panel">
                <div className="adm-toolbar">
                  <input
                    type="text"
                    className="adm-search"
                    placeholder="按中文/英文标题或 HN ID 过滤最近 30 篇…"
                    value={recentQuery}
                    onChange={(e) => setRecentQuery(e.target.value)}
                  />
                  <span className="muted tnum" style={{ fontSize: 'var(--fs-xs)' }}>
                    显示 {filteredRecent.length} / {overview.recentItems.length} 篇
                  </span>
                </div>

                {!filteredRecent.length ? (
                  <div className="empty-state">没有匹配的归档文章。</div>
                ) : (
                  <div className="adm-list">
                    {filteredRecent.map((it) => {
                      const active = activeJobByItem.get(it.id)
                      const busy = Boolean(active) || triggeringTarget === it.external_id
                      const hasDeep = it.full_comments_count > 0
                      const delta = hasDeep ? Math.max(0, it.num_comments - it.full_comments_count) : 0
                      return (
                        <div key={it.id} className="adm-item">
                          <div className="adm-item-score tnum">
                            <span className={`wr-pts ${it.score >= 350 ? 'hot' : ''}`}>{it.score}</span>
                            <span className="wr-cmts">{it.num_comments}c</span>
                          </div>

                          <div className="adm-item-main">
                            <div className="adm-item-title-row">
                              <Link to="/post/$id" params={{ id: it.id }} className="adm-item-title">
                                {it.title_zh}
                              </Link>
                              <a
                                href={`https://news.ycombinator.com/item?id=${encodeURIComponent(it.external_id)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="hn-ext"
                                title="在 HN 查看原帖"
                              >
                                <ArrowUpRightIcon />
                              </a>
                            </div>
                            <div className="adm-item-meta tnum">
                              {hasDeep ? (
                                <span className="wr-badge">深读 · {it.full_comments_count} 条</span>
                              ) : (
                                <span>仅精选</span>
                              )}
                              {delta > 0 && <span className="wr-new">+{delta} 新评</span>}
                              <span>·</span>
                              <span>入库 <Time iso={it.ingested_at} /></span>
                            </div>
                          </div>

                          <div className="adm-item-right">
                            <button
                              type="button"
                              className={hasDeep && delta > 0 ? 'act-primary' : 'act-btn'}
                              disabled={busy}
                              onClick={() => void triggerJob({ type: 'full_comments', target: it.external_id })}
                            >
                              {active?.status === 'running' && active.progress_total > 0
                                ? `翻译中 ${active.progress_done}/${active.progress_total}`
                                : deepActionLabel(it, busy)}
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            )}

            {activeTab === 'jobs' && (
              <section className="adm-panel">
                {!overview.jobs.length ? (
                  <div className="empty-state">暂无手动任务记录。</div>
                ) : (
                  <div className="adm-list">
                    {overview.jobs.map((job) => {
                      const pct = calcProgressPct(job.progress_done, job.progress_total)
                      return (
                        <div key={job.id} className="adm-job-row">
                          <div className="adm-job-id tnum muted">#{job.id}</div>
                          <div className="adm-job-main">
                            <div className="row-wrap">
                              <span className={`job-pill ${job.status}`}>{JOB_STATUS_LABELS[job.status]}</span>
                              <strong>{job.job_type === 'sync_now' ? '全站常规同步' : '深读完整评论'}</strong>
                              {job.external_id && (
                                <span className="row-wrap tnum" style={{ fontSize: 'var(--fs-xs)' }}>
                                  {job.status === 'done' && job.item_id ? (
                                    <Link to="/post/$id" params={{ id: job.item_id }} className="accent-link">
                                      {job.item_id}
                                    </Link>
                                  ) : (
                                    <span className="muted">hn:{job.external_id}</span>
                                  )}
                                  <a
                                    href={`https://news.ycombinator.com/item?id=${encodeURIComponent(job.external_id)}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="hn-ext"
                                  >
                                    ↗
                                  </a>
                                </span>
                              )}
                            </div>
                            {job.message && <div className="adm-job-msg">{job.message}</div>}
                          </div>
                          <div className="adm-job-right tnum">
                            {job.progress_total > 0 ? (
                              <div className="adm-job-prog">
                                <span>{job.progress_done} / {job.progress_total}</span>
                                <div className="adm-cov-bar">
                                  <div className="adm-cov-fill" style={{ width: `${pct}%` }} />
                                </div>
                              </div>
                            ) : (
                              <span className="muted">—</span>
                            )}
                            <Time iso={job.created_at} mode="full" className="muted" />
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            )}

            {activeTab === 'settings' && (
              <section className="adm-panel adm-settings-panel">
                <form onSubmit={(e) => void handleSaveSettings(e)}>
                  <div className="adm-group">
                    <div className="sec-bar">
                      <span>入榜门槛与扫描窗口</span>
                      <span>控制哪些 HN 帖子进入每日电讯流</span>
                    </div>
                    <div className="adm-grid-4">
                      {DISCOVERY_FIELDS.map(renderSettingCard)}
                    </div>
                  </div>

                  <div className="adm-group">
                    <div className="sec-bar">
                      <span>精选观点刷新与单次限额</span>
                      <span>深读完整评论仅按需手动更新，不受此项影响</span>
                    </div>
                    <div className="adm-grid-3">
                      {REFRESH_FIELDS.map(renderSettingCard)}
                    </div>
                  </div>

                  <div className="adm-settings-foot">
                    <div className="row-wrap">
                      <button type="submit" className="act-primary" disabled={savingSettings}>
                        {savingSettings ? '保存中…' : '保存策略'}
                      </button>
                      <button type="button" className="act-btn" onClick={handleResetDefaults}>
                        恢复默认
                      </button>
                      {settingsDirty && !settingsMsg && (
                        <span className="adm-dirty-note">有未保存修改</span>
                      )}
                      {settingsMsg && <span className="adm-saved-note">{settingsMsg}</span>}
                    </div>
                    <span className="muted tnum" style={{ fontSize: 'var(--fs-xs)' }}>
                      持久化于 D1 · 下次运行生效
                    </span>
                  </div>
                </form>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  )
}
