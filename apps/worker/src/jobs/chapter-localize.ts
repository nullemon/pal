import { createHash } from 'node:crypto'
import { flattenPages } from '@palscans/core/chapters'
import { downloadGalleryImage, GalleryError } from '@palscans/core/gallery'
import { IMAGE_EXTENSIONS } from '@palscans/core/images'
import { MAX_ORIGINAL_BYTES, type Storage } from '@palscans/core/storage'
import { watermarkFingerprint } from '@palscans/core/watermark'
import {
  type ChapterProcessing,
  type ChapterSource,
  chapterPages,
  chapters,
  type Db,
  type PageVariant,
  type ProcessedPage,
} from '@palscans/db'
import { asc, eq, sql } from 'drizzle-orm'
import { processImage } from '../lib/image.js'
import { log } from '../lib/log.js'
import { revalidateWeb } from '../lib/revalidate.js'
import { watermarkFor } from './chapter-process.js'

/**
 * `chapter.localize` — move a chapter that was left on its image host into our own storage,
 * as AVIF and WebP, without ever taking it off the site.
 *
 * ## Why this exists
 *
 * A gallery import in remote mode keeps the host's files and points readers straight at
 * them. For ImgChest those files are the uploader's originals: lossless PNGs of 1–3 MB a
 * page, sent to every reader on every view, at whatever size the phone happens to be. A
 * stored chapter is the same page as a 480/720/1080/1440 ladder of AVIF and WebP, usually a
 * tenth of the bytes, from our CDN. This job is how a remote chapter becomes one.
 *
 * ## Why it is not `chapter.fetch` in storage mode
 *
 * That was the mechanism, and it is the wrong one for a chapter readers are already on. It
 * moves the chapter to `processing` for the length of the download and the encode, and the
 * site shows only `published` chapters — so converting a back catalogue hid it for hours,
 * one chapter at a time. When the encode finished it published the chapter *again*, which
 * re-ran the release side effects: the series jumped to the top of Latest and every
 * bookmarker was told about a chapter they had read months ago. And a failure left it
 * `failed`, which is off the site until somebody notices.
 *
 * This job never changes `state`. It downloads and encodes into a document of its own while
 * the remote rows keep serving, then swaps every row in one transaction. Before the swap the
 * chapter is exactly as it was; after it, it is a stored chapter in every respect —
 * `sources`, `results`, `pageSource: 'storage'`, the watermark it carries — so the page
 * editor, a re-apply of the watermark and a retry all work on it as on an upload.
 *
 * ## What it keeps
 *
 * The originals, under `uploads/`, as the storage path does. They are what a later
 * watermark change re-encodes from; without them the only source would be a page that
 * already carries a mark, and re-marking that burns in two.
 *
 * A page an operator already replaced by hand is ours and has no remote URL to fetch. Its
 * upload is its source when `replacedPages` recorded one; for older replacements that did
 * not, its largest stored variant stands in, and the page is reused as it is rather than
 * encoded again.
 *
 * ## Failure
 *
 * Nothing is half-done. A page that cannot be downloaded or encoded stops the run, the rows
 * are not touched, and the reason is recorded in `processing.localize` for the panel. The
 * chapter keeps serving from its host; pressing the button again starts over.
 */

export interface LocalizeDeps {
  db: Db
  storage: Storage
  /** Optional ImgChest token, as for `chapter.fetch`. */
  token?: string | null
  fetchImpl?: typeof globalThis.fetch
  now?: () => Date
}

export type LocalizeOutcome = 'done' | 'nothing_to_do' | 'skipped' | 'failed' | 'changed'

const errorMessage = (error: unknown): string => {
  if (error instanceof GalleryError) return `${error.code}: ${error.message}`
  return error instanceof Error ? error.message : String(error)
}

type Row = typeof chapterPages.$inferSelect

/** What the rows looked like when the run started, so a concurrent edit is noticed. */
const fingerprintRows = (rows: Array<Pick<Row, 'idx' | 'key' | 'remoteUrl'>>): string =>
  rows.map((r) => `${r.idx}:${r.key}:${r.remoteUrl ?? ''}`).join('|')

