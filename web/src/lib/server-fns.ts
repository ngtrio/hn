import { createServerFn } from '@tanstack/react-start'
import { env } from 'cloudflare:workers'
import { getFullCommentsByItemId, getItemById, getStatsSummary, listItems } from './db'
import type { FeedQuery } from './types'

export const fetchFeedList = createServerFn({ method: 'GET' })
  .validator((input: FeedQuery | undefined) => input ?? {})
  .handler(async ({ data }) => {
    return listItems(env.DB, data)
  })

export const fetchItemById = createServerFn({ method: 'GET' })
  .validator((input: { id: string }) => input)
  .handler(async ({ data }) => {
    return getItemById(env.DB, data.id)
  })

export const fetchFullComments = createServerFn({ method: 'GET' })
  .validator((input: { id: string }) => input)
  .handler(async ({ data }) => {
    return getFullCommentsByItemId(env.DB, data.id)
  })

export const fetchStatsSummary = createServerFn({ method: 'GET' }).handler(async () => {
  return getStatsSummary(env.DB)
})
