import { createFileRoute } from '@tanstack/react-router'
import { env } from 'cloudflare:workers'
import { parseAuthorizedJson, verifyAdminAuth } from '~/lib/auth'
import {
  createManualJob,
  findActiveManualJob,
  getAdminOverviewData,
  saveCollectorSettings,
  updateManualJob,
} from '~/lib/db'
import type { AdminOverviewResponse, CollectorSettings, ManualJobType } from '~/lib/types'

const HN_ID_RE = /^(?:hn:)?(\d+)$|[?&]id=(\d+)|\/post\/hn:(\d+)|\/items?\/(\d+)/i

export function parseHnExternalId(raw: string): string | null {
  let s = raw.trim()
  if (!s) return null
  try {
    s = decodeURIComponent(s)
  } catch {}
  const m = HN_ID_RE.exec(s)
  return m ? (m[1] || m[2] || m[3] || m[4] || null) : null
}

async function dispatchGithubWorkflow(
  inputs: Record<string, string>,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const token = env.GITHUB_DISPATCH_TOKEN?.trim()
  if (!token) return { ok: false, status: 503, error: '未配置 GITHUB_DISPATCH_TOKEN Secret，无法即时触发 GitHub Actions 工作流' }
  const repo = (env.GITHUB_REPO || 'ngtrio/hn').trim()
  const workflow = (env.GITHUB_WORKFLOW || 'sync-hn.yml').trim()
  const url = `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'hn-ngtrio-worker',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({ ref: (env.GITHUB_REF || 'main').trim(), inputs }),
    })
    if (res.status === 204 || res.ok) return { ok: true }
    const detail = (await res.text().catch(() => '')).slice(0, 240)
    return { ok: false, status: 502, error: `GitHub Actions 触发失败 (HTTP ${res.status})${detail ? `: ${detail}` : ''}` }
  } catch (err) {
    return { ok: false, status: 502, error: `调用 GitHub API 失败: ${err instanceof Error ? err.message : String(err)}` }
  }
}

interface TriggerPayload {
  type?: ManualJobType
  target?: string
  limit?: number
}

export const Route = createFileRoute('/api/admin/$action')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const authErr = verifyAdminAuth(request, env.ADMIN_TOKEN)
        if (authErr) return authErr

        if (params.action === 'overview') {
          const body: AdminOverviewResponse = {
            dispatchConfigured: Boolean(env.GITHUB_DISPATCH_TOKEN?.trim()),
            githubRepo: (env.GITHUB_REPO || 'ngtrio/hn').trim(),
            githubWorkflow: (env.GITHUB_WORKFLOW || 'sync-hn.yml').trim(),
            ...(await getAdminOverviewData(env.DB)),
          }
          return Response.json(body)
        }

        return new Response(null, { status: 404 })
      },

      POST: async ({ request, params }) => {
        if (params.action === 'settings') {
          const parsed = await parseAuthorizedJson<Partial<Record<keyof CollectorSettings, unknown>>>(
            request,
            env.ADMIN_TOKEN,
            'ADMIN_TOKEN',
          )
          if (parsed.error) return parsed.error
          return Response.json({ ok: true, settings: await saveCollectorSettings(env.DB, parsed.data) })
        }

        if (params.action === 'trigger') {
          const parsed = await parseAuthorizedJson<TriggerPayload>(request, env.ADMIN_TOKEN, 'ADMIN_TOKEN')
          if (parsed.error) return parsed.error
          const jobType: ManualJobType = parsed.data.type === 'sync_now' ? 'sync_now' : 'full_comments'

          let externalId: string | null = null
          let itemId: string | null = null
          const inputs: Record<string, string> = {}

          if (jobType === 'sync_now') {
            if (typeof parsed.data.limit === 'number' && parsed.data.limit > 0) {
              inputs.limit = String(Math.min(100, Math.round(parsed.data.limit)))
            }
          } else {
            externalId = parseHnExternalId(parsed.data.target ?? '')
            if (!externalId) {
              return Response.json(
                { error: '请输入有效的 Hacker News 帖子 ID 或讨论页链接（如 42501234 或 https://news.ycombinator.com/item?id=42501234）' },
                { status: 400 },
              )
            }
            itemId = `hn:${externalId}`
            inputs.item_id = externalId
            inputs.full_comments = 'true'
          }

          const existing = await findActiveManualJob(env.DB, jobType, itemId)
          if (existing) return Response.json({ ok: true, job: existing, deduplicated: true })

          const job = await createManualJob(env.DB, { jobType, externalId, itemId })
          const disp = await dispatchGithubWorkflow({ ...inputs, job_id: String(job.id) })
          if (!disp.ok) {
            const failed = await updateManualJob(env.DB, { id: job.id, status: 'error', message: disp.error })
            return Response.json({ error: disp.error, job: failed }, { status: disp.status })
          }
          return Response.json({ ok: true, job }, { status: 202 })
        }

        return new Response(null, { status: 404 })
      },
    },
  },
})