const toResult = (encoded: Awaited<ReturnType<typeof processImage>>[number]): ProcessedPage => {
  const largestWebp = [...encoded.variants]
    .filter((v) => v.fmt === 'webp')
    .sort((a, b) => b.w - a.w)[0]
  if (!largestWebp) throw new Error('no variants produced')
  const variants: PageVariant[] = encoded.variants.map((v) => ({
    w: v.w,
    fmt: v.fmt,
    bytes: v.bytes,
    key: v.key,
  }))
  return {
    key: largestWebp.key,
    width: encoded.width,
    height: encoded.height,
    bytes: largestWebp.bytes,
    blurHash: encoded.blurHash,
    variants,
  }
}

/** The largest stored variant of a row that is already ours. */
const largestVariantKey = (row: Row): string => {
  const sorted = [...(row.variants ?? [])].sort((a, b) => (b.w ?? 0) - (a.w ?? 0))
  return sorted[0]?.key ?? row.key
}

export const localizeChapter = async (
  chapterId: number,
  deps: LocalizeDeps,
): Promise<LocalizeOutcome> => {
  const { db, storage } = deps
  const now = deps.now ?? (() => new Date())

  const [chapter] = await db
    .select({
      seriesId: chapters.seriesId,
      state: chapters.state,
      deletedAt: chapters.deletedAt,
      processing: chapters.processing,
    })
    .from(chapters)
    .where(eq(chapters.id, chapterId))
    .limit(1)
  // `processing` belongs to the encode or a download; running underneath it would race
  // both on the rows and on the document.
  if (!chapter || chapter.deletedAt || chapter.state === 'processing' || !chapter.processing) {
    log.info('chapter.localize skipped', { chapterId, state: chapter?.state ?? 'missing' })
    return 'skipped'
  }

  const rows = await db
    .select()
    .from(chapterPages)
    .where(eq(chapterPages.chapterId, chapterId))
    .orderBy(asc(chapterPages.idx))
  const remote = rows.filter((r) => r.remoteUrl)
  if (remote.length === 0) return 'nothing_to_do'
  const before = fingerprintRows(rows)

  /**
   * Progress and failure go in their own key, merged rather than written over the document:
   * the page-replace job writes `replacedPages` into the same column, and the chapter is
   * live the whole time this runs.
   */
  const note = async (localize: NonNullable<ChapterProcessing['localize']>) => {
    await db
      .update(chapters)
      .set({
        processing: sql`coalesce(${chapters.processing}, '{}'::jsonb) || jsonb_build_object('localize', ${JSON.stringify(localize)}::jsonb)`,
      })
      .where(eq(chapters.id, chapterId))
  }
  const startedAt = now().toISOString()
  await note({ done: 0, total: rows.length, startedAt, error: null })

  const watermark = await watermarkFor(db)
  const applied = watermark ? watermarkFingerprint(watermark) : ''
  const prefix = `pages/${chapter.seriesId}/${chapterId}`
  const replaced = chapter.processing.replacedPages ?? {}

  const sources: ChapterSource[] = []
  const results: Record<string, ProcessedPage[]> = {}
  try {
    /*
     * One page at a time, on purpose. Each is four AVIF and four WebP encodes, the box has
     * two cores, and the web process serving readers is on the same two. A catalogue sweep
     * queues hundreds of these; finishing an hour later is fine, starving the site is not.
     */
    for (const [position, row] of rows.entries()) {
      // Sources are numbered by position, as an upload's are, so `flattenPages` gives the
      // rows back in the order readers already have them.
      const idx = position
      if (row.remoteUrl) {
        const { bytes, type } = await downloadGalleryImage(row.remoteUrl, {
          token: deps.token,
          fetchImpl: deps.fetchImpl,
          maxBytes: MAX_ORIGINAL_BYTES,
        })
        const sha256 = createHash('sha256').update(bytes).digest('hex')
        const key = `uploads/${chapter.seriesId}/${chapterId}/${String(idx).padStart(4, '0')}-${sha256.slice(0, 12)}.${IMAGE_EXTENSIONS[type]}`
        await storage.put(key, bytes, { contentType: type })
        const encoded = await processImage(bytes, { prefix, startIdx: idx * 10, watermark })
        const pages: ProcessedPage[] = []
        for (const page of encoded) {
          for (const v of page.variants) {
            await storage.put(v.key, v.data, {
              contentType: v.fmt === 'avif' ? 'image/avif' : 'image/webp',
              cacheControl: 'public, max-age=31536000, immutable',
            })
          }
          pages.push(toResult(page))
        }
        sources.push({ idx, key, bytes: bytes.byteLength, sha256 })
        results[String(idx)] = pages
      } else {
        // Already ours: reuse the page as it is. Encoding it again would mark it twice.
        const original = replaced[String(row.idx)]?.source
        const sourceKey =
          original && (await storage.head(original)) ? original : largestVariantKey(row)
        sources.push({ idx, key: sourceKey, bytes: row.bytes, sha256: '' })
        results[String(idx)] = [
          {
            key: row.key,
            width: row.width,
            height: row.height,
            bytes: row.bytes,
            blurHash: row.blurHash,
            variants: row.variants ?? [],
          },
        ]
      }
      if (position % 3 === 2)
        await note({ done: position + 1, total: rows.length, startedAt, error: null })
    }
  } catch (error) {
    const message = errorMessage(error)
    log.warn('chapter.localize failed', { chapterId, error: message })
    await note({ done: sources.length, total: rows.length, startedAt, error: message })
    return 'failed'
  }

  const doc: ChapterProcessing = {
    ...chapter.processing,
    sources,
    results,
    errors: {},
    dropped: [],
    progress: { done: sources.length, total: sources.length },
    mode: 'all',
    pageSource: 'storage',
    watermark: applied,
    finishedAt: now().toISOString(),
  }
  // The import is over: the pages are ours, so nothing should offer to fetch them again.
  delete doc.fetch
  delete doc.localize
  delete doc.replacedPages

  const next = flattenPages(doc).map(({ page, idx }) => ({
    chapterId,
    idx,
    key: page.key,
    width: page.width,
    height: page.height,
    bytes: page.bytes,
    blurHash: page.blurHash,
    variants: page.variants,
  }))

  const outcome = await db.transaction(async (tx) => {
    // Locked, then compared: an operator replacing a page while this ran would otherwise
    // have their fix overwritten by the copy taken before it.
    await tx.execute(sql`select id from chapters where id = ${chapterId} for update`)
    const current = await tx
      .select({ idx: chapterPages.idx, key: chapterPages.key, remoteUrl: chapterPages.remoteUrl })
      .from(chapterPages)
      .where(eq(chapterPages.chapterId, chapterId))
      .orderBy(asc(chapterPages.idx))
    const [state] = await tx
      .select({ state: chapters.state, deletedAt: chapters.deletedAt })
      .from(chapters)
      .where(eq(chapters.id, chapterId))
    if (
      fingerprintRows(current) !== before ||
      !state ||
      state.state === 'processing' ||
      state.deletedAt
    )
      return 'changed' as const
    await tx.delete(chapterPages).where(eq(chapterPages.chapterId, chapterId))
    if (next.length) await tx.insert(chapterPages).values(next)
    // `state` and `publishedAt` are deliberately not in this set: the chapter was live
    // before and is live after, and nothing about its release changed.
    await tx
      .update(chapters)
      .set({ pageCount: next.length, processing: doc, updatedAt: now() })
      .where(eq(chapters.id, chapterId))
    return 'done' as const
  })

  if (outcome === 'changed') {
    log.info('chapter.localize: chapter changed during the copy, left as it was', { chapterId })
    await note({ done: 0, total: rows.length, startedAt, error: 'changed' })
    return 'changed'
  }
  await revalidateWeb(['catalog'])
  log.info('chapter.localize done', { chapterId, pages: next.length, fetched: remote.length })
  return 'done'
}
