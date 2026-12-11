import { createFileRoute } from '@tanstack/react-router'
import { env } from 'cloudflare:workers'
import { serveFeedResponse } from '~/lib/feeds'

export const Route = createFileRoute('/feed.json')({
  server: {
    handlers: {
      GET: ({ request }) => serveFeedResponse(request, env.DB, env.SITE_URL, 'json'),
    },
  },
})
