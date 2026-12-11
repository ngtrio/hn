import { Link } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { getCategoryShortLabel, STANCE_LABELS } from '~/lib/categories'
import type { CommentThread, FeedItem } from '~/lib/types'
import { ArrowUpRightIcon } from './icons'
import { Time } from './Time'

interface DeepSheetProps {
  item: FeedItem | null
  activeTag?: string | null
  isRead: boolean
  showEn: boolean
  standalone?: boolean
  onToggleRead: (item: FeedItem) => void
  onToggleShowEn: () => void
  onSelectTag?: (tag: string) => void
  onMobileBack?: () => void
}

function countNodes(node: CommentThread): number {
  return 1 + (node.replies ?? []).reduce((sum, r) => sum + countNodes(r), 0)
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
  item, activeTag, isRead, showEn, standalone = false,
  onToggleRead, onToggleShowEn, onSelectTag, onMobileBack,
}: DeepSheetProps) {
  const scrollRef = useRef<HTMLElement>(null)
  const [progress, setProgress] = useState(0)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set())
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    setCollapsed(new Set())
    setCollapsedGroups(new Set())
    setCopied(false)
    setProgress(0)
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [item?.id])

  if (!item) {
    return (
      <div className="sheet-wrap">
        <div className="empty-state">在左侧电讯流选择一篇开始阅读。</div>
      </div>
    )
  }

  const pointThreads = item.featured_threads.filter((n) => n.stance || n.topic_zh || n.summary_zh)
  const hasPoints = pointThreads.length > 0
  const allGroupsClosed = hasPoints && pointThreads.every((n) => collapsedGroups.has(n.id))

  const toggleComment = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const toggleGroup = (id: string) =>
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const toggleAllGroups = () => {
    setCollapsedGroups(allGroupsClosed ? new Set() : new Set(pointThreads.map((n) => n.id)))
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
            {item.comment_refresh_count > 0 && <span className="tag-inline">评论已更新</span>}
            {item.author && <span>@{item.author}</span>}
          </div>
          <Time iso={item.published_at} mode="full" className="tnum" />
        </div>

        <h1 className="sheet-h1">{item.title_zh}</h1>
        <div className="sheet-en">{item.title_original}</div>
        <p className="sheet-tldr">{item.tldr_zh}</p>

        <div className="sheet-actions">
          <div className="sheet-metrics tnum">
            <strong style={{ color: 'var(--accent)', fontSize: '13px' }}>{item.score} pts</strong>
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
            <button type="button" className="act-btn" onClick={() => onToggleRead(item)}>
              {isRead ? '标未读' : '标已读'}
            </button>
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
          <div className="row-wrap" style={{ marginTop: '12px' }}>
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
          <span>HN 社区讨论</span>
          <div className="row-wrap" style={{ gap: '8px', fontFamily: 'var(--font-sans)', fontWeight: 500 }}>
            {hasPoints && (
              <button type="button" className={`nav-btn ${allGroupsClosed ? 'active' : ''}`} onClick={toggleAllGroups}>
                {allGroupsClosed ? '展开对话' : '仅看观点'}
              </button>
            )}
            {item.featured_threads.length > 0 && (
              <button type="button" className={`nav-btn ${showEn ? 'active' : ''}`} onClick={onToggleShowEn}>
                {showEn ? '隐藏英文' : '中英对照'}
              </button>
            )}
            <a className="tnum" style={{ color: 'var(--accent)' }} href={item.discussion_url} target="_blank" rel="noopener noreferrer">
              全部 {item.num_comments} 条 ↗
            </a>
          </div>
        </div>

        {item.comment_consensus_zh && (
          <p className="consensus-p">{item.comment_consensus_zh}</p>
        )}

        {item.featured_threads.length > 0 ? (
          <div className="thread-groups">
            {item.featured_threads.map((n, i) => {
              const hasPoint = Boolean(n.stance || n.topic_zh || n.summary_zh)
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
                        {n.stance ? (
                          <span className={`stance-pill ${n.stance}`}>{STANCE_LABELS[n.stance]}</span>
                        ) : n.topic_zh ? (
                          <span className="stance-pill related">{n.topic_zh}</span>
                        ) : null}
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
          <div className="muted" style={{ fontSize: '12.5px' }}>暂无精选讨论，点击右上角前往 HN 查看实时评论。</div>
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
