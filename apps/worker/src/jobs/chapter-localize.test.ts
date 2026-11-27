import { flattenPages } from '@palscans/core/chapters'
import type { Storage } from '@palscans/core/storage'
import {
  chapterPages,
  chapters,
  createDb,
  type Db,
  type DbHandle,
  runMigrations,
  series,
} from '@palscans/db'
import { eq } from 'drizzle-orm'
import sharp from 'sharp'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { localizeChapter } from './chapter-localize.js'

/**
 * `chapter.localize` — a remote chapter copied into our storage while readers are on it.
 *
 * What it must get right, in order: the chapter never leaves the site (no state change, no
 * re-publish); it is all or nothing (a failed page leaves every row exactly as it was);
 * and when it does finish, the chapter is a stored one in every respect — AVIF and WebP
 * variants, sources and results the editor can use, nothing left pointing at the host.
 */

let handle: DbHandle
let db: Db
let seriesId: number
let chapterId: number

const PAGE = /\/files\/page(\d+)\.png$/

const png = (w: number, h: number, g = 80) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r: 30, g, b: 90 } } })
    .png()
    .toBuffer()

const stream = (bytes: Uint8Array) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes)
      c.close()
    },
  })

/** The host: page N is an 800x1200 PNG; `failAt` answers 404 for that page. */
const host = (opts: { failAt?: number; tall?: number } = {}) => {
  const calls: string[] = []
  const impl = (async (input: string | URL | Request) => {
    const url = String(input)
    calls.push(url)
    const match = PAGE.exec(url)
    if (!match) return new Response('not found', { status: 404 })
    const n = Number(match[1])
    if (n === opts.failAt) return new Response('gone', { status: 404 })
    const bytes = new Uint8Array(await (n === opts.tall ? png(800, 12_000, n) : png(800, 1200, n)))
    const response = new Response(stream(bytes), { status: 200 })
    Object.defineProperty(response, 'url', { value: url })
    return response
  }) as typeof fetch
  return { impl, calls }
}

const makeStorage = () => {
  const objects = new Map<string, { bytes: Uint8Array; contentType?: string }>()
  const storage = {
    driver: 'fs',
    head: async (key: string) => {
      const o = objects.get(key)
      return o ? { size: o.bytes.byteLength } : null
    },
    get: async (key: string) => objects.get(key)?.bytes ?? null,
    put: async (key: string, body: Uint8Array | string, opts?: { contentType?: string }) => {
      objects.set(key, {
        bytes: typeof body === 'string' ? new TextEncoder().encode(body) : body,
        contentType: opts?.contentType,
      })
    },
  } as unknown as Storage
  return { storage, objects }
}

const seed = async (pageCount: number, state: 'published' | 'processing' = 'published') => {
  await db.delete(chapterPages)
  await db.delete(chapters)
  const publishedAt = new Date('2026-01-01T00:00:00.000Z')
  const [row] = await db
    .insert(chapters)
    .values({
      seriesId,
      number: 107,
      state,
      publishedAt,
      pageCount,
      processing: {
        sources: [],
        results: {},
        errors: {},
        progress: { done: pageCount, total: pageCount },
        attempt: 1,
        mode: 'all',
        pageSource: 'remote',
        startedAt: null,
        finishedAt: '2026-01-01T00:00:00.000Z',
        fetch: { url: 'https://imgchest.com/p/abcdefghijk', provider: 'imgchest', mode: 'remote' },
      },
    })
    .returning({ id: chapters.id })
  chapterId = row?.id as number
  await db.insert(chapterPages).values(
    Array.from({ length: pageCount }, (_, idx) => ({
      chapterId,
      idx,
      key: `remote:abc${idx}.png`,
      remoteUrl: `https://cdn.imgchest.com/files/page${idx}.png`,
      width: 800,
      height: 1200,
      bytes: 2_000_000,
      blurHash: null,
      variants: [],
    })),
  )
}

const rows = () =>
  db
    .select()
    .from(chapterPages)
    .where(eq(chapterPages.chapterId, chapterId))
    .orderBy(chapterPages.idx)
const chapter = async () =>
  (await db.select().from(chapters).where(eq(chapters.id, chapterId)).limit(1))[0]

beforeAll(async () => {
  handle = await createDb('pglite://memory')
  db = handle.db
  await runMigrations(handle)
  const [s] = await db
    .insert(series)
    .values({ slug: 'ichi', title: 'Ichi', type: 'manga', state: 'published' })
    .returning({ id: series.id })
  seriesId = s?.id as number
})

afterAll(async () => {
  await handle.close()
})

beforeEach(async () => {
  await seed(4)
})

