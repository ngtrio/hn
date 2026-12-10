import { createServerFn } from '@tanstack/react-start'
import { env } from 'cloudflare:workers'
import { getItemById, getStatsSummary, listItems, searchItems } from './db'
import type { FeedQuery } from './types'

export const fetchFeedList = createServerFn({ method: 'GET' })
  .validator((input: FeedQuery | undefined) => input ?? {})
  .handler(async ({ data }) => {
    return listItems(env.DB, data)
  })

export const fetchSearchItems = createServerFn({ method: 'GET' })
  .validator((input: { q: string; limit?: number }) => input)
  .handler(async ({ data }) => {
    return searchItems(env.DB, data.q, data.limit ?? 12)
  })

export const fetchItemById = createServerFn({ method: 'GET' })
  .validator((input: { id: string }) => input)
  .handler(async ({ data }) => {
    return getItemById(env.DB, data.id)
  })

export const fetchStatsSummary = createServerFn({ method: 'GET' }).handler(async () => {
  return getStatsSummary(env.DB)
})
