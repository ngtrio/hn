import { createFileRoute } from '@tanstack/react-router'
import { env } from 'cloudflare:workers'
import { parseAuthorizedJson, verifyInternalAuth } from '~/lib/auth'
import {
  getActiveTrackedDeepItems,
  getCollectorSettings,
  getFullCommentsByItemId,
  getInternalState,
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
        const sp = new URL(request.url).searchParams
        if (params.action === 'state') {
          return Response.json(await getInternalState(env.DB, (sp.get('ids') ?? '').split(',')))
        }
        if (params.action === 'config') {
          const [settings, tracked_deep] = await Promise.all([
            getCollectorSettings(env.DB),
            getActiveTrackedDeepItems(env.DB, 14),
          ])
          return Response.json({ settings, tracked_deep })
        }
        if (params.action === 'full-comments') {
          const id = (sp.get('id') ?? '').trim()
          if (!id) return Response.json({ error: 'Missing id' }, { status: 400 })
          return Response.json({ threads: await getFullCommentsByItemId(env.DB, id) })
        }
        return new Response(null, { status: 404 })
      },
      POST: async ({ request, params }) => {
        if (params.action !== 'ingest' && params.action !== 'runs' && params.action !== 'job') {
          return new Response(null, { status: 404 })
        }
        const parsed = await parseAuthorizedJson<unknown>(request, env.INGEST_API_TOKEN)
        if (parsed.error) return parsed.error
        if (params.action === 'ingest') {
          return Response.json({ ok: true, ...(await ingestBatch(env.DB, parsed.data as IngestBatchPayload)) })
        }
        if (params.action === 'runs') {
          await recordSyncRun(env.DB, parsed.data as SyncRunInput)
          return Response.json({ ok: true }, { status: 201 })
        }
        return Response.json({ ok: true, job: await updateManualJob(env.DB, parsed.data as InternalJobUpdateInput) })
      },
    },
  },
})