describe('localizeChapter', () => {
  it('turns every remote page into AVIF and WebP variants in our storage', async () => {
    const { storage, objects } = makeStorage()
    expect(await localizeChapter(chapterId, { db, storage, fetchImpl: host().impl })).toBe('done')

    const after = await rows()
    expect(after).toHaveLength(4)
    for (const row of after) {
      expect(row.remoteUrl).toBeNull()
      expect(row.key).toMatch(
        new RegExp(`^pages/${seriesId}/${chapterId}/\\d{4}-[0-9a-f]{12}\\.\\d+\\.webp$`),
      )
      const formats = new Set(row.variants.map((v) => v.fmt))
      expect(formats).toEqual(new Set(['avif', 'webp']))
      for (const v of row.variants)
        expect(objects.get(v.key as string)?.contentType).toBe(`image/${v.fmt}`)
    }
    // The originals are kept, so a later watermark change re-encodes from a clean source.
    expect([...objects.keys()].filter((k) => k.startsWith('uploads/'))).toHaveLength(4)
  })

  it('never takes the chapter off the site or publishes it again', async () => {
    const before = await chapter()
    const { storage } = makeStorage()
    await localizeChapter(chapterId, { db, storage, fetchImpl: host().impl })
    const after = await chapter()
    expect(after?.state).toBe('published')
    expect(after?.publishedAt?.toISOString()).toBe(before?.publishedAt?.toISOString())
  })

  it('leaves a stored chapter the editor can work on', async () => {
    const { storage } = makeStorage()
    await localizeChapter(chapterId, { db, storage, fetchImpl: host().impl })
    const doc = (await chapter())?.processing
    expect(doc?.pageSource).toBe('storage')
    expect(doc?.fetch).toBeUndefined()
    expect(doc?.localize).toBeUndefined()
    expect(doc?.sources.map((s) => s.idx)).toEqual([0, 1, 2, 3])
    // The document and the rows agree, which is what the page editor and the encode rely on.
    const flattened = flattenPages(doc as NonNullable<typeof doc>).map((f) => f.page.key)
    expect(flattened).toEqual((await rows()).map((r) => r.key))
  })

  it('keeps the reading order', async () => {
    const { storage } = makeStorage()
    const { impl, calls } = host()
    await localizeChapter(chapterId, { db, storage, fetchImpl: impl })
    expect(calls.map((u) => PAGE.exec(u)?.[1])).toEqual(['0', '1', '2', '3'])
    const keys = (await rows()).map((r) => r.key.split('/').at(-1)?.slice(0, 4))
    expect(keys).toEqual(['0000', '0010', '0020', '0030'])
  })

  it('changes nothing when a page cannot be fetched, and says why', async () => {
    const { storage } = makeStorage()
    expect(
      await localizeChapter(chapterId, { db, storage, fetchImpl: host({ failAt: 2 }).impl }),
    ).toBe('failed')
    const after = await rows()
    expect(after.every((r) => r.remoteUrl?.startsWith('https://cdn.imgchest.com/'))).toBe(true)
    const c = await chapter()
    expect(c?.state).toBe('published')
    expect(c?.processing?.pageSource).toBe('remote')
    expect(c?.processing?.localize?.error).toMatch(/./)
  })

  it('keeps a page an operator already replaced as it is', async () => {
    const replacedKey = `pages/${seriesId}/${chapterId}/0010-feedfacecafe.1080.webp`
    await db
      .update(chapterPages)
      .set({
        key: replacedKey,
        remoteUrl: null,
        variants: [{ w: 1080, fmt: 'webp', bytes: 900, key: replacedKey }],
      })
      .where(eq(chapterPages.idx, 1))
    const { storage } = makeStorage()
    const { impl, calls } = host()
    await localizeChapter(chapterId, { db, storage, fetchImpl: impl })
    // Not downloaded from the host — there is nothing there for it any more.
    expect(calls.some((u) => u.endsWith('/page1.png'))).toBe(false)
    expect((await rows())[1]?.key).toBe(replacedKey)
  })

  it('splits a long strip the way an upload would', async () => {
    const { storage } = makeStorage()
    await localizeChapter(chapterId, { db, storage, fetchImpl: host({ tall: 1 }).impl })
    const after = await rows()
    // 12 000 px is cut into three segments, so four pages become six, in order.
    expect(after).toHaveLength(6)
    expect(after.map((r) => r.idx)).toEqual([0, 1, 2, 3, 4, 5])
    expect((await chapter())?.pageCount).toBe(6)
  })

  it('does not run under a chapter another job is processing', async () => {
    await seed(2, 'processing')
    const { storage } = makeStorage()
    const { impl, calls } = host()
    expect(await localizeChapter(chapterId, { db, storage, fetchImpl: impl })).toBe('skipped')
    expect(calls).toEqual([])
  })

  it('has nothing to do for a chapter that is already ours', async () => {
    const { storage } = makeStorage()
    await localizeChapter(chapterId, { db, storage, fetchImpl: host().impl })
    const { impl, calls } = host()
    expect(await localizeChapter(chapterId, { db, storage, fetchImpl: impl })).toBe('nothing_to_do')
    expect(calls).toEqual([])
  })
})
