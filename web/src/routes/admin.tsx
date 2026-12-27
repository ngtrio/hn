import { Link, createFileRoute } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { ArrowRightIcon, ArrowUpRightIcon, LockIcon } from '~/components/icons'
import { SubpageMasthead } from '~/components/Masthead'
import { Time } from '~/components/Time'
import { adminFetch, useAdminToken, useReaderState } from '~/lib/local-state'
import {
  DEFAULT_COLLECTOR_SETTINGS,
  type AdminItemSummary,
  type AdminOverviewResponse,
  type CollectorSettings,
  type ManualJobRecord,
} from '~/lib/types'

export const Route = createFileRoute('/admin')({
  head: () => ({
    meta: [{ title: '管理后台 — HN 深度电讯' }, { name: 'robots', content: 'noindex, nofollow' }],
  }),
  component: AdminPage,
})

type AdminTab = 'tracked' | 'jobs' | 'settings'
interface SettingFieldDef {
  key: keyof CollectorSettings
  label: string
  unit: string
  hint: string
  step?: string
  min?: string
}

const DISCOVERY_FIELDS: SettingFieldDef[] = [
  { key: 'story_min_points', label: '普通帖最低赞', unit: 'pts', hint: 'Story 与 Poll 入榜所需的最少点赞数（默认 100）' },
  { key: 'show_hn_min_points', label: 'Show HN 最低赞', unit: 'pts', hint: 'Show HN 入榜所需的最少点赞数（默认 50）' },
  { key: 'ask_hn_min_points', label: 'Ask HN 最低赞', unit: 'pts', hint: 'Ask HN 入榜所需的最少点赞数（默认 50）' },
  { key: 'lookback_hours', label: '扫描时间范围', unit: '小时', hint: '每轮同步向前回溯的发帖时长（默认 48）' },
]

const REFRESH_FIELDS: SettingFieldDef[] = [
  { key: 'refresh_min_new_comments', label: '重算精选的新评数', unit: '条', hint: '新增评论达到此数量后重新总结精选观点（默认 30）' },
  { key: 'refresh_min_interval_hours', label: '重算最小间隔', unit: '小时', hint: '同一帖子两次重算精选观点的最短间隔（默认 2）', step: '0.5', min: '0.1' },
  { key: 'max_items_per_run', label: '单轮处理上限', unit: '篇', hint: '单次自动同步最多调用模型处理的篇数（默认 20）' },
]

const RUNTIME_FIELDS: SettingFieldDef[] = [
  { key: 'concurrency', label: '并发请求数', unit: '路', hint: '同时处理的文章或评论翻译批次数（默认 4）' },
  { key: 'full_batch_max_items', label: '深读每批条数', unit: '条', hint: '全文评论翻译单次请求最多包含的评论数（默认 15）' },
  { key: 'full_batch_max_chars', label: '深读每批字符上限', unit: '字', hint: '全文评论翻译单次请求的字符数上限（默认 6000）', step: '500', min: '500' },
  { key: 'max_context_chars', label: '单篇上下文上限', unit: '字', hint: '文章与精选评论截断字符数，0 表示不截断（默认 0）', step: '1000', min: '0' },
]

const JOB_STATUS_LABELS: Record<ManualJobRecord['status'], string> = {
  queued: '排队中',
  running: '运行中',
  done: '已完成',
  error: '失败',
}

