import { createFileRoute } from '@tanstack/react-router'
import { env } from 'cloudflare:workers'
import { verifyInternalAuth } from '~/lib/auth'
import { recordSyncRun } from '~/lib/db'
import type { SyncRunInput } from '~/lib/types'

export const Route = createFileRoute('/api/internal/runs')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const authErr = verifyInternalAuth(request, env.INGEST_API_TOKEN)
        if (authErr) return authErr

        let body: SyncRunInput
        try {
          body = (await request.json()) as SyncRunInput
        } catch {
          return Response.json({ error: 'Invalid JSON payload' }, { status: 400 })
        }

        await recordSyncRun(env.DB, body)
        return Response.json({ ok: true }, { status: 201 })
      },
    },
  },
})
