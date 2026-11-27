import { getQueue } from '@palscans/core/queue'
import {
  bookmarks,
  type ChapterProcessing,
  chapterPages,
  chapters,
  type Db,
  getDb,
  notificationPrefs,
  notifications,
  series,
  seriesFollows,
} from '@palscans/db'
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { entitlementOverrides } from '@/lib/entitlements'
import { mergeFollowers, splitRecipients } from '@/lib/notifications/follows'

/**
 * Chapter state transitions used by the bulk bar, the uploader and the retry button. The
 * worker owns the same transitions for scheduled chapters (apps/worker/src/jobs/publish.ts).
 */
export const PUBLISHABLE = ['draft', 'ready', 'scheduled', 'published'] as const

/**
 * Publish now: state → published, published_at kept if already in the past, followers
 * notified. `series.last_chapter_at` is the counter trigger's to maintain.
 *
 * Applies the early-access window the same way the scheduler does, so a chapter published
 * from the panel behaves exactly like one that published on its own — Premium-only for
 * `entitlements.early_access_minutes`, then free to everyone. A window already set by hand
 * on the chapter wins.
 */
export const publishChapters = async (ids: number[], now = new Date()): Promise<number[]> => {
  if (ids.length === 0) return []
  const db = await getDb()
  const { early_access_minutes: minutes } = await entitlementOverrides()
  const earlyUntil = minutes > 0 ? new Date(now.getTime() + minutes * 60_000) : null
  const rows = await db
    .select({
      id: chapters.id,
      seriesId: chapters.seriesId,
      number: chapters.number,
      state: chapters.state,
      publishedAt: chapters.publishedAt,
      pageCount: chapters.pageCount,
      earlyAccessUntil: chapters.earlyAccessUntil,
    })
    .from(chapters)
    .where(and(inArray(chapters.id, ids), isNull(chapters.deletedAt)))
  const eligible = rows.filter(
    (r) => r.pageCount > 0 && (PUBLISHABLE as readonly string[]).includes(r.state),
  )
  if (eligible.length === 0) return []
  await db.transaction(async (tx) => {
    for (const r of eligible) {
      const publishedAt =
        r.publishedAt && r.publishedAt.getTime() <= now.getTime() && r.state === 'published'
          ? r.publishedAt
          : now
      await tx
        .update(chapters)
        .set({
          state: 'published',
          publishedAt,
          updatedAt: now,
          // Only for a chapter that is newly going live, and only when none is set already.
          ...(earlyUntil && r.state !== 'published' && !r.earlyAccessUntil
            ? { earlyAccessUntil: earlyUntil }
            : {}),
        })
        .where(eq(chapters.id, r.id))
      if (r.state !== 'published') {
        await tx
          .update(series)
          .set({
            updatedAt: now,
          })
          .where(eq(series.id, r.seriesId))
        await notifyFollowers(tx, r.id, r.seriesId, r.number)
      }
    }
  })
  return eligible.map((r) => r.id)
}

type Tx = Parameters<Parameters<Awaited<ReturnType<typeof getDb>>['transaction']>[0]>[0]

/**
 * The in-app row for a chapter the panel publishes immediately, to everyone **following**
 * the series — the same two gates the scheduled path applies in
 * `apps/worker/src/jobs/publish.ts`: the per-series `mode` (a bookmark with no
 * `series_follows` row is still an implicit follow on `all`) and the reader's global
 * `new_chapter × in_app` preference, whose rows are sparse so a missing one means "on".
 *
 * The button used to insert one row per bookmark and consult neither, which meant a reader
 * who muted a series still heard from it whenever a moderator pressed Publish now.
 */
export const notifyFollowers = async (
  tx: Tx,
  chapterId: number,
  seriesId: number,
  number: number,
) => {
  const [s] = await tx
    .select({ title: series.title, slug: series.slug })
    .from(series)
    .where(eq(series.id, seriesId))
    .limit(1)
  const [follows, marks] = await Promise.all([
    tx
      .select({ userId: seriesFollows.userId, mode: seriesFollows.mode })
      .from(seriesFollows)
      .where(eq(seriesFollows.seriesId, seriesId)),
    tx.select({ userId: bookmarks.userId }).from(bookmarks).where(eq(bookmarks.seriesId, seriesId)),
  ])
  const followers = mergeFollowers(
    follows,
    marks.map((m) => m.userId),
  )
  if (followers.length === 0) return
  const prefs = await tx
    .select({
      userId: notificationPrefs.userId,
      kind: notificationPrefs.kind,
      channel: notificationPrefs.channel,
      enabled: notificationPrefs.enabled,
    })
    .from(notificationPrefs)
    .where(
      inArray(
        notificationPrefs.userId,
        followers.map((f) => f.userId),
      ),
    )
  const { allowed } = splitRecipients(followers, prefs, 'new_chapter', 'in_app')
  if (allowed.length === 0) return
  const payload = {
    chapterId,
    seriesId,
    number,
    seriesTitle: s?.title ?? '',
    seriesSlug: s?.slug ?? '',
  }
  await tx.insert(notifications).values(
    allowed.map((userId) => ({
      userId,
      kind: 'new_chapter',
      payload,
      groupKey: `series:${seriesId}`,
    })),
  )
}

