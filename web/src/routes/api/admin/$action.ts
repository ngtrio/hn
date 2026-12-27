import { createFileRoute } from '@tanstack/react-router'
import { env } from 'cloudflare:workers'
import { parseAuthorizedJson, verifyAdminAuth } from '~/lib/auth'
import {
  createManualJob,
  findActiveManualJob,
  getAdminOverviewData,
  getLatestJobForItem,
  getManualJobById,
  getTrackedDeepItems,
  saveCollectorSettings,
  updateItemsMetrics,
  updateManualJob,
} from '~/lib/db'
import type { AdminOverviewResponse, CollectorSettings } from '~/lib/types'

export function parseHnExternalId(raw: string): string | null {
  const s = raw.trim()
  if (!s) return null
  if (/^\d+$/.test(s)) return s
  const hnPrefix = /^hn:(\d+)$/i.exec(s)
  if (hnPrefix) return hnPrefix[1]

  let decoded = s
  try {
    decoded = decodeURIComponent(s)
  } catch {}

  const queryMatch = /[?&]id=(\d+)/i.exec(decoded)
  if (queryMatch) return queryMatch[1]
  const postMatch = /\/post\/hn:(\d+)/i.exec(decoded)
  if (postMatch) return postMatch[1]
  const itemPathMatch = /\/items?\/(\d+)/i.exec(decoded)
  if (itemPathMatch) return itemPathMatch[1]
  return null
}

async function dispatchGithubWorkflow(
  inputs: Record<string, string>,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const token = env.GITHUB_DISPATCH_TOKEN?.trim()
  if (!token) {
    return {
      ok: false,
      status: 503,
      error: '未配置 GITHUB_DISPATCH_TOKEN Secret，无法即时触发 GitHub Actions 工作流',
    }
  }
  const repo = (env.GITHUB_REPO || 'ngtrio/hn').trim()
  const workflow = (env.GITHUB_WORKFLOW || 'sync-hn.yml').trim()
  const ref = (env.GITHUB_REF || 'main').trim()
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
      body: JSON.stringify({ ref, inputs }),
    })
    if (res.status === 204 || res.ok) return { ok: true }
    const detail = (await res.text().catch(() => '')).slice(0, 240)
    return {
      ok: false,
      status: 502,
      error: `GitHub Actions 触发失败 (HTTP ${res.status})${detail ? `: ${detail}` : ''}`,
    }
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: `调用 GitHub API 失败: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

async function fetchLiveHnMetrics(
  externalIds: string[],
): Promise<Map<string, { score: number; num_comments: number }>> {
  const result = new Map<string, { score: number; num_comments: number }>()
  const unique = Array.from(new Set(externalIds.filter((s) => /^\d+$/.test(s))))
  if (!unique.length) return result

  // Batch lookup via Algolia search using story_<id> OR-tag groups (fast, ~1 request per 40 stories)
  for (let i = 0; i < unique.length; i += 40) {
    const chunk = unique.slice(i, i + 40)
    const tags = `(${chunk.map((id) => `story_${id}`).join(',')})`
    const url = `https://hn.algolia.com/api/v1/search?tags=${encodeURIComponent(tags)}&hitsPerPage=${chunk.length}`
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'hn-ngtrio-worker' } })
      if (!res.ok) continue
      const data = (await res.json()) as {
        hits?: Array<{ objectID?: string; points?: number | null; num_comments?: number | null }>
      }
      for (const hit of data.hits ?? []) {
        const oid = String(hit.objectID ?? '').trim()
        if (oid && chunk.includes(oid)) {
          result.set(oid, {
            score: Number(hit.points ?? 0),
            num_comments: Number(hit.num_comments ?? 0),
          })
        }
      }
    } catch {}
  }

  // Fallback for any item (e.g. poll or unindexed story) missed by search tags
  const missing = unique.filter((id) => !result.has(id)).slice(0, 15)
  await Promise.all(
    missing.map(async (id) => {
      try {
        const res = await fetch(`https://hn.algolia.com/api/v1/items/${id}`, {
          headers: { 'User-Agent': 'hn-ngtrio-worker' },
        })
        if (!res.ok) return
        const d = (await res.json()) as { points?: number | null; children?: unknown[] }
        const countChildren = (nodes: unknown[]): number => {
          let total = 0
          for (const n of nodes) {
            if (!n || typeof n !== 'object') continue
            const rec = n as { author?: unknown; text?: unknown; children?: unknown[] }
            if (rec.author && rec.text) total += 1
            if (Array.isArray(rec.children)) total += countChildren(rec.children)
          }
          return total
        }
        result.set(id, {
          score: Number(d.points ?? 0),
          num_comments: Array.isArray(d.children) ? countChildren(d.children) : 0,
        })
      } catch {}
    }),
  )
  return result
}

