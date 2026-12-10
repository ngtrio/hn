import { createFileRoute } from '@tanstack/react-router'
import { env } from 'cloudflare:workers'
import { verifyInternalAuth } from '~/lib/auth'
import { ingestBatch } from '~/lib/db'
import type { IngestBatchPayload } from '~/lib/types'

export const Route = createFileRoute('/api/internal/ingest')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const authErr = verifyInternalAuth(request, env.INGEST_API_TOKEN)
        if (authErr) return authErr

        let body: IngestBatchPayload
        try {
          body = (await request.json()) as IngestBatchPayload
        } catch {
          return Response.json({ error: 'Invalid JSON payload' }, { status: 400 })
        }

        const result = await ingestBatch(env.DB, body)
        return Response.json({ ok: true, ...result })
      },
    },
  },
})