export const scheduleChapters = async (ids: number[], publishedAt: Date, now = new Date()) => {
  if (publishedAt.getTime() <= now.getTime()) return publishChapters(ids, now)
  const db = await getDb()
  const rows = await db
    .select({ id: chapters.id, state: chapters.state, pageCount: chapters.pageCount })
    .from(chapters)
    .where(and(inArray(chapters.id, ids), isNull(chapters.deletedAt)))
  const eligible = rows
    .filter((r) => r.pageCount > 0 && (PUBLISHABLE as readonly string[]).includes(r.state))
    .map((r) => r.id)
  if (eligible.length === 0) return []
  await db
    .update(chapters)
    .set({ state: 'scheduled', publishedAt, updatedAt: now })
    .where(inArray(chapters.id, eligible))
  return eligible
}

/** Enqueue `chapter.process` (docs/03 step 7); the worker also polls for stale `processing` rows without Redis. */
export const enqueueProcess = async (
  chapterId: number,
  attempt: number,
): Promise<string | null> => {
  try {
    const queue = await getQueue()
    return await queue.add(
      'chapter.process',
      { chapterId },
      { jobId: `chapter.process:${chapterId}:${attempt}`, attempts: 3 },
    )
  } catch {
    return null
  }
}

export const emptyProcessing = (sources: ChapterProcessing['sources']): ChapterProcessing => ({
  sources,
  progress: { done: 0, total: sources.length },
  errors: {},
  attempt: 0,
  mode: 'all',
  startedAt: null,
  finishedAt: null,
})

/**
 * "Does chapter N already exist, and may this person overwrite it?"
 *
 * One copy of the rule, used by the browser upload (`/api/upload/intent`) and the gallery
 * import (`/api/admin/chapters/import`). It was extracted rather than duplicated because
 * every branch here is a decision about destroying somebody's work: replacing the pages of a
 * published chapter needs an explicit `replace`, needs `chapter.repair`, and must never
 * happen to a chapter the worker is in the middle of. Two copies of that would have become
 * two different answers the first time one of them was edited.
 *
 * Takes the transaction, not the database, so the caller can abandon a batch and leave no
 * half-created chapters behind.
 */
export type ChapterSlot =
  | { ok: true; chapterId: number; reused: boolean; replaced: boolean }
  | { ok: false; code: 'chapter_exists'; pages: number }
  | { ok: false; code: 'forbidden' }
  | { ok: false; code: 'already_processing' }
  | { ok: false; code: 'insert_failed' }

export const resolveChapterSlot = async (
  tx: Pick<Awaited<ReturnType<typeof getDb>>, 'select' | 'insert'>,
  opts: {
    seriesId: number
    number: number
    /** Already normalised by the caller (migration 9044). */
    language: string
    title?: string | null
    /** The operator's answer to "it already exists": absent means refuse. */
    replace?: boolean
    canRepair: boolean
    userId: number
  },
): Promise<ChapterSlot> => {
  const [existing] = await tx
    .select({ id: chapters.id, state: chapters.state, pageCount: chapters.pageCount })
    .from(chapters)
    .where(
      and(
        eq(chapters.seriesId, opts.seriesId),
        eq(chapters.number, opts.number),
        // Without this a German chapter 1 matches the English one and the operator is
        // offered "replace its pages" for a chapter in another language.
        eq(chapters.language, opts.language),
        isNull(chapters.deletedAt),
      ),
    )
    .limit(1)
  if (existing) {
    if (existing.pageCount > 0 && opts.replace !== true)
      return { ok: false, code: 'chapter_exists', pages: existing.pageCount }
    if (existing.pageCount > 0 && !opts.canRepair) return { ok: false, code: 'forbidden' }
    if (existing.state === 'processing') return { ok: false, code: 'already_processing' }
    return {
      ok: true,
      chapterId: existing.id,
      reused: true,
      replaced: existing.pageCount > 0,
    }
  }
  const [created] = await tx
    .insert(chapters)
    .values({
      seriesId: opts.seriesId,
      number: opts.number,
      title: opts.title ?? null,
      language: opts.language,
      state: 'draft',
      uploadedBy: opts.userId,
    })
    .returning({ id: chapters.id })
  if (!created) return { ok: false, code: 'insert_failed' }
  return { ok: true, chapterId: created.id, reused: false, replaced: false }
}

/**
 * Enqueue the gallery download for a chapter whose `processing.fetch` is set.
 *
 * `delayMs` is how a manifest import spreads a backfill out. Without it, pasting a
 * hundred-chapter file opens a hundred near-simultaneous conversations with the image host,
 * which is the fastest way to get rate-limited by it.
 */
