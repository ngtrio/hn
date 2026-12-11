import { createFileRoute } from '@tanstack/react-router'
import { env } from 'cloudflare:workers'
import { parseAuthorizedJson, verifyInternalAuth } from '~/lib/auth'
import { getInternalState, ingestBatch, recordSyncRun } from '~/lib/db'
import type { IngestBatchPayload, SyncRunInput } from '~/lib/types'

export const Route = createFileRoute('/api/internal/$action')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        if (params.action !== 'state') return new Response(null, { status: 404 })
        const authErr = verifyInternalAuth(request, env.INGEST_API_TOKEN)
        if (authErr) return authErr
        const ids = (new URL(request.url).searchParams.get('ids') ?? '').split(',')
        return Response.json(await getInternalState(env.DB, ids))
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
        return new Response(null, { status: 404 })
      },
    },
  },
})
