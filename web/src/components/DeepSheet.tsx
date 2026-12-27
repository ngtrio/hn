import { Link } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { getCategoryShortLabel, STANCE_LABELS } from '~/lib/categories'
import { useAdminToken } from '~/lib/local-state'
import { fetchFullComments, fetchItemById } from '~/lib/server-fns'
import type { CommentThread, FeedItem, ManualJobRecord } from '~/lib/types'
import { ArrowUpRightIcon } from './icons'
import { Time } from './Time'

interface DeepSheetProps {
  item: FeedItem | null
  activeTag?: string | null
  isRead: boolean
  hideReadToggle?: boolean
  showEn: boolean
  standalone?: boolean
  onToggleRead: (item: FeedItem) => void
  onToggleShowEn: () => void
  onSelectTag?: (tag: string) => void
  onMobileBack?: () => void
  onItemUpdated?: (item: FeedItem) => void
}

function countNodes(node: CommentThread): number {
  return 1 + (node.replies ?? []).reduce((sum, r) => sum + countNodes(r), 0)
}

function collectAllIds(nodes: CommentThread[], out: string[] = []): string[] {
  for (const n of nodes) {
    out.push(n.id)
    if (n.replies?.length) collectAllIds(n.replies, out)
  }
  return out
}

function CommentNode({
  node, collapsed, showEn, onToggle,
}: {
  node: CommentThread
  collapsed: Set<string>
  showEn: boolean
  onToggle: (id: string) => void
}) {
  const isClosed = collapsed.has(node.id)
  const replies = node.replies ?? []

  return (
    <div className="hn-node">
      <div className="hn-node-head">
        <button type="button" className="hn-toggle" onClick={() => onToggle(node.id)}>
          {isClosed ? '[+]' : '[−]'}
        </button>
        <span className="hn-author">@{node.author}</span>
        <Time iso={node.created_at} className="tnum" />
        <a
          href={`https://news.ycombinator.com/item?id=${encodeURIComponent(node.id)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="hn-ext"
          title="在 HN 查看该评论"
        >
          ↗
        </a>
        {isClosed && <span>({countNodes(node)} 条已折叠)</span>}
      </div>
      {!isClosed && (
        <>
          <div className="hn-text">{node.zh}</div>
          {showEn && node.en && <div className="hn-en">{node.en}</div>}
          {replies.length > 0 && (
            <div className="hn-children">
              {replies.map((r) => (
                <CommentNode key={r.id} node={r} collapsed={collapsed} showEn={showEn} onToggle={onToggle} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}

export function DeepSheet({
  item, activeTag, isRead, hideReadToggle = false, showEn, standalone = false,
  onToggleRead, onToggleShowEn, onSelectTag, onMobileBack, onItemUpdated,
}: DeepSheetProps) {
  const scrollRef = useRef<HTMLElement>(null)
  const fullCacheRef = useRef<Map<string, { sig: string; threads: CommentThread[] }>>(new Map())
  const [adminToken] = useAdminToken()

  const [progress, setProgress] = useState(0)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set())
  const [copied, setCopied] = useState(false)
  const [commentMode, setCommentMode] = useState<'full' | 'featured'>(() =>
    item && item.full_comments_count > 0 ? 'full' : 'featured',
  )
  const [fullThreads, setFullThreads] = useState<CommentThread[]>(() => item?.full_threads ?? [])
  const [loadingFull, setLoadingFull] = useState(false)

  const [activeJob, setActiveJob] = useState<ManualJobRecord | null>(null)
  const [triggerBusy, setTriggerBusy] = useState(false)
  const [jobError, setJobError] = useState<string | null>(null)
  const [justFinished, setJustFinished] = useState(false)

  const itemId = item?.id ?? null
  const fullCount = item?.full_comments_count ?? 0
  const fullSig = `${fullCount}:${item?.full_comments_updated_at ?? ''}`

  // Reset UI states when switching between stories; default to 'full' whenever full comments exist (A3)
  useEffect(() => {
    setCollapsed(new Set())
    setCollapsedGroups(new Set())
    setCopied(false)
    setProgress(0)
    setActiveJob(null)
    setTriggerBusy(false)
    setJobError(null)
    setJustFinished(false)
    setCommentMode(item && item.full_comments_count > 0 ? 'full' : 'featured')
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [itemId])

  // Load or hydrate full comment tree when item has full comments
  useEffect(() => {
    if (!item || item.full_comments_count <= 0) {
      setFullThreads([])
      setLoadingFull(false)
      return
    }
    if (item.full_threads?.length) {
      fullCacheRef.current.set(item.id, { sig: fullSig, threads: item.full_threads })
      setFullThreads(item.full_threads)
      setLoadingFull(false)
      return
    }
    const cached = fullCacheRef.current.get(item.id)
    if (cached && cached.sig === fullSig) {
      setFullThreads(cached.threads)
      setLoadingFull(false)
      return
    }

    let cancelled = false
    setLoadingFull(true)
    fetchFullComments({ data: { id: item.id } })
      .then((threads) => {
        if (cancelled) return
        fullCacheRef.current.set(item.id, { sig: fullSig, threads })
        setFullThreads(threads)
      })
      .catch(() => {
        if (!cancelled) setFullThreads([])
      })
      .finally(() => {
        if (!cancelled) setLoadingFull(false)
      })

    return () => {
      cancelled = true
    }
  }, [itemId, fullSig, item?.full_threads])

  // Silent admin check: resume tracking an in-flight job if admin reloads or returns to this story
  useEffect(() => {
    if (!adminToken || !itemId) return
    let cancelled = false
    fetch(`/api/admin/job?item_id=${encodeURIComponent(itemId)}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    })
      .then((r) => (r.ok ? (r.json() as Promise<{ job: ManualJobRecord | null }>) : null))
      .then((data) => {
        if (cancelled || !data?.job) return
        if (data.job.status === 'queued' || data.job.status === 'running') {
          setActiveJob(data.job)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [adminToken, itemId])

  // Poll active job status until done or error
  useEffect(() => {
    if (!adminToken || !activeJob || !itemId) return
    if (activeJob.status !== 'queued' && activeJob.status !== 'running') return

    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/admin/job?id=${activeJob.id}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
        if (!res.ok) return
        const data = (await res.json()) as { job: ManualJobRecord | null }
        const nextJob = data.job
        if (!nextJob) return
        setActiveJob(nextJob)

        if (nextJob.status === 'done') {
          const fresh = await fetchItemById({ data: { id: itemId } })
          if (fresh) {
            if (fresh.full_threads?.length) {
              const sig = `${fresh.full_comments_count}:${fresh.full_comments_updated_at ?? ''}`
              fullCacheRef.current.set(fresh.id, { sig, threads: fresh.full_threads })
              setFullThreads(fresh.full_threads)
            }
            setCommentMode('full')
            onItemUpdated?.(fresh)
          }
          setJustFinished(true)
          window.setTimeout(() => setJustFinished(false), 3500)
        } else if (nextJob.status === 'error') {
          setJobError(nextJob.message || '深读完整评论抓取失败')
        }
      } catch {}
    }, 3500)

    return () => window.clearInterval(timer)
  }, [adminToken, activeJob?.id, activeJob?.status, itemId, onItemUpdated])

  if (!item) {
    return (
      <div className="sheet-wrap">
        <div className="empty-state">在左侧电讯流选择一篇开始阅读。</div>
      </div>
    )
  }

  const hasFull = item.full_comments_count > 0 || fullThreads.length > 0
  const isFullMode = hasFull && commentMode === 'full'
  const newCommentsDelta = hasFull ? Math.max(0, item.num_comments - item.full_comments_count) : 0
  const pointThreads = item.featured_threads.filter((n) => n.stance || n.summary_zh)
  const hasPoints = pointThreads.length > 0
  const allGroupsClosed = hasPoints && pointThreads.every((n) => collapsedGroups.has(n.id))
  const allFullRootsClosed = fullThreads.length > 0 && fullThreads.every((n) => collapsed.has(n.id))
  const jobInFlight = Boolean(activeJob && (activeJob.status === 'queued' || activeJob.status === 'running'))

  const toggleIn = (setter: typeof setCollapsed, id: string) =>
    setter((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const toggleComment = (id: string) => toggleIn(setCollapsed, id)
  const toggleGroup = (id: string) => toggleIn(setCollapsedGroups, id)

  const toggleAllGroups = () => {
    setCollapsedGroups(allGroupsClosed ? new Set() : new Set(pointThreads.map((n) => n.id)))
  }

  const toggleAllFullRoots = () => {
    if (allFullRootsClosed) {
      setCollapsed(new Set())
    } else {
      setCollapsed(new Set(collectAllIds(fullThreads.map((r) => ({ ...r, replies: [] })))))
    }
  }

  const triggerFullComments = async () => {
    if (!adminToken || triggerBusy || jobInFlight) return
    setTriggerBusy(true)
    setJobError(null)
    setJustFinished(false)
    try {
      const res = await fetch('/api/admin/trigger', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ type: 'full_comments', target: item.external_id }),
      })
      const payload = (await res.json().catch(() => ({}))) as { job?: ManualJobRecord; error?: string }
      if (!res.ok) {
        if (res.status === 401) {
          setJobError('管理口令无效或已过期，请前往 /admin 重新登录。')
        } else {
          setJobError(payload.error || `触发失败 (HTTP ${res.status})`)
        }
        return
      }
      if (payload.job) setActiveJob(payload.job)
    } catch (err) {
      setJobError(`网络请求失败: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setTriggerBusy(false)
    }
  }

  const adminBtnLabel = () => {
    if (triggerBusy) return '提交中…'
    if (activeJob?.status === 'queued') return '排队中…'
    if (activeJob?.status === 'running') {
      if (activeJob.progress_total > 0 && activeJob.progress_done > 0) {
        return `翻译中 ${activeJob.progress_done}/${activeJob.progress_total}…`
      }
      return '深读抓取中…'
    }
    if (justFinished) return '深读已更新'
    if (hasFull && newCommentsDelta > 0) return `更新深读 (+${newCommentsDelta})`
    return hasFull ? '刷新深读' : '开启深读'
  }

  const copyPermalink = () => {
    navigator.clipboard?.writeText(`${window.location.origin}/post/${encodeURIComponent(item.id)}`).catch(() => {})
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1800)
  }

  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const max = el.scrollHeight - el.clientHeight
    setProgress(max > 4 ? Math.min(100, Math.round((el.scrollTop / max) * 100)) : 0)
  }

  const displayedFullCount = item.full_comments_count || fullThreads.reduce((s, n) => s + countNodes(n), 0)

  const body = (
    <article className="sheet-inner" key={item.id}>
      {onMobileBack && (
        <button type="button" className="mobile-back" onClick={onMobileBack}>← 返回电讯流</button>
      )}

      <div className="band-header">
        <div className="band-eyebrow">
          <div className="row-wrap">
            <span className="tag-inline accent">{getCategoryShortLabel(item.category)}</span>
            {item.hn_type !== 'story' && (
              <span className="tag-inline">
                {item.hn_type === 'show_hn' ? 'Show HN' : item.hn_type === 'ask_hn' ? 'Ask HN' : 'Poll'}
              </span>
            )}
            {item.extraction_status === 'pdf' && <span className="tag-inline">PDF</span>}
            {item.extraction_status === 'github' && <span className="tag-inline">GitHub</span>}
            {item.extraction_status === 'restricted' && <span className="tag-inline warn">仅评论</span>}
            {hasFull && <span className="tag-inline accent">深读</span>}
            {hasFull && newCommentsDelta > 0 && <span className="tag-inline warn">+{newCommentsDelta} 新评</span>}
            {!hasFull && item.comment_refresh_count > 0 && <span className="tag-inline">评论已更新</span>}
            {item.author && <span>@{item.author}</span>}
          </div>
          <Time iso={item.published_at} mode="full" className="tnum" />
        </div>

        <h1 className="sheet-h1">{item.title_zh}</h1>
        <div className="sheet-en">{item.title_original}</div>
        <p className="sheet-tldr">{item.tldr_zh}</p>

        <div className="sheet-actions">
          <div className="sheet-metrics tnum">
            <strong className="sheet-pts">{item.score} pts</strong>
            <span>{item.num_comments} replies</span>
            <span>{item.domain || 'news.ycombinator.com'}</span>
          </div>
          <div className="row-wrap">
            {item.url && (
              <a className="act-primary" href={item.url} target="_blank" rel="noopener noreferrer">
                阅读原文 <ArrowUpRightIcon />
              </a>
            )}
            <a className="act-btn" href={item.discussion_url} target="_blank" rel="noopener noreferrer">
              HN 讨论 <ArrowUpRightIcon />
            </a>
            <button type="button" className={`act-btn ${copied ? 'active' : ''}`} onClick={copyPermalink}>
              {copied ? '已复制' : '链接'}
            </button>
            {!hideReadToggle && (
              <button type="button" className="act-btn" onClick={() => onToggleRead(item)}>
                {isRead ? '标未读' : '标已读'}
              </button>
            )}
            {!standalone && (
              <Link to="/post/$id" params={{ id: item.id }} className="act-btn">独立页</Link>
            )}
          </div>
        </div>
      </div>

      <section className="band-section">
        <div className="sec-bar">
          <span>原文核心要点</span>
          <span>{item.domain || 'HN'}</span>
        </div>
        {item.extraction_status === 'restricted' || !item.article_points_zh.length ? (
          <div className="warn-inline">
            {item.extraction_reason === 'media_only'
              ? '原链接为视频或多媒体内容，暂无文字摘要，可参考下方 HN 讨论。'
              : '原网页暂无法直接读取（可能设有付费墙或访问限制），可参考下方 HN 讨论或点击「阅读原文」查看。'}
          </div>
        ) : (
          <ol className="pts-ol">
            {item.article_points_zh.map((pt, i) => (
              <li key={i}><span className="pts-n">{String(i + 1).padStart(2, '0')}</span><span>{pt}</span></li>
            ))}
          </ol>
        )}
        {item.tags.length > 0 && (
          <div className="row-wrap sheet-tags">
            {item.tags.map((tag) =>
              onSelectTag ? (
                <button key={tag} type="button" className={`tag-inline ${activeTag?.toLowerCase() === tag.toLowerCase() ? 'accent' : ''}`} onClick={() => onSelectTag(tag)}>
                  #{tag}
                </button>
              ) : (
                <Link key={tag} to="/" search={{ tag }} className="tag-inline">#{tag}</Link>
              ),
            )}
          </div>
        )}
      </section>

      <section className="band-threads">
        <div className="sec-bar">
          <div className="row-wrap">
            {hasFull ? (
              <div className="mode-switch" role="tablist" aria-label="评论视图模式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={isFullMode}
                  className={`mode-tab ${isFullMode ? 'active' : ''}`}
                  onClick={() => setCommentMode('full')}
                >
                  完整评论 ({displayedFullCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={!isFullMode}
                  className={`mode-tab ${!isFullMode ? 'active' : ''}`}
                  onClick={() => setCommentMode('featured')}
                >
                  精选观点 ({item.featured_threads.length})
                </button>
              </div>
            ) : (
              <span>HN 社区讨论</span>
            )}
          </div>

          <div className="row-wrap sec-bar-actions">
            {adminToken && (
              <button
                type="button"
                className={`nav-btn admin-trig ${jobInFlight || justFinished ? 'active' : ''}`}
                disabled={triggerBusy || jobInFlight}
                onClick={() => void triggerFullComments()}
              >
                {adminBtnLabel()}
              </button>
            )}
            {isFullMode ? (
              fullThreads.length > 0 && (
                <button type="button" className={`nav-btn ${allFullRootsClosed ? 'active' : ''}`} onClick={toggleAllFullRoots}>
                  {allFullRootsClosed ? '展开顶层' : '折叠顶层'}
                </button>
              )
            ) : (
              hasPoints && (
                <button type="button" className={`nav-btn ${allGroupsClosed ? 'active' : ''}`} onClick={toggleAllGroups}>
                  {allGroupsClosed ? '展开对话' : '仅看观点'}
                </button>
              )
            )}
            {(isFullMode ? fullThreads.length > 0 : item.featured_threads.length > 0) && (
              <button type="button" className={`nav-btn ${showEn ? 'active' : ''}`} onClick={onToggleShowEn}>
                {showEn ? '隐藏英文' : '中英对照'}
              </button>
            )}
            <a className="tnum accent-link" href={item.discussion_url} target="_blank" rel="noopener noreferrer">
              HN 原帖 ({item.num_comments}) ↗
            </a>
          </div>
        </div>

        {jobError && (
          <div className="warn-inline" style={{ marginBottom: 14 }}>
            {jobError}
          </div>
        )}

        {item.comment_consensus_zh && (
          <p className="consensus-p">{item.comment_consensus_zh}</p>
        )}

        {isFullMode && item.full_comments_updated_at && (
          <div className="deep-meta-line muted tnum">
            <span>深读快照更新于 <Time iso={item.full_comments_updated_at} mode="full" /></span>
            {newCommentsDelta > 0 && (
              <span className="accent-link">· HN 原帖新增约 {newCommentsDelta} 条评论</span>
            )}
          </div>
        )}

        {isFullMode ? (
          loadingFull && !fullThreads.length ? (
            <div className="muted sheet-empty">正在加载完整双语评论树…</div>
          ) : fullThreads.length > 0 ? (
            <div className="thread-groups">
              {fullThreads.map((n) => (
                <div key={n.id} className="thread-group">
                  <CommentNode node={n} collapsed={collapsed} showEn={showEn} onToggle={toggleComment} />
                </div>
              ))}
            </div>
          ) : (
            <div className="muted sheet-empty">该帖暂无有效评论。</div>
          )
        ) : item.featured_threads.length > 0 ? (
          <div className="thread-groups">
            {item.featured_threads.map((n, i) => {
              const hasPoint = Boolean(n.stance || n.summary_zh)
              const groupClosed = hasPoint && collapsedGroups.has(n.id)
              const totalInThread = countNodes(n)
              return (
                <div key={n.id} className="thread-group">
                  {hasPoint && (
                    <button
                      type="button"
                      className="thread-point"
                      onClick={() => toggleGroup(n.id)}
                      aria-expanded={!groupClosed}
                    >
                      <span className="pts-n">{String(i + 1).padStart(2, '0')}</span>
                      <span className="thread-point-body">
                        {n.stance && <span className={`stance-pill ${n.stance}`}>{STANCE_LABELS[n.stance]}</span>}
                        {n.summary_zh && <span className="thread-summary">{n.summary_zh}</span>}
                      </span>
                      <span className="thread-toggle-meta tnum">{totalInThread} 条 {groupClosed ? '▸' : '▾'}</span>
                    </button>
                  )}
                  {!groupClosed && (
                    <div className={hasPoint ? 'thread-body' : undefined}>
                      <CommentNode node={n} collapsed={collapsed} showEn={showEn} onToggle={toggleComment} />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ) : (
          <div className="muted sheet-empty">暂无精选讨论，点击右上角前往 HN 查看实时评论。</div>
        )}
      </section>
    </article>
  )

  return standalone ? body : (
    <div className="sheet-wrap">
      <div className="read-progress" style={{ width: `${progress}%` }} />
      <main className="sheet-col no-scroll" ref={scrollRef} onScroll={onScroll}>{body}</main>
    </div>
  )
}
