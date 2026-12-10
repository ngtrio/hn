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
        const idsParam = url.searchParams.get('ids') ?? ''
        const ids = idsParam
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
        const budgetWindowHours = Math.min(
          Math.max(Number(url.searchParams.get('budget_window_hours') ?? '24') || 24, 1),
          168,
        )

        const state = await getInternalState(env.DB, ids, budgetWindowHours)
        return Response.json(state)
      },
    },
  },
})
