import handler from '@tanstack/react-start/server-entry'

interface CronEnv extends Env {
  GITHUB_DISPATCH_TOKEN?: string
  GITHUB_DISPATCH_REPO?: string
  GITHUB_DISPATCH_WORKFLOW?: string
  GITHUB_DISPATCH_REF?: string
}

export default {
  fetch(request: Request) {
    return handler.fetch(request)
  },
  async scheduled(_controller: ScheduledController, env: CronEnv) {
    if (!env.GITHUB_DISPATCH_TOKEN) {
      console.warn('GITHUB_DISPATCH_TOKEN not set; skipping scheduled dispatch')
      return
    }
    const repo = env.GITHUB_DISPATCH_REPO || 'ngtrio/hn'
    const workflow = env.GITHUB_DISPATCH_WORKFLOW || 'sync-hn.yml'
    const ref = env.GITHUB_DISPATCH_REF || 'main'
    const res = await fetch(
      `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/dispatches`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'hn-worker-cron',
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        body: JSON.stringify({ ref }),
      },
    )
    if (!res.ok) {
      console.error(`GitHub dispatch failed: ${res.status} ${await res.text()}`)
    }
  },
}
