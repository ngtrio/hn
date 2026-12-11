import { createFileRoute } from '@tanstack/react-router'
import { env } from 'cloudflare:workers'
import { parseAuthorizedJson } from '~/lib/auth'
import { recordSyncRun } from '~/lib/db'
import type { SyncRunInput } from '~/lib/types'

export const Route = createFileRoute('/api/internal/runs')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const parsed = await parseAuthorizedJson<SyncRunInput>(request, env.INGEST_API_TOKEN)
        if (parsed.error) return parsed.error
        await recordSyncRun(env.DB, parsed.data)
        return Response.json({ ok: true }, { status: 201 })
      },
    },
  },
})
