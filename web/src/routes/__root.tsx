import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRoute,
} from '@tanstack/react-router'
import type { ReactNode } from 'react'
import appCss from '~/styles/app.css?url'

const THEME_INIT_SCRIPT = `(function(){try{var r=localStorage.getItem('hnfeed:v1:prefs');var t='light';if(r){var p=JSON.parse(r);if(p&&p.theme==='dark')t='dark';}else if(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches){t='dark';}document.documentElement.setAttribute('data-theme',t);}catch(e){}})();`

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'HN 深度电讯 — Hacker News 中文 AI 深度快读站' },
      {
        name: 'description',
        content: '面向中文技术读者的 Hacker News 深度快读站：中文导读、原文核心要点、社区共识交锋与高赞评论双语对照。',
      },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'alternate', type: 'application/atom+xml', title: 'HN 深度电讯 (Atom)', href: '/feed.xml' },
      { rel: 'alternate', type: 'application/feed+json', title: 'HN 深度电讯 (JSON Feed)', href: '/feed.json' },
    ],
  }),
  component: RootComponent,
})

function RootComponent() {
  return (
    <RootDocument>
      <Outlet />
    </RootDocument>
  )
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="zh-CN" data-theme="light" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  )
}
