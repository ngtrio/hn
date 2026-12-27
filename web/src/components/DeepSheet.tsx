import { Link } from '@tanstack/react-router'
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { getCategoryShortLabel, STANCE_LABELS } from '~/lib/categories'
import { adminFetch, scrollToTop, useAdminToken, useDismiss } from '~/lib/local-state'
import { fetchFullComments } from '~/lib/server-fns'
import type { CommentThread, FeedItem, ManualJobRecord } from '~/lib/types'
import { ArrowUpIcon, BilingualIcon, CheckIcon, CommentIcon, ExternalLinkIcon, LinkIcon, MoreIcon, ReadStateIcon } from './icons'
import { Time } from './Time'

interface DeepSheetProps {
  item: FeedItem | null
  activeTag?: string | null
  isRead: boolean
  hideReadToggle?: boolean
  showEn: boolean
  standalone?: boolean
  scrollTopSignal?: number
  onToggleRead: (item: FeedItem) => void
  onToggleShowEn: () => void
  onSelectTag?: (tag: string) => void
  onMobileBack?: () => void
}

const countNodes = (node: CommentThread): number => 1 + (node.replies ?? []).reduce((s, r) => s + countNodes(r), 0)

function CommentNode({
  node,
  collapsed,
  showEn,
  onToggle,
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
  item,
  activeTag,
  isRead,
  hideReadToggle = false,
  showEn,
  standalone = false,
  scrollTopSignal,
  onToggleRead,
  onToggleShowEn,
  onSelectTag,
  onMobileBack,
}: DeepSheetProps) {
  const scrollRef = useRef<HTMLElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const copyTimerRef = useRef<number | null>(null)
  const fullCacheRef = useRef<Map<string, { sig: string; threads: CommentThread[] }>>(new Map())
  const [adminToken] = useAdminToken()

  const [progress, setProgress] = useState(0)
  const [pastTitle, setPastTitle] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set())
  const [copied, setCopied] = useState(false)
  const [commentMode, setCommentMode] = useState<'full' | 'featured'>(() => (item && item.full_comments_count > 0 ? 'full' : 'featured'))
  const [fullThreads, setFullThreads] = useState<CommentThread[]>(() => item?.full_threads ?? [])
  const [loadingFull, setLoadingFull] = useState(false)
  const [triggerBusy, setTriggerBusy] = useState(false)
  const [triggerNotice, setTriggerNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const closeMenu = useCallback(() => setMenuOpen(false), [])
  useDismiss(menuOpen, menuRef, closeMenu)

  const itemId = item?.id ?? null
  const fullSig = `${item?.full_comments_count ?? 0}:${item?.full_comments_updated_at ?? ''}`

  const updateScroll = useCallback((top: number, max: number, threshold: number) => {
    setProgress(max > 4 ? Math.min(100, Math.round((top / max) * 100)) : 0)
    setPastTitle(top > threshold)
  }, [])

  const handleScrollTop = useCallback(
    () => scrollToTop(standalone ? window : scrollRef.current),
    [standalone],
  )

  useEffect(() => {
    if (!scrollTopSignal) return
    handleScrollTop()
  }, [scrollTopSignal, handleScrollTop])

  useEffect(() => {
    setCollapsed(new Set())
    setCollapsedGroups(new Set())
    setCopied(false)
    setMenuOpen(false)
    setProgress(0)
    setPastTitle(false)
    setTriggerBusy(false)
    setTriggerNotice(null)
    setCommentMode(item && item.full_comments_count > 0 ? 'full' : 'featured')
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [itemId])

  useEffect(() => () => { if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current) }, [])

  useEffect(() => {
    if (!standalone) return
    const onWinScroll = () => updateScroll(window.scrollY, document.documentElement.scrollHeight - window.innerHeight, 120)
    onWinScroll()
    window.addEventListener('scroll', onWinScroll, { passive: true })
    return () => window.removeEventListener('scroll', onWinScroll)
  }, [standalone, itemId, updateScroll])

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
        if (!cancelled) {
          fullCacheRef.current.set(item.id, { sig: fullSig, threads })
          setFullThreads(threads)
        }
      })
      .catch(() => {
        if (!cancelled) setFullThreads([])
      })
      .finally(() => {
        if (!cancelled) setLoadingFull(false)
      })
    return () => { cancelled = true }
  }, [itemId, fullSig, item?.full_threads])

  if (!item) return <div className="sheet-wrap"><div className="empty-state">在左侧电讯流选择一篇开始阅读。</div></div>

  const hasFull = item.full_comments_count > 0 || fullThreads.length > 0
  const isFullMode = hasFull && commentMode === 'full'
  const newCommentsDelta = hasFull ? Math.max(0, item.num_comments - item.full_comments_count) : 0
  const pointThreads = item.featured_threads.filter((n) => n.stance || n.summary_zh)
  const hasPoints = pointThreads.length > 0
  const allGroupsClosed = hasPoints && pointThreads.every((n) => collapsedGroups.has(n.id))
  const allFullRootsClosed = fullThreads.length > 0 && fullThreads.every((n) => collapsed.has(n.id))

  const toggleIn = (setter: typeof setCollapsed, id: string) =>
    setter((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })

  const triggerFullComments = async () => {
    if (!adminToken || triggerBusy) return
    setTriggerBusy(true)
    setTriggerNotice(null)
    try {
      const { ok, status, data } = await adminFetch<{ job?: ManualJobRecord; deduplicated?: boolean }>(
        adminToken,
        '/api/admin/trigger',
        { type: 'full_comments', target: item.external_id },
      )
      if (!ok) {
        setTriggerNotice({
          kind: 'err',
          text: status === 401 ? '验证已失效，请前往管理后台重新验证。' : data.error || `触发失败（HTTP ${status}）`,
        })
        return
      }
      setTriggerNotice({
        kind: 'ok',
        text: data.deduplicated
          ? `任务 #${data.job?.id} 正在处理中，稍后刷新查看。`
          : `已提交深读任务 #${data.job?.id}，约 1 分钟后刷新查看。`,
      })
    } catch (err) {
      setTriggerNotice({ kind: 'err', text: `网络请求失败：${err instanceof Error ? err.message : String(err)}` })
    } finally {
      setTriggerBusy(false)
    }
  }

  const adminMenuLabel = triggerBusy
    ? '提交中…'
    : hasFull && newCommentsDelta > 0
      ? `更新深读 (+${newCommentsDelta})`
      : hasFull
        ? '刷新深读'
        : '抓取深读'
  const displayedFullCount = item.full_comments_count || fullThreads.reduce((s, n) => s + countNodes(n), 0)

  const copyPermalink = () => {
    navigator.clipboard?.writeText(`${window.location.origin}/post/${encodeURIComponent(item.external_id)}`).catch(() => {})
    setCopied(true)
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800)
  }

  const metaParts: ReactNode[] = [
    item.hn_type !== 'story' && <span>{item.hn_type === 'show_hn' ? 'Show HN' : item.hn_type === 'ask_hn' ? 'Ask HN' : 'Poll'}</span>,
    item.extraction_status === 'pdf' && <span>PDF</span>,
    item.extraction_status === 'github' && <span>GitHub</span>,
    <strong key="pts" className="accent-link">{item.score} pts</strong>,
    <span key="cmts">{item.num_comments} 评</span>,
    item.domain && <span className="ellipsis">{item.domain}</span>,
    item.author && <span>@{item.author}</span>,
  ].filter(Boolean)

  const metaLine = (
    <>
      <span className="meta-cat">{getCategoryShortLabel(item.category)}</span>
      {item.extraction_status === 'restricted' && <span className="tag-inline warn">仅评论</span>}
      {metaParts.map((part, i) => <Fragment key={i}><span className="meta-sep">·</span>{part}</Fragment>)}
    </>
  )

  const toolbar = (
    <div className={`sheet-bar ${standalone ? 'sticky' : ''}`}>
      <div className="sheet-bar-left">
        {onMobileBack && <button type="button" className="sheet-mobile-back" onClick={onMobileBack}>← 返回</button>}
        {pastTitle ? (
          <button type="button" className="sheet-top-btn" title="回到顶部 (t)" aria-label="回到顶部" onClick={handleScrollTop}>
            <span className="sheet-top-ic" aria-hidden="true"><ArrowUpIcon size={11.5} /></span>
            <span className="sheet-mini-title ellipsis">{item.title_zh}</span>
            <span className="sheet-top-pct tnum">{progress}%</span>
          </button>
        ) : (
          <div className="meta-line sheet-bar-meta">
            {metaLine}
            <span className="meta-sep">·</span>
            <Time iso={item.published_at} mode="full" className="tnum" />
          </div>
        )}
      </div>
      <div className="sheet-bar-right">
        {item.url && (
          <a className="icon-btn sm tip" href={item.url} target="_blank" rel="noopener noreferrer" data-tip={item.domain ? `阅读原文 · ${item.domain} (o)` : '阅读原文 (o)'} aria-label="阅读原文">
            <ExternalLinkIcon />
          </a>
        )}
        <a className="icon-btn sm tip" href={item.discussion_url} target="_blank" rel="noopener noreferrer" data-tip={`HN 原帖讨论 (${item.num_comments} 条 · c)`} aria-label="打开 HN 原帖讨论">
          <CommentIcon />
        </a>
        <span className="mast-sep-sm" />
        <button type="button" className={`icon-btn sm tip ${showEn ? 'active' : ''}`} data-tip={showEn ? '隐藏评论英文' : '显示中英对照'} aria-label={showEn ? '隐藏评论英文' : '显示中英对照'} aria-pressed={showEn} onClick={onToggleShowEn}>
          <BilingualIcon />
        </button>
        {!hideReadToggle && (
          <button type="button" className={`icon-btn sm tip ${!isRead ? 'active' : ''}`} data-tip={isRead ? '标记未读 (u)' : '标记已读 (u)'} aria-label={isRead ? '标记未读' : '标记已读'} onClick={() => onToggleRead(item)}>
            <ReadStateIcon read={isRead} />
          </button>
        )}
        <button type="button" className={`icon-btn sm tip ${copied ? 'active' : ''}`} data-tip={copied ? '已复制链接' : '复制站内链接'} aria-label="复制站内链接" onClick={copyPermalink}>
          {copied ? <CheckIcon /> : <LinkIcon />}
        </button>
        {(!standalone || Boolean(adminToken)) && (
          <div ref={menuRef} className="menu-anchor">
            <button type="button" className={`icon-btn sm ${menuOpen ? 'active' : ''}`} aria-label="更多操作" aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}>
              <MoreIcon />
            </button>
            {menuOpen && (
              <div className="nav-menu">
                {!standalone && (
                  <Link to="/post/$id" params={{ id: item.external_id }} className="nav-menu-item" onClick={closeMenu}>
                    <span>独立页阅读</span><span className="nav-menu-meta">↗</span>
                  </Link>
                )}
                {adminToken && (
                  <>
                    {!standalone && <div className="nav-menu-div" />}
                    <button type="button" className="nav-menu-item" disabled={triggerBusy} onClick={() => { closeMenu(); void triggerFullComments() }}>
                      <span>{adminMenuLabel}</span><span className="nav-menu-meta">admin</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      <div className="sheet-progress" style={{ width: `${progress}%` }} />
    </div>
  )

  const deepMetaLine = isFullMode && item.full_comments_updated_at ? (
    <div className="deep-meta-line muted tnum">
      <span>深读快照更新于 <Time iso={item.full_comments_updated_at} mode="full" /></span>
      {newCommentsDelta > 0 && (
        <>
          <span className="meta-sep">·</span>
          {adminToken
            ? <button type="button" className="deep-meta-act tnum" disabled={triggerBusy} title="点击同步最新评论" onClick={() => void triggerFullComments()}>{triggerBusy ? '提交中…' : `+${newCommentsDelta} 新评 ↻`}</button>
            : <span className="accent-link">+{newCommentsDelta} 新评</span>}
        </>
      )}
    </div>
  ) : !hasFull && adminToken ? (
    <div className="deep-meta-line muted">
      <span>精选讨论</span><span className="meta-sep">·</span>
      <button type="button" className="deep-meta-act" disabled={triggerBusy} onClick={() => void triggerFullComments()}>
        {triggerBusy ? '提交中…' : '开启深读'}
      </button>
    </div>
  ) : null

  const body = (
    <article className="sheet-inner" key={item.id}>
      <div className="band-header">
        <div className="band-eyebrow">
          <div className="meta-line">{metaLine}</div>
          <Time iso={item.published_at} mode="full" className="tnum" />
        </div>
        <h1 className="sheet-h1">{item.title_zh}</h1>
        <div className="sheet-en">{item.title_original}</div>
        <p className="sheet-tldr">{item.tldr_zh}</p>
      </div>

      <section className="band-section">
        <div className="sec-bar"><span>原文核心要点</span></div>
        {item.extraction_status === 'restricted' || !item.article_points_zh.length ? (
          <div className="warn-inline">
            {item.extraction_reason === 'media_only'
              ? '原链接为视频或多媒体内容，暂无文字摘要，可参考下方 HN 讨论。'
              : '原网页暂无法直接读取（可能设有付费墙或访问限制），可参考下方 HN 讨论或点击顶栏原文图标查看。'}
          </div>
        ) : (
          <ol className="pts-ol">
            {item.article_points_zh.map((pt, i) => <li key={i}><span className="pts-n">{String(i + 1).padStart(2, '0')}</span><span>{pt}</span></li>)}
          </ol>
        )}
        {item.tags.length > 0 && (
          <div className="row-wrap sheet-tags">
            {item.tags.map((tag) =>
              onSelectTag ? (
                <button key={tag} type="button" className={`tag-plain ${activeTag?.toLowerCase() === tag.toLowerCase() ? 'active' : ''}`} onClick={() => onSelectTag(tag)}>#{tag}</button>
              ) : (
                <Link key={tag} to="/" search={{ tag }} className="tag-plain">#{tag}</Link>
              ),
            )}
          </div>
        )}
      </section>

      <section className="band-threads">
        <div className="threads-bar">
          {hasFull ? (
            <div className="sheet-utabs" role="tablist" aria-label="评论视图模式">
              <button type="button" role="tab" aria-selected={isFullMode} className={`sheet-utab ${isFullMode ? 'active' : ''}`} onClick={() => setCommentMode('full')}>
                <span>完整评论</span><span className="sheet-utab-n">{displayedFullCount}</span>
              </button>
              <button type="button" role="tab" aria-selected={!isFullMode} className={`sheet-utab ${!isFullMode ? 'active' : ''}`} onClick={() => setCommentMode('featured')}>
                <span>精选观点</span><span className="sheet-utab-n">{item.featured_threads.length}</span>
              </button>
            </div>
          ) : (
            <div className="sheet-utabs">
              <span className="sheet-utab active"><span>HN 社区讨论</span><span className="sheet-utab-n">{item.num_comments}</span></span>
            </div>
          )}

          {isFullMode ? (
            fullThreads.length > 0 && (
              <button type="button" className="nav-btn" onClick={() => setCollapsed(allFullRootsClosed ? new Set() : new Set(fullThreads.map((r) => r.id)))}>
                {allFullRootsClosed ? '展开顶层' : '折叠顶层'}
              </button>
            )
          ) : (
            hasPoints && (
              <button type="button" className="nav-btn" onClick={() => setCollapsedGroups(allGroupsClosed ? new Set() : new Set(pointThreads.map((n) => n.id)))}>
                {allGroupsClosed ? '展开对话' : '仅看观点'}
              </button>
            )
          )}
        </div>

        {triggerNotice && (
          <div className={triggerNotice.kind === 'err' ? 'warn-inline' : 'ok-inline'} style={{ marginBottom: 14 }}>
            <span>{triggerNotice.text}</span>
            {triggerNotice.kind === 'ok' && (
              <>
                {' '}
                <Link to="/admin" className="deep-meta-act">前往管理后台 ↗</Link>
              </>
            )}
          </div>
        )}
        {deepMetaLine}
        {item.comment_consensus_zh && <p className="consensus-p">{item.comment_consensus_zh}</p>}

        {isFullMode ? (
          loadingFull && !fullThreads.length ? (
            <div className="muted sheet-empty">正在加载完整双语评论树…</div>
          ) : fullThreads.length > 0 ? (
            <div className="thread-groups">
              {fullThreads.map((n) => (
                <div key={n.id} className="thread-group">
                  <CommentNode node={n} collapsed={collapsed} showEn={showEn} onToggle={(id) => toggleIn(setCollapsed, id)} />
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
              return (
                <div key={n.id} className="thread-group">
                  {hasPoint && (
                    <button type="button" className="thread-point" onClick={() => toggleIn(setCollapsedGroups, n.id)} aria-expanded={!groupClosed}>
                      <span className="pts-n">{String(i + 1).padStart(2, '0')}</span>
                      <span className="thread-point-body">
                        {n.stance && <span className={`stance-pill ${n.stance}`}>{STANCE_LABELS[n.stance]}</span>}
                        {n.summary_zh && <span className="thread-summary">{n.summary_zh}</span>}
                      </span>
                      <span className="thread-toggle-meta tnum">{countNodes(n)} 条 {groupClosed ? '▸' : '▾'}</span>
                    </button>
                  )}
                  {!groupClosed && (
                    <div className={hasPoint ? 'thread-body' : undefined}>
                      <CommentNode node={n} collapsed={collapsed} showEn={showEn} onToggle={(id) => toggleIn(setCollapsed, id)} />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ) : (
          <div className="muted sheet-empty">暂无精选讨论，点击顶栏讨论图标前往 HN 查看实时评论。</div>
        )}
      </section>
    </article>
  )

  return standalone ? (
    <>{toolbar}{body}</>
  ) : (
    <div className="sheet-wrap">
      {toolbar}
      <main
        className="sheet-col no-scroll"
        ref={scrollRef}
        onScroll={() => {
          const el = scrollRef.current
          if (el) updateScroll(el.scrollTop, el.scrollHeight - el.clientHeight, 88)
        }}
      >
        {body}
      </main>
    </div>
  )
}
