import { getCategoryLabel, STANCE_LABELS } from './categories'
import { listItems } from './db'
import type { FeedItem } from './types'

const SITE = { title: 'HN 深度电讯', desc: 'Hacker News 中文 AI 深度快读站' }
const FEED_CACHE = 'public, s-maxage=300, stale-while-revalidate=600'
const postUrl = (base: string, externalId: string) => `${base}/post/${encodeURIComponent(externalId)}`
const escXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

function renderHtml(item: FeedItem, link: string): string {
  const out = [
    `<p><strong>${escXml(item.tldr_zh)}</strong></p>`,
    `<p><small>${escXml(item.title_original)} · ${item.score} pts · ${item.num_comments} replies · ${escXml(getCategoryLabel(item.category))}</small></p>`,
  ]
  if (item.article_points_zh.length) {
    out.push(`<h3>原文核心要点</h3><ul>${item.article_points_zh.map((p) => `<li>${escXml(p)}</li>`).join('')}</ul>`)
  } else if (item.extraction_status === 'restricted') {
    out.push('<p><em>原网页暂无法读取正文，以下内容整理自 HN 讨论。</em></p>')
  }
  if (item.comment_consensus_zh) out.push(`<h3>HN 社区讨论</h3><p>${escXml(item.comment_consensus_zh)}</p>`)
  const pointThreads = item.featured_threads.filter((t) => t.stance || t.summary_zh)
  if (pointThreads.length) {
    out.push(`<ul>${pointThreads.map((t) => `<li>${t.stance ? `<strong>[${escXml(STANCE_LABELS[t.stance])}]</strong> ` : ''}${escXml(t.summary_zh || t.zh)} — @${escXml(t.author)}</li>`).join('')}</ul>`)
  }
  const links = [
    item.url ? `<a href="${escXml(item.url)}">阅读原文</a>` : '',
    `<a href="${escXml(item.discussion_url)}">HN 讨论 (${item.num_comments})</a>`,
    `<a href="${escXml(link)}">站内深读页</a>`,
  ].filter(Boolean)
  out.push(`<p>${links.join(' · ')}</p>`)
  return out.join('\n')
}

export async function serveFeedResponse(
  request: Request,
  db: D1Database,
  configuredSiteUrl: string | undefined,
  format: 'atom' | 'json',
): Promise<Response> {
  const url = new URL(request.url)
  const t = url.searchParams.get('type')
  const { items } = await listItems(db, {
    type: t === 'show_hn' || t === 'ask_hn' || t === 'deep' ? t : 'all',
    cat: url.searchParams.get('cat') ?? undefined,
    tag: url.searchParams.get('tag') ?? undefined,
    limit: 50,
  })
  const base = (configuredSiteUrl || `${url.protocol}//${url.host}`).replace(/\/+$/, '')

  if (format === 'atom') {
    const updated = items[0]?.ingested_at ?? new Date().toISOString()
    const entries = items
      .map((item) => {
        const link = postUrl(base, item.external_id)
        return [
          '  <entry>',
          `    <id>${escXml(link)}</id>`,
          `    <title>${escXml(item.title_zh)}</title>`,
          `    <link rel="alternate" type="text/html" href="${escXml(link)}" />`,
          item.url ? `    <link rel="related" type="text/html" href="${escXml(item.url)}" />` : '',
          `    <published>${escXml(item.published_at)}</published>`,
          `    <updated>${escXml(item.ingested_at)}</updated>`,
          item.author ? `    <author><name>${escXml(item.author)}</name></author>` : '',
          `    <category term="${escXml(item.category)}" label="${escXml(getCategoryLabel(item.category))}" />`,
          `    <summary>${escXml(item.tldr_zh)}</summary>`,
          `    <content type="html">${escXml(renderHtml(item, link))}</content>`,
          '  </entry>',
        ].filter(Boolean).join('\n')
      })
      .join('\n')

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom">\n  <id>${escXml(base)}/</id>\n  <title>${SITE.title}</title>\n  <subtitle>${SITE.desc}</subtitle>\n  <icon>${escXml(base)}/favicon.ico</icon>\n  <link rel="self" type="application/atom+xml" href="${escXml(base)}/feed.xml" />\n  <link rel="alternate" type="text/html" href="${escXml(base)}/" />\n  <updated>${escXml(updated)}</updated>\n${entries}\n</feed>`
    return new Response(xml, { headers: { 'Content-Type': 'application/atom+xml; charset=utf-8', 'Cache-Control': FEED_CACHE } })
  }

  const body = {
    version: 'https://jsonfeed.org/version/1.1',
    title: SITE.title,
    home_page_url: `${base}/`,
    feed_url: `${base}/feed.json`,
    icon: `${base}/apple-touch-icon.png`,
    favicon: `${base}/favicon.ico`,
    description: SITE.desc,
    language: 'zh-Hans',
    items: items.map((item) => {
      const link = postUrl(base, item.external_id)
      return {
        id: link,
        url: item.url ?? item.discussion_url,
        external_url: item.discussion_url,
        title: item.title_zh,
        summary: item.tldr_zh,
        content_html: renderHtml(item, link),
        date_published: item.ingested_at,
        date_modified: item.metrics_updated_at,
        authors: item.author ? [{ name: item.author }] : [],
        tags: [item.category, ...item.tags],
        _score: item.score,
        _num_comments: item.num_comments,
        _category: item.category,
        _hn_type: item.hn_type,
        _extraction_status: item.extraction_status,
        _original_published: item.published_at,
        _translations: { en: { title: item.title_original }, 'zh-Hans': { title: item.title_zh, tldr: item.tldr_zh } },
        _links: [
          { url: item.discussion_url, name: `↑ ${item.score} HN Points (${item.num_comments} comments)` },
          { url: link, name: '站内深读页' },
        ],
      }
    }),
  }
  return new Response(JSON.stringify(body, null, 2), {
    headers: { 'Content-Type': 'application/feed+json; charset=utf-8', 'Cache-Control': FEED_CACHE },
  })
}