function TrackedItemRow({
  item,
  busy,
  onTrigger,
}: {
  item: AdminItemSummary
  busy: boolean
  onTrigger: (extId: string) => void
}) {
  const delta = Math.max(0, item.num_comments - item.full_comments_count)

  return (
    <div className="adm-item">
      <div className="adm-item-score tnum">
        <span className={`wr-pts ${item.score >= 350 ? 'hot' : ''}`}>{item.score}</span>
      </div>
      <div className="adm-item-main">
        <div className="adm-item-title-row">
          <Link to="/post/$id" params={{ id: item.external_id }} className="adm-item-title ellipsis">
            {item.title_zh}
          </Link>
          <a
            href={`https://news.ycombinator.com/item?id=${encodeURIComponent(item.external_id)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="hn-ext"
            title="在 HN 查看原帖"
          >
            <ArrowUpRightIcon />
          </a>
        </div>
        <div className="adm-item-meta tnum">
          <span>hn:{item.external_id}</span>
          <span>·</span>
          <span>更新于 {item.full_comments_updated_at ? <Time iso={item.full_comments_updated_at} mode="full" /> : '—'}</span>
        </div>
      </div>
      <div className="adm-item-right">
        <div className="adm-item-stat tnum">
          <span className="muted">{item.full_comments_count} / {item.num_comments} 条</span>
          {delta > 0 ? <span className="wr-new">+{delta}</span> : <span className="adm-synced">已同步</span>}
        </div>
        <button
          type="button"
          className={delta > 0 ? 'act-primary' : 'act-btn'}
          disabled={busy}
          onClick={() => onTrigger(item.external_id)}
        >
          {busy ? '处理中…' : delta > 0 ? '更新' : '刷新'}
        </button>
      </div>
    </div>
  )
}

function AdminPage() {
  const { prefs, toggleTheme } = useReaderState()
  const [adminToken, setAdminToken, authReady] = useAdminToken()
  const [activeTab, setActiveTab] = useState<AdminTab>('tracked')
  const [trackedOnlyNew, setTrackedOnlyNew] = useState(false)

  const [tokenInput, setTokenInput] = useState('')
  const [authLoading, setAuthLoading] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)

  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null)
  const [loadingOverview, setLoadingOverview] = useState(false)

  const [targetInput, setTargetInput] = useState('')
  const [triggeringTarget, setTriggeringTarget] = useState<string | null>(null)
  const [triggerNotice, setTriggerNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const [settingsForm, setSettingsForm] = useState<CollectorSettings>(DEFAULT_COLLECTOR_SETTINGS)
  const [settingsDirty, setSettingsDirty] = useState(false)
  const [savingSettings, setSavingSettings] = useState(false)
  const [settingsMsg, setSettingsMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const clearAuth = useCallback(
    (clearErr = false) => {
      setAdminToken(null)
      setOverview(null)
      if (clearErr) setAuthError(null)
    },
    [setAdminToken],
  )

  const loadOverview = useCallback(
    async (tok: string, opts?: { syncForm?: boolean }) => {
      setLoadingOverview(true)
      try {
        const { ok, status, data } = await adminFetch<AdminOverviewResponse>(tok, '/api/admin/overview')
        if (status === 401) {
          clearAuth()
          setAuthError('密码错误')
          return false
        }
        if (status === 503) {
          setAuthError(data.error || '未配置 ADMIN_TOKEN')
          return false
        }
        if (!ok) {
          setAuthError(`加载失败（HTTP ${status}）`)
          return false
        }
        const full = data as AdminOverviewResponse
        setOverview(full)
        if (opts?.syncForm || !settingsDirty) setSettingsForm(full.settings)
        setAuthError(null)
        return true
      } catch (err) {
        setAuthError(`网络异常：${err instanceof Error ? err.message : String(err)}`)
        return false
      } finally {
        setLoadingOverview(false)
      }
    },
    [clearAuth, settingsDirty],
  )

  useEffect(() => {
    if (!authReady) return
    if (adminToken) void loadOverview(adminToken, { syncForm: true })
    else setOverview(null)
  }, [authReady, adminToken])

  const activeJobs = useMemo(
    () => (overview?.jobs ?? []).filter((j) => j.status === 'queued' || j.status === 'running'),
    [overview?.jobs],
  )
  const hasActiveJobs = activeJobs.length > 0

  useEffect(() => {
    if (!adminToken || !hasActiveJobs) return
    const timer = window.setInterval(() => void loadOverview(adminToken), 4000)
    return () => window.clearInterval(timer)
  }, [adminToken, hasActiveJobs, loadOverview])

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault()
    const clean = tokenInput.trim()
    if (!clean || authLoading) return
    setAuthLoading(true)
    setAuthError(null)
    if (await loadOverview(clean, { syncForm: true })) {
      setAdminToken(clean)
      setTokenInput('')
    }
    setAuthLoading(false)
  }

  const triggerJob = async (payload: { type: 'full_comments' | 'sync_now'; target?: string }) => {
    if (!adminToken || triggeringTarget) return
    setTriggeringTarget(payload.type === 'sync_now' ? 'sync_now' : payload.target || 'input')
    setTriggerNotice(null)
    try {
      const { ok, status, data } = await adminFetch<{ job?: ManualJobRecord; deduplicated?: boolean }>(
        adminToken,
        '/api/admin/trigger',
        payload,
      )
      if (!ok) {
        setTriggerNotice({ kind: 'err', text: data.error || `触发失败（HTTP ${status}）` })
        await loadOverview(adminToken)
        return
      }
      if (payload.type === 'full_comments' && payload.target === targetInput.trim()) setTargetInput('')
      setTriggerNotice({
        kind: 'ok',
        text: data.deduplicated
          ? `任务 #${data.job?.id} 正在处理中，请稍候。`
          : payload.type === 'sync_now'
            ? `已开始全站同步（任务 #${data.job?.id}）。`
            : `已提交深读任务 #${data.job?.id}（hn:${data.job?.external_id}）。`,
      })
      await loadOverview(adminToken)
    } catch (err) {
      setTriggerNotice({ kind: 'err', text: `请求失败：${err instanceof Error ? err.message : String(err)}` })
    } finally {
      setTriggeringTarget(null)
    }
  }

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault()
    if (!adminToken || savingSettings) return
    setSavingSettings(true)
    setSettingsMsg(null)
    try {
      const { ok, status, data } = await adminFetch<{ settings?: CollectorSettings }>(
        adminToken,
        '/api/admin/settings',
        settingsForm,
      )
      if (!ok || !data.settings) {
        setSettingsMsg({ kind: 'err', text: data.error || `保存失败（HTTP ${status}）` })
        return
      }
      setSettingsForm(data.settings)
      setSettingsDirty(false)
      setSettingsMsg({ kind: 'ok', text: '已保存，将在下次同步生效。' })
    } catch (err) {
      setSettingsMsg({ kind: 'err', text: `保存异常：${err instanceof Error ? err.message : String(err)}` })
    } finally {
      setSavingSettings(false)
    }
  }

  const activeJobItemIds = useMemo(() => new Set(activeJobs.map((j) => j.item_id).filter(Boolean)), [activeJobs])
  const trackedItems = overview?.trackedItems ?? []
  const trackedWithNew = useMemo(() => trackedItems.filter((it) => it.num_comments > it.full_comments_count), [trackedItems])
  const visibleTracked = trackedOnlyNew ? trackedWithNew : trackedItems

  const renderSettingRow = (f: SettingFieldDef) => (
    <label key={f.key} className="adm-srow">
      <span className="adm-srow-info">
        <span className="adm-srow-label">{f.label}</span>
        <span className="adm-srow-hint">{f.hint}</span>
      </span>
      <span className="adm-srow-ctrl">
        <input
          type="number"
          step={f.step || '1'}
          min={f.min ?? '1'}
          className="adm-num-input tnum"
          value={settingsForm[f.key]}
          onChange={(e) => {
            const v = e.target.valueAsNumber
            setSettingsForm((prev) => ({ ...prev, [f.key]: Number.isFinite(v) ? v : 0 }))
            setSettingsDirty(true)
            setSettingsMsg(null)
          }}
        />
        <span className="adm-srow-unit tnum">{f.unit}</span>
      </span>
    </label>
  )

  const tabs: Array<{ id: AdminTab; label: string; count?: number; accent?: boolean; dot?: boolean }> = overview
    ? [
        { id: 'tracked', label: '深读管理', count: trackedItems.length, accent: trackedWithNew.length > 0 },
        { id: 'jobs', label: '运行记录', count: overview.jobs.length, accent: hasActiveJobs },
        { id: 'settings', label: '采集策略', dot: settingsDirty },
      ]
    : []

  return (
    <div className="shell-page">
      <SubpageMasthead backLabel="← 返回阅读" theme={prefs.theme} onToggleTheme={toggleTheme} showStatsLink showAdminLink={false} />
      {!authReady || (adminToken && !overview && !authError) ? (
        <div className="adm-auth-stage">
          <div className="muted tnum" style={{ fontSize: 'var(--fs-sm)' }}>正在加载…</div>
        </div>
      ) : !adminToken || !overview ? (
        <div className="adm-auth-stage">
          {adminToken && authError ? (
            <div className="adm-auth-center">
              <div className="adm-auth-lock" aria-hidden="true"><LockIcon /></div>
              <h1 className="adm-auth-title">无法连接</h1>
              <div className="adm-auth-err">{authError}</div>
              <div className="adm-auth-retry">
                <button
                  type="button"
                  className="act-btn adm-btn"
                  disabled={loadingOverview}
                  onClick={() => void loadOverview(adminToken, { syncForm: true })}
                >
                  {loadingOverview ? '重试中…' : '重试'}
                </button>
                <button type="button" className="nav-btn" onClick={() => clearAuth(true)}>重新输入</button>
              </div>
            </div>
          ) : (
            <form className="adm-auth-center" onSubmit={(e) => void handleLogin(e)}>
              <div className="adm-auth-lock" aria-hidden="true"><LockIcon /></div>
              <h1 className="adm-auth-title">身份验证</h1>
              <div className={`adm-auth-box ${authError ? 'err' : ''}`}>
                <input
                  type="password"
                  className="adm-auth-input"
                  placeholder="输入密码"
                  autoComplete="current-password"
                  value={tokenInput}
                  onChange={(e) => {
                    setTokenInput(e.target.value)
                    if (authError) setAuthError(null)
                  }}
                  autoFocus
                />
                <button
                  type="submit"
                  className="adm-auth-go"
                  aria-label="继续"
                  disabled={authLoading || !tokenInput.trim()}
                >
                  {authLoading ? '…' : <ArrowRightIcon />}
                </button>
              </div>
              {authError && <div className="adm-auth-err">{authError}</div>}
            </form>
          )}
        </div>
      ) : (
        <div className="c2c-single">
          <div className="adm-shell">
              <div className="adm-head">
                <div className="adm-head-title">
                  <h1 className="sheet-h1">管理后台</h1>
                  <span className="adm-status tnum">
                    <span className={`adm-dot ${overview.dispatchConfigured ? 'ok' : 'warn'}`} />
                    <span>{overview.dispatchConfigured ? '工作流就绪' : '未配置触发令牌'}</span>
                  </span>
                </div>
                <div className="row-wrap">
                  <button
                    type="button"
                    className="act-btn adm-btn"
                    disabled={Boolean(triggeringTarget)}
                    onClick={() => void triggerJob({ type: 'sync_now' })}
                  >
                    {triggeringTarget === 'sync_now' ? '同步中…' : '立即同步'}
                  </button>
                  <button
                    type="button"
                    className="act-btn adm-btn"
                    disabled={loadingOverview}
                    onClick={() => void loadOverview(adminToken)}
                  >
                    {loadingOverview ? '刷新中…' : '刷新'}
                  </button>
                  <button type="button" className="nav-btn" onClick={() => clearAuth()}>退出</button>
                </div>
              </div>

              <div className="adm-cmd-bar">
                <form
                  className="adm-input-group"
                  onSubmit={(e) => {
                    e.preventDefault()
                    if (targetInput.trim()) void triggerJob({ type: 'full_comments', target: targetInput.trim() })
                  }}
                >
                  <input
                    type="text"
                    className="adm-input"
                    placeholder="粘贴 HN 链接或帖子 ID，如 42501234"
                    value={targetInput}
                    onChange={(e) => setTargetInput(e.target.value)}
                  />
                  <button type="submit" className="act-primary adm-btn" disabled={!targetInput.trim() || Boolean(triggeringTarget)}>
                    {triggeringTarget && triggeringTarget === targetInput.trim() ? '提交中…' : '抓取深读'}
                  </button>
                </form>
                {triggerNotice && (
                  <div className={`${triggerNotice.kind === 'err' ? 'warn-inline' : 'ok-inline'} adm-mt-sm`}>
                    {triggerNotice.text}
                  </div>
                )}
              </div>

              {hasActiveJobs && (
                <div className="adm-live-strip">
                  {activeJobs.map((job) => (
                    <div key={job.id} className="adm-live-item">
                      <div className="row-wrap">
                        <span className={`adm-dot pulse ${job.status === 'running' ? 'accent' : ''}`} />
                        <span>{job.job_type === 'sync_now' ? `全站同步 #${job.id}` : `深读翻译 #${job.id} · hn:${job.external_id}`}</span>
                        <span className={`job-pill ${job.status}`}>{JOB_STATUS_LABELS[job.status]}</span>
                      </div>
                      <span className="tnum muted adm-live-stat">
                        {job.status === 'queued' ? '等待启动…' : '自动刷新中'}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <nav className="adm-tabs" role="tablist" aria-label="后台分区">
                {tabs.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === t.id}
                    className={`adm-tab ${activeTab === t.id ? 'active' : ''}`}
                    onClick={() => setActiveTab(t.id)}
                  >
                    <span>{t.label}</span>
                    {t.count !== undefined && <span className={`adm-tab-n tnum ${t.accent ? 'accent' : ''}`}>{t.count}</span>}
                    {t.dot && <span className="dot-ind" />}
                  </button>
                ))}
              </nav>

              {activeTab === 'tracked' && (
                <section className="adm-panel">
                  <div className="adm-toolbar">
                    <div className="row-wrap">
                      <button type="button" className={`wire-unread ${!trackedOnlyNew ? 'active' : ''}`} onClick={() => setTrackedOnlyNew(false)}>
                        全部 ({trackedItems.length})
                      </button>
                      <button type="button" className={`wire-unread ${trackedOnlyNew ? 'active' : ''}`} onClick={() => setTrackedOnlyNew(true)}>
                        {trackedOnlyNew && <span className="dot-ind" />}有新评论 ({trackedWithNew.length})
                      </button>
                    </div>
                    <Link to="/" search={{ type: 'deep' }} className="nav-btn">前往深读频道 ↗</Link>
                  </div>
                  {!visibleTracked.length ? (
                    <div className="empty-state">
                      {trackedOnlyNew ? '暂无待更新的深读文章。' : '还没有深读文章，可在上方输入 HN 链接开始抓取。'}
                    </div>
                  ) : (
                    <div className="adm-list">
                      {visibleTracked.map((it) => (
                        <TrackedItemRow
                          key={it.id}
                          item={it}
                          busy={activeJobItemIds.has(it.id) || triggeringTarget === it.external_id}
                          onTrigger={(target) => void triggerJob({ type: 'full_comments', target })}
                        />
                      ))}
                    </div>
                  )}
                </section>
              )}

              {activeTab === 'jobs' && (
                <section className="adm-panel">
                  {!overview.jobs.length ? (
                    <div className="empty-state">暂无运行记录。</div>
                  ) : (
                    <div className="adm-list">
                      {overview.jobs.map((job) => (
                        <div key={job.id} className="adm-job-row">
                          <span className={`job-pill ${job.status}`}>{JOB_STATUS_LABELS[job.status]}</span>
                          <div className="adm-job-main">
                            <div className="row-wrap">
                              <strong>{job.job_type === 'sync_now' ? '全站同步' : '深读翻译'}</strong>
                              {job.external_id && (
                                <span className="row-wrap tnum" style={{ fontSize: 'var(--fs-xs)' }}>
                                  {job.status === 'done'
                                    ? <Link to="/post/$id" params={{ id: job.external_id }} className="accent-link">hn:{job.external_id}</Link>
                                    : <span className="muted">hn:{job.external_id}</span>}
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
                          <div className="adm-job-right tnum muted">
                            <span>#{job.id}</span>
                            <Time iso={job.created_at} mode="full" />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}

              {activeTab === 'settings' && (
                <section className="adm-panel adm-settings-panel">
                  <form onSubmit={(e) => void handleSaveSettings(e)}>
                    <div className="adm-group">
                      <div className="sec-bar"><span>发现与入榜</span><span>控制每轮抓取的点赞门槛与时间范围</span></div>
                      <div className="adm-slist">{DISCOVERY_FIELDS.map(renderSettingRow)}</div>
                    </div>
                    <div className="adm-group">
                      <div className="sec-bar"><span>评论刷新与限额</span><span>控制常规同步的精选重算与单轮上限</span></div>
                      <div className="adm-slist">{REFRESH_FIELDS.map(renderSettingRow)}</div>
                    </div>
                    <div className="adm-group">
                      <div className="sec-bar"><span>并发与分批</span><span>控制深读全文翻译的分批大小与上下文限制</span></div>
                      <div className="adm-slist">{RUNTIME_FIELDS.map(renderSettingRow)}</div>
                    </div>
                    <div className="adm-settings-foot">
                      <div className="row-wrap">
                        <button type="submit" className="act-primary adm-btn" disabled={savingSettings || !settingsDirty}>
                          {savingSettings ? '保存中…' : '保存更改'}
                        </button>
                        <button
                          type="button"
                          className="act-btn adm-btn"
                          onClick={() => {
                            setSettingsForm(DEFAULT_COLLECTOR_SETTINGS)
                            setSettingsDirty(true)
                            setSettingsMsg({ kind: 'ok', text: '已恢复默认数值，点击「保存更改」生效。' })
                          }}
                        >
                          恢复默认
                        </button>
                      </div>
                      <span className={settingsMsg ? (settingsMsg.kind === 'err' ? 'adm-err-note' : 'adm-saved-note') : settingsDirty ? 'adm-dirty-note' : 'muted'} style={{ fontSize: 'var(--fs-xs)' }}>
                        {settingsMsg ? settingsMsg.text : settingsDirty ? '有未保存的更改' : '保存后将在下次同步生效'}
                      </span>
                    </div>
                  </form>
                </section>
              )}
          </div>
        </div>
      )}
    </div>
  )
}
