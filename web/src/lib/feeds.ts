import { getCategoryLabel, STANCE_LABELS } from './categories'
import type { FeedItem } from './types'

function escXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function renderItemHtml(item: FeedItem, siteUrl: string): string {
  const permalink = `${siteUrl}/post/${encodeURIComponent(item.id)}`
  const parts: string[] = []
  parts.push(`<p><strong>${escXml(item.tldr_zh)}</strong></p>`)
  parts.push(
    `<p><small>${escXml(item.title_original)} · ${item.score} pts · ${item.num_comments} replies · ${escXml(getCategoryLabel(item.category))}</small></p>`,
  )

  if (item.article_points_zh.length > 0) {
    parts.push('<h3>原文核心要点</h3>')
    parts.push(
      `<ul>${item.article_points_zh.map((p) => `<li>${escXml(p)}</li>`).join('')}</ul>`,
    )
  } else if (item.extraction_status === 'restricted') {
    parts.push('<p><em>原文受限未抓取正文，以下内容基于 HN 社区讨论提炼。</em></p>')
  }

  if (item.comment_consensus_zh) {
    parts.push('<h3>HN 社区共识与交锋</h3>')
    parts.push(`<p>${escXml(item.comment_consensus_zh)}</p>`)
  }

  if (item.comment_perspectives.length > 0) {
    parts.push(
      `<ul>${item.comment_perspectives
        .map(
          (p) =>
            `<li>[${escXml(STANCE_LABELS[p.stance] ?? p.stance)}] ${escXml(p.summary_zh)} — @${escXml(p.author)}</li>`,
        )
        .join('')}</ul>`,
    )
  }

  const links: string[] = []
  if (item.url) links.push(`<a href="${escXml(item.url)}">阅读原文</a>`)
  links.push(`<a href="${escXml(item.discussion_url)}">HN 讨论 (${item.num_comments})</a>`)
  links.push(`<a href="${escXml(permalink)}">站内深读页</a>`)
  parts.push(`<p>${links.join(' · ')}</p>`)

  return parts.join('\n')
}

export function buildAtomFeed(
  items: FeedItem[],
  siteUrl: string,
  subtitle = 'Hacker News 中文 AI 深度快读站',
): string {
  const cleanBase = siteUrl.replace(/\/+$/, '')
  const updated = items[0]?.ingested_at ?? new Date().toISOString()

  const entries = items
    .map((item) => {
      const permalink = `${cleanBase}/post/${encodeURIComponent(item.id)}`
      const html = renderItemHtml(item, cleanBase)
      return [
        '  <entry>',
        `    <id>${escXml(permalink)}</id>`,
        `    <title>${escXml(item.title_zh)}</title>`,
        `    <link rel="alternate" type="text/html" href="${escXml(permalink)}" />`,
        item.url
          ? `    <link rel="related" type="text/html" href="${escXml(item.url)}" />`
          : '',
        `    <published>${escXml(item.published_at)}</published>`,
        `    <updated>${escXml(item.ingested_at)}</updated>`,
        item.author ? `    <author><name>${escXml(item.author)}</name></author>` : '',
        `    <category term="${escXml(item.category)}" label="${escXml(getCategoryLabel(item.category))}" />`,
        `    <summary>${escXml(item.tldr_zh)}</summary>`,
        `    <content type="html">${escXml(html)}</content>`,
        '  </entry>',
      ]
        .filter(Boolean)
        .join('\n')
    })
    .join('\n')

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <id>${escXml(cleanBase)}/</id>`,
    '  <title>HN 深度电讯</title>',
    `  <subtitle>${escXml(subtitle)}</subtitle>`,
    `  <link rel="self" type="application/atom+xml" href="${escXml(cleanBase)}/feed.xml" />`,
    `  <link rel="alternate" type="text/html" href="${escXml(cleanBase)}/" />`,
    `  <updated>${escXml(updated)}</updated>`,
    entries,
    '</feed>',
  ].join('\n')
}

export function buildJsonFeed(
  items: FeedItem[],
  siteUrl: string,
  description = 'Hacker News 中文 AI 深度快读站',
) {
  const cleanBase = siteUrl.replace(/\/+$/, '')
  return {
    version: 'https://jsonfeed.org/version/1.1',
    title: 'HN 深度电讯',
    home_page_url: `${cleanBase}/`,
    feed_url: `${cleanBase}/feed.json`,
    description,
    language: 'zh-Hans',
    items: items.map((item) => {
      const permalink = `${cleanBase}/post/${encodeURIComponent(item.id)}`
      return {
        id: permalink,
        url: item.url ?? item.discussion_url,
        external_url: item.discussion_url,
        title: item.title_zh,
        summary: item.tldr_zh,
        content_html: renderItemHtml(item, cleanBase),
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
        _translations: {
          en: { title: item.title_original },
          'zh-Hans': { title: item.title_zh, tldr: item.tldr_zh },
        },
        _links: [
          {
            url: item.discussion_url,
            name: `↑ ${item.score} HN Points (${item.num_comments} comments)`,
          },
          {
            url: permalink,
            name: '站内深读页',
          },
        ],
      }
    }),
  }
}
