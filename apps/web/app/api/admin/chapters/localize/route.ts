import { getDb, manifestSources } from '@palscans/db'
import { eq } from 'drizzle-orm'
import { audit } from '@/components/admin/server/audit'
import {
  chaptersWithRemotePages,
  convertChaptersToStorage,
  remoteImageStats,
} from '@/components/admin/server/chapters'
import { ok, withPermission } from '@/lib/auth'

/**
 * GET /api/admin/chapters/localize — how much of the catalogue is still on other hosts.
 * POST — queue `chapter.localize` for every such chapter, newest first.
 *
 * The POST also moves every followed manifest to storage. Their new chapters are converted
 * after release anyway (`chapter.fetch` queues the copy), so this only changes where a
 * source *says* its pages go — which is what the panel and the next import read.
 */
export const GET = withPermission('chapter.repair', async () => {
  return ok(await remoteImageStats(await getDb()))
})

export const POST = withPermission('chapter.repair', async (_request, _ctx, user) => {
  const db = await getDb()
  const ids = await chaptersWithRemotePages(db)
  const conversion = ids.length
    ? await convertChaptersToStorage(ids, db)
    : { converted: [], skipped: [] }
  const sources = await db
    .update(manifestSources)
    .set({ store: 'storage' })
    .where(eq(manifestSources.store, 'remote'))
    .returning({ id: manifestSources.id })
  await audit({
    actorId: user.id,
    action: 'chapter.localize_all',
    targetType: 'chapter',
    targetId: conversion.converted[0] ?? null,
    before: null,
    after: {
      queued: conversion.converted.length,
      skipped: conversion.skipped.length,
      sources: sources.length,
    },
  })
  return ok({ queued: conversion.converted.length, skipped: conversion.skipped })
})
