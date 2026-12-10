import { Link } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { getCategoryShortLabel, STANCE_LABELS, type Stance } from '~/lib/categories'
import { formatDateTime, formatRelativeAge } from '~/lib/time'
import type { CommentThread, FeedItem } from '~/lib/types'
import { ArrowUpRightIcon, BookmarkIcon } from './icons'

interface DeepSheetProps {
  item: FeedItem | null
  activeTag?: string | null
  isBookmarked: boolean
  isRead: boolean
  standalone?: boolean
  onToggleBookmark: (item: FeedItem) => void
  onToggleRead: (item: FeedItem) => void
  onSelectTag?: (tag: string) => void
  onMobileBack?: () => void
}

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
  const isCollapsed = collapsed.has(node.id)
  const replies = node.replies ?? []
  const age = formatRelativeAge(node.created_at)

  return (
    <div className="hn-node">
      <div className="hn-node-head">
        <button type="button" className="hn-toggle" onClick={() => onToggle(node.id)}>
          {isCollapsed ? '[+]' : '[−]'}
        </button>
        <span className="hn-author">@{node.author}</span>
        {age && <span className="tnum">{age}</span>}
        {isCollapsed && <span>({replies.length + 1} 条已折叠)</span>}
      </div>
      {!isCollapsed && (
        <>
          <div className="hn-text">{node.zh}</div>
          {showEn && node.en && <div className="hn-en">{node.en}</div>}
          {replies.length > 0 && (
            <div className="hn-children">
              {replies.map((reply) => (
                <CommentNode
                  key={reply.id}
                  node={reply}
                  collapsed={collapsed}
                  showEn={showEn}
                  onToggle={onToggle}
                />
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
  isBookmarked,
  isRead,
  standalone = false,
  onToggleBookmark,
  onToggleRead,
  onSelectTag,
  onMobileBack,
}: DeepSheetProps) {
  const scrollRef = useRef<HTMLElement>(null)
  const [progress, setProgress] = useState(0)
  const [stanceFilter, setStanceFilter] = useState<'all' | Stance>('all')
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [showCommentEn, setShowCommentEn] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    setStanceFilter('all')
    setCollapsed(new Set())
    setCopied(false)
    setProgress(0)
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0
    }
  }, [item?.id])

  if (!item) {
    return (
      <div className="sheet-wrap">
        <div className="empty-state">在左侧电讯流选择一篇开始阅读。</div>
      </div>
    )
  }

  const stanceCounts: Partial<Record<Stance, number>> = {}
  for (const p of item.comment_perspectives) {
    stanceCounts[p.stance] = (stanceCounts[p.stance] ?? 0) + 1
  }
  const visiblePerspectives =
    stanceFilter === 'all'
      ? item.comment_perspectives
      : item.comment_perspectives.filter((p) => p.stance === stanceFilter)

  const handleToggleComment = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleCopyPermalink = () => {
    const url = `${window.location.origin}/post/${encodeURIComponent(item.id)}`
    navigator.clipboard?.writeText(url).catch(() => {})
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1800)
  }

  const handleScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const max = el.scrollHeight - el.clientHeight
    setProgress(max > 4 ? Math.min(100, Math.round((el.scrollTop / max) * 100)) : 0)
  }

  const body = (
    <article className="sheet-inner" key={item.id}>
      {onMobileBack && (
        <button type="button" className="mobile-back" onClick={onMobileBack}>
          ← 返回电讯流
        </button>
      )}

      {/* Band 1: Header */}
      <div className="band-header">
        <div className="band-eyebrow">
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <span className="tag-inline accent">{getCategoryShortLabel(item.category)}</span>
            {item.hn_type !== 'story' && (
              <span className="tag-inline">
                {item.hn_type === 'show_hn'
                  ? 'Show HN'
                  : item.hn_type === 'ask_hn'
                    ? 'Ask HN'
                    : 'Poll'}
              </span>
            )}
            <span className={`tag-inline ${item.extraction_status === 'restricted' ? 'warn' : ''}`}>
              {item.extraction_status.toUpperCase()}
            </span>
            {item.comment_refresh_count > 0 && (
              <span className="tag-inline">评论已二次提炼</span>
            )}
            {item.author && <span>@{item.author}</span>}
          </div>
          <span>{formatDateTime(item.ingested_at)}</span>
        </div>

        <h1 className="sheet-h1">{item.title_zh}</h1>
        <div className="sheet-en">{item.title_original}</div>
        <p className="sheet-tldr">{item.tldr_zh}</p>

        <div className="sheet-actions">
          <div
            className="tnum"
            style={{
              display: 'flex',
              gap: '12px',
              fontSize: '12px',
              color: 'var(--ink-3)',
              alignItems: 'center',
              flexWrap: 'wrap',
            }}
          >
            <strong style={{ color: 'var(--accent)', fontSize: '13px' }}>{item.score} pts</strong>
            <span>{item.num_comments} replies</span>
            <span>{item.domain || 'news.ycombinator.com'}</span>
          </div>

          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            {item.url && (
              <a
                className="act-primary"
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                阅读原文 <ArrowUpRightIcon />
              </a>
            )}
            <a
              className="act-btn"
              href={item.discussion_url}
              target="_blank"
              rel="noopener noreferrer"
            >
              HN 讨论 <ArrowUpRightIcon />
            </a>
            <button
              type="button"
              className={`act-btn ${isBookmarked ? 'active' : ''}`}
              onClick={() => onToggleBookmark(item)}
            >
              <BookmarkIcon filled={isBookmarked} /> {isBookmarked ? '已收藏' : '收藏'}
            </button>
            <button
              type="button"
              className={`act-btn ${copied ? 'active' : ''}`}
              onClick={handleCopyPermalink}
            >
              {copied ? '已复制' : '链接'}
            </button>
            <button
              type="button"
              className="act-btn"
              onClick={() => onToggleRead(item)}
            >
              {isRead ? '标未读' : '标已读'}
            </button>
            {!standalone && (
              <Link
                to="/post/$id"
                params={{ id: item.id }}
                className="act-btn"
                title="独立永久页"
              >
                独立页
              </Link>
            )}
          </div>
        </div>
      </div>

      {/* Band 2: 2-Column Breakdown */}
      <div className="band-split">
        <section className="band-cell">
          <div className="sec-bar">
            <span>原文核心要点</span>
            <span>{item.domain || 'HN'}</span>
          </div>
          {item.extraction_status === 'restricted' || item.article_points_zh.length === 0 ? (
            <div className="warn-inline">
              <strong>诚实降级 · 未抓取正文</strong>
              <br />
              链接为
              {item.extraction_reason === 'media_only'
                ? '视频/多媒体内容'
                : '付费墙或访问限制页面'}
              ，禁用模型脑补，请阅读右栏与下方真实 HN 社区讨论。
            </div>
          ) : (
            <ol className="pts-ol">
              {item.article_points_zh.map((point, idx) => (
                <li key={idx}>
                  <span className="pts-n">{String(idx + 1).padStart(2, '0')}</span>
                  <span>{point}</span>
                </li>
              ))}
            </ol>
          )}
          {item.tags.length > 0 && (
            <div style={{ marginTop: '12px', display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              {item.tags.map((tag) =>
                onSelectTag ? (
                  <button
                    key={tag}
                    type="button"
                    className={`tag-inline ${activeTag?.toLowerCase() === tag.toLowerCase() ? 'accent' : ''}`}
                    onClick={() => onSelectTag(tag)}
                  >
                    #{tag}
                  </button>
                ) : (
                  <Link
                    key={tag}
                    to="/"
                    search={{ tag }}
                    className="tag-inline"
                  >
                    #{tag}
                  </Link>
                ),
              )}
            </div>
          )}
        </section>

        <section className="band-cell">
          <div className="sec-bar">
            <span>HN 社区共识与交锋</span>
            <div style={{ display: 'flex', gap: '3px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`nav-btn ${stanceFilter === 'all' ? 'active' : ''}`}
                style={{ padding: '0 4px', fontSize: '10.5px' }}
                onClick={() => setStanceFilter('all')}
              >
                全
              </button>
              {(Object.entries(stanceCounts) as Array<[Stance, number]>).map(([st, cnt]) => (
                <button
                  key={st}
                  type="button"
                  className={`nav-btn ${stanceFilter === st ? 'active' : ''}`}
                  style={{ padding: '0 4px', fontSize: '10.5px' }}
                  onClick={() => setStanceFilter(st)}
                >
                  {STANCE_LABELS[st]}
                  {cnt}
                </button>
              ))}
            </div>
          </div>

          {item.comment_consensus_zh ? (
            <p style={{ fontSize: '13px', fontWeight: 550, lineHeight: 1.58, marginBottom: '8px' }}>
              {item.comment_consensus_zh}
            </p>
          ) : (
            <p className="muted" style={{ fontSize: '12.5px', marginBottom: '8px' }}>
              暂无社区讨论总结。
            </p>
          )}

          <div>
            {visiblePerspectives.map((p, idx) => (
              <div key={`${p.comment_id}-${idx}`} className="persp-row">
                <span className={`stance-pill ${p.stance}`}>
                  {STANCE_LABELS[p.stance] ?? p.stance}
                </span>
                {p.summary_zh}
                <span className="tnum muted" style={{ fontSize: '11px', marginLeft: '4px' }}>
                  — @{p.author}
                  {p.comment_id && (
                    <a
                      href={`https://news.ycombinator.com/item?id=${encodeURIComponent(p.comment_id)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ color: 'var(--accent)', marginLeft: '3px' }}
                    >
                      ↗
                    </a>
                  )}
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Band 3: Real HN Comment Threads */}
      <section className="band-threads">
        <div className="sec-bar">
          <span>HN 高赞真实评论楼层</span>
          <div
            style={{
              display: 'flex',
              gap: '10px',
              alignItems: 'center',
              fontFamily: 'var(--font-sans)',
              fontWeight: 500,
            }}
          >
            {item.featured_threads.length > 0 && (
              <button
                type="button"
                className={`nav-btn ${showCommentEn ? 'active' : ''}`}
                onClick={() => setShowCommentEn((v) => !v)}
              >
                {showCommentEn ? '隐藏英文' : '中英对照'}
              </button>
            )}
            <a
              className="tnum"
              style={{ color: 'var(--accent)' }}
              href={item.discussion_url}
              target="_blank"
              rel="noopener noreferrer"
            >
              全部 {item.num_comments} 条 ↗
            </a>
          </div>
        </div>

        {item.featured_threads.length > 0 ? (
          <div className="hn-tree">
            {item.featured_threads.map((node) => (
              <CommentNode
                key={node.id}
                node={node}
                collapsed={collapsed}
                showEn={showCommentEn}
                onToggle={handleToggleComment}
              />
            ))}
          </div>
        ) : (
          <div className="muted" style={{ fontSize: '12.5px' }}>
            暂无高赞评论楼层，点击右上角前往 HN 查看实时讨论。
          </div>
        )}
      </section>
    </article>
  )

  if (standalone) {
    return body
  }

  return (
    <div className="sheet-wrap">
      <div className="read-progress" style={{ width: `${progress}%` }} />
      <main className="sheet-col no-scroll" ref={scrollRef} onScroll={handleScroll}>
        {body}
      </main>
    </div>
  )
}