interface TriggerPayload {
  type?: 'full_comments' | 'sync_now'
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
          const data = await getAdminOverviewData(env.DB)
          const body: AdminOverviewResponse = {
            dispatchConfigured: Boolean(env.GITHUB_DISPATCH_TOKEN?.trim()),
            githubRepo: (env.GITHUB_REPO || 'ngtrio/hn').trim(),
            githubWorkflow: (env.GITHUB_WORKFLOW || 'sync-hn.yml').trim(),
            ...data,
          }
          return Response.json(body)
        }

        if (params.action === 'job') {
          const sp = new URL(request.url).searchParams
          const idParam = sp.get('id')
          const itemIdParam = sp.get('item_id')
          if (idParam && /^\d+$/.test(idParam)) {
            return Response.json({ job: await getManualJobById(env.DB, Number(idParam)) })
          }
          if (itemIdParam) {
            return Response.json({ job: await getLatestJobForItem(env.DB, itemIdParam) })
          }
          return Response.json({ error: 'Missing id or item_id' }, { status: 400 })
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
          const settings = await saveCollectorSettings(env.DB, parsed.data)
          return Response.json({ ok: true, settings })
        }

        if (params.action === 'refresh-tracked') {
          const authErr = verifyAdminAuth(request, env.ADMIN_TOKEN)
          if (authErr) return authErr
          const tracked = await getTrackedDeepItems(env.DB)
          const live = await fetchLiveHnMetrics(tracked.map((t) => t.external_id))
          const nowIso = new Date().toISOString()
          const updates: Array<{ id: string; score: number; num_comments: number; metrics_updated_at: string }> = []
          for (const item of tracked) {
            const m = live.get(item.external_id)
            if (!m) continue
            const nextComments = Math.max(m.num_comments, item.full_comments_count)
            if (m.score !== item.score || nextComments !== item.num_comments) {
              updates.push({ id: item.id, score: m.score, num_comments: nextComments, metrics_updated_at: nowIso })
            }
          }
          await updateItemsMetrics(env.DB, updates)
          const freshTracked = await getTrackedDeepItems(env.DB)
          const withNewComments = freshTracked.filter((t) => t.num_comments > t.full_comments_count).length
          return Response.json({
            ok: true,
            checked: tracked.length,
            updated: updates.length,
            withNewComments,
            trackedItems: freshTracked,
          })
        }

        if (params.action === 'trigger') {
          const parsed = await parseAuthorizedJson<TriggerPayload>(request, env.ADMIN_TOKEN, 'ADMIN_TOKEN')
          if (parsed.error) return parsed.error
          const jobType = parsed.data.type === 'sync_now' ? 'sync_now' : 'full_comments'

          if (jobType === 'sync_now') {
            const existing = await findActiveManualJob(env.DB, 'sync_now', null)
            if (existing) {
              return Response.json({ ok: true, job: existing, deduplicated: true })
            }
            const job = await createManualJob(env.DB, {
              jobType: 'sync_now',
              externalId: null,
              itemId: null,
              fullComments: false,
            })
            const limitStr =
              typeof parsed.data.limit === 'number' && parsed.data.limit > 0
                ? String(Math.min(100, Math.round(parsed.data.limit)))
                : ''
            const disp = await dispatchGithubWorkflow({
              job_id: String(job.id),
              ...(limitStr ? { limit: limitStr } : {}),
            })
            if (!disp.ok) {
              const failed = await updateManualJob(env.DB, {
                id: job.id,
                status: 'error',
                message: disp.error,
              })
              return Response.json({ error: disp.error, job: failed }, { status: disp.status })
            }
            return Response.json({ ok: true, job }, { status: 202 })
          }

          const extId = parseHnExternalId(parsed.data.target ?? '')
          if (!extId) {
            return Response.json(
              { error: '请输入有效的 Hacker News 帖子 ID 或讨论页链接（如 42501234 或 https://news.ycombinator.com/item?id=42501234）' },
              { status: 400 },
            )
          }
          const itemId = `hn:${extId}`
          const existing = await findActiveManualJob(env.DB, 'full_comments', itemId)
          if (existing) {
            return Response.json({ ok: true, job: existing, deduplicated: true })
          }

          const job = await createManualJob(env.DB, {
            jobType: 'full_comments',
            externalId: extId,
            itemId,
            fullComments: true,
          })
          const disp = await dispatchGithubWorkflow({
            item_id: extId,
            full_comments: 'true',
            job_id: String(job.id),
          })
          if (!disp.ok) {
            const failed = await updateManualJob(env.DB, {
              id: job.id,
              status: 'error',
              message: disp.error,
            })
            return Response.json({ error: disp.error, job: failed }, { status: disp.status })
          }
          return Response.json({ ok: true, job }, { status: 202 })
        }

        return new Response(null, { status: 404 })
      },
    },
  },
})
