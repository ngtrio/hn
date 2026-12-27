import { createFileRoute } from '@tanstack/react-router'
import { env } from 'cloudflare:workers'
import { parseAuthorizedJson, verifyInternalAuth } from '~/lib/auth'
import {
  getCollectorSettings,
  getFullCommentsByItemId,
  getInternalState,
  getTrackedDeepItems,
  ingestBatch,
  recordSyncRun,
  updateManualJob,
} from '~/lib/db'
import type { IngestBatchPayload, InternalJobUpdateInput, SyncRunInput } from '~/lib/types'

export const Route = createFileRoute('/api/internal/$action')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const authErr = verifyInternalAuth(request, env.INGEST_API_TOKEN)
        if (authErr) return authErr
        if (params.action === 'state') {
          const ids = (new URL(request.url).searchParams.get('ids') ?? '').split(',')
          return Response.json(await getInternalState(env.DB, ids))
        }
        if (params.action === 'config') {
          const [settings, tracked] = await Promise.all([
            getCollectorSettings(env.DB),
            getTrackedDeepItems(env.DB),
          ])
          return Response.json({
            settings,
            tracked_deep: tracked.map((t) => ({
              id: t.id,
              external_id: t.external_id,
              score: t.score,
              num_comments: t.num_comments,
              full_comments_count: t.full_comments_count,
            })),
          })
        }
        if (params.action === 'full-comments') {
          const id = (new URL(request.url).searchParams.get('id') ?? '').trim()
          if (!id) return Response.json({ error: 'Missing id' }, { status: 400 })
          return Response.json({ threads: await getFullCommentsByItemId(env.DB, id) })
        }
        return new Response(null, { status: 404 })
      },
      POST: async ({ request, params }) => {
        if (params.action === 'ingest') {
          const parsed = await parseAuthorizedJson<IngestBatchPayload>(request, env.INGEST_API_TOKEN)
          if (parsed.error) return parsed.error
          return Response.json({ ok: true, ...(await ingestBatch(env.DB, parsed.data)) })
        }
        if (params.action === 'runs') {
          const parsed = await parseAuthorizedJson<SyncRunInput>(request, env.INGEST_API_TOKEN)
          if (parsed.error) return parsed.error
          await recordSyncRun(env.DB, parsed.data)
          return Response.json({ ok: true }, { status: 201 })
        }
        if (params.action === 'job') {
          const parsed = await parseAuthorizedJson<InternalJobUpdateInput>(request, env.INGEST_API_TOKEN)
          if (parsed.error) return parsed.error
          const job = await updateManualJob(env.DB, parsed.data)
          return Response.json({ ok: true, job })
        }
        return new Response(null, { status: 404 })
      },
    },
  },
})
