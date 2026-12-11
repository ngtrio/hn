import { createFileRoute } from '@tanstack/react-router'
import { env } from 'cloudflare:workers'
import { parseAuthorizedJson } from '~/lib/auth'
import { ingestBatch } from '~/lib/db'
import type { IngestBatchPayload } from '~/lib/types'

export const Route = createFileRoute('/api/internal/ingest')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const parsed = await parseAuthorizedJson<IngestBatchPayload>(request, env.INGEST_API_TOKEN)
        if (parsed.error) return parsed.error
        return Response.json({ ok: true, ...(await ingestBatch(env.DB, parsed.data)) })
      },
    },
  },
})
