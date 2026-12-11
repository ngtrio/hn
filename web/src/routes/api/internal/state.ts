import { createFileRoute } from '@tanstack/react-router'
import { env } from 'cloudflare:workers'
import { verifyInternalAuth } from '~/lib/auth'
import { getInternalState } from '~/lib/db'

export const Route = createFileRoute('/api/internal/state')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const authErr = verifyInternalAuth(request, env.INGEST_API_TOKEN)
        if (authErr) return authErr
        const url = new URL(request.url)
        const ids = (url.searchParams.get('ids') ?? '').split(',').map((s) => s.trim()).filter(Boolean)
        return Response.json(await getInternalState(env.DB, ids))
      },
    },
  },
})