export const enqueueFetch = async (
  chapterId: number,
  attempt: number,
  delayMs = 0,
): Promise<string | null> => {
  try {
    const queue = await getQueue()
    return await queue.add(
      'chapter.fetch',
      { chapterId },
      {
        jobId: `chapter.fetch:${chapterId}:${attempt}`,
        attempts: 2,
        ...(delayMs > 0 ? { delayMs } : {}),
      },
    )
  } catch {
    return null
  }
}

/**
 * Why a chapter could not be pulled into our bucket. Reported per chapter rather than
 * summed, because "12 of 40 were skipped" without a reason is not something an operator can
 * act on.
 */
export type StorageSkipReason = 'already_ours' | 'processing' | 'deleted'

export interface StorageConversion {
  converted: number[]
  skipped: Array<{ id: number; reason: StorageSkipReason }>
}

/**
 * Queue `chapter.localize` for one chapter. The job id carries a ten-minute bucket: a second
 * press inside it is the same request and is dropped, and a press after a failed run is a
 * new one, which a fixed id would not allow while the queue still remembers the first.
 */
export const enqueueLocalize = async (chapterId: number): Promise<void> => {
  const queue = await getQueue()
  await queue.add(
    'chapter.localize',
    { chapterId },
    { jobId: `chapter.localize:${chapterId}:${Math.floor(Date.now() / 600_000)}`, attempts: 2 },
  )
}

/** Chapters, among `ids` (or all of them), with at least one page still on another host. */
export const chaptersWithRemotePages = async (db: Db, ids?: number[]): Promise<number[]> => {
  const rows = await db
    .selectDistinct({ id: chapterPages.chapterId })
    .from(chapterPages)
    .innerJoin(chapters, eq(chapters.id, chapterPages.chapterId))
    .where(
      and(
        isNotNull(chapterPages.remoteUrl),
        isNull(chapters.deletedAt),
        ids ? inArray(chapterPages.chapterId, ids) : undefined,
      ),
    )
    .orderBy(desc(chapterPages.chapterId))
  return rows.map((r) => r.id)
}

/**
 * Copy these chapters' pages into our own storage, as AVIF/WebP (`chapter.localize`).
 *
 * This used to re-run the import in storage mode, which took the chapter off the site for
 * the length of the copy, re-published it at the end (notifying every bookmarker again) and
 * left it `failed` and hidden if anything went wrong. The localize job does none of that:
 * the chapter keeps serving from its host until every page is encoded, then all its rows
 * switch at once. Nothing is downloaded here; the worker has the retries and the CPU budget.
 *
 * A chapter is skipped as `already_ours` when none of its rows points at another host,
 * which is the only test that matters to a reader — however it was imported.
 */
export const convertChaptersToStorage = async (
  ids: number[],
  db?: Db,
): Promise<StorageConversion> => {
  const database = db ?? (await getDb())
  const rows = await database
    .select({ id: chapters.id, state: chapters.state, deletedAt: chapters.deletedAt })
    .from(chapters)
    .where(inArray(chapters.id, ids))
  const remote = new Set(await chaptersWithRemotePages(database, ids))

  const converted: number[] = []
  const skipped: StorageConversion['skipped'] = []
  for (const row of rows) {
    if (row.deletedAt) {
      skipped.push({ id: row.id, reason: 'deleted' })
      continue
    }
    if (!remote.has(row.id)) {
      skipped.push({ id: row.id, reason: 'already_ours' })
      continue
    }
    if (row.state === 'processing') {
      skipped.push({ id: row.id, reason: 'processing' })
      continue
    }
    await enqueueLocalize(row.id)
    converted.push(row.id)
  }
  return { converted, skipped }
}

export interface RemoteImageStats {
  /** Live chapters with at least one page on another host. */
  chapters: number
  /** Those pages. */
  pages: number
  /** Chapters a conversion is running on right now. */
  running: number
  /** Chapters whose last conversion gave up. */
  failed: number
}

/** How much of the catalogue is still served from other hosts, for the chapters panel. */
export const remoteImageStats = async (db: Db): Promise<RemoteImageStats> => {
  const [row] = await db
    .select({
      chapters: sql<number>`count(distinct ${chapterPages.chapterId})::int`,
      pages: sql<number>`count(*)::int`,
      running: sql<number>`count(distinct ${chapterPages.chapterId}) filter (where ${chapters.processing} -> 'localize' is not null and ${chapters.processing} -> 'localize' ->> 'error' is null)::int`,
      failed: sql<number>`count(distinct ${chapterPages.chapterId}) filter (where ${chapters.processing} -> 'localize' ->> 'error' is not null)::int`,
    })
    .from(chapterPages)
    .innerJoin(chapters, eq(chapters.id, chapterPages.chapterId))
    .where(and(isNotNull(chapterPages.remoteUrl), isNull(chapters.deletedAt)))
  return {
    chapters: row?.chapters ?? 0,
    pages: row?.pages ?? 0,
    running: row?.running ?? 0,
    failed: row?.failed ?? 0,
  }
}
