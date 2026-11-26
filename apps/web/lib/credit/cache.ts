import { createHash } from 'node:crypto'
import type { ResolvedCredit } from '@palscans/core/credit'

/**
 * Rendered credit cards, kept so the same card is not drawn twice.
 *
 * ## Why this exists
 *
 * `/credit/:chapter` composed its card on every request: two objects pulled from the bucket,
 * several `sharp` resizes and composites, a JPEG encode. The response carried a week-long
 * `s-maxage`, and the design assumed the edge would hold it — but the URL had no extension,
 * Cloudflare decides cacheability by extension, and so every reader opening every chapter
 * landed here. Page 2 of every chapter is this card, so that was one full render per chapter
 * view. Under a release-day crowd it held both cores at 100%, pulled the card's source images
 * from storage hundreds of times a minute, and the site stopped answering.
 *
 * ## Why the key is the card, not the chapter
 *
 * A card is built from `ResolvedCredit`: the overlay, the background, the font, the roles,
 * a note and two handles. The chapter number is not in it. So every chapter of a series that
 * has no note of its own renders to the *same image*, byte for byte, and keying on the
 * resolved inputs means a series with a thousand chapters costs one render, not a thousand.
 * It also means an operator's edit invalidates itself: change a role and the inputs hash to
 * a new key, and the next request draws the new card. Nothing has to be purged.
 *
 * ## The two things it guards against
 *
 * Repeats, with a byte-bounded LRU per process. And bursts: the moment a card is not cached
 * is exactly the moment every edge location asks for it at once, so concurrent requests for
 * one key share a single render instead of each starting their own. Without that, a cold
 * cache under load is the original outage again for as long as the first render takes.
 *
 * A failed render and a null render are not cached. Both are worth retrying: storage was
 * briefly unreachable, or the operator has just uploaded the overlay that was missing.
 */

/** Per process. Two web processes is ~64 MB worst case on a 4 GB box; a card is ~150 KB. */
export const CREDIT_CACHE_BYTES = 32 * 1024 * 1024

export const creditCacheKey = (credit: ResolvedCredit): string =>
  createHash('sha256').update(JSON.stringify(credit)).digest('hex').slice(0, 32)

export interface CreditCache {
  get(key: string, render: () => Promise<Buffer | null>): Promise<Buffer | null>
  /** For tests and diagnostics. */
  readonly size: number
  readonly bytes: number
}

export const createCreditCache = (maxBytes = CREDIT_CACHE_BYTES): CreditCache => {
  // A Map iterates in insertion order, so re-inserting on a hit makes it an LRU.
  const entries = new Map<string, Buffer>()
  const inflight = new Map<string, Promise<Buffer | null>>()
  let bytes = 0

  const store = (key: string, value: Buffer) => {
    // A single card larger than the whole budget is never kept; it would evict everything
    // and then be evicted itself on the next insert.
    if (value.byteLength > maxBytes) return
    const old = entries.get(key)
    if (old) {
      bytes -= old.byteLength
      entries.delete(key)
    }
    entries.set(key, value)
    bytes += value.byteLength
    for (const [k, v] of entries) {
      if (bytes <= maxBytes) break
      entries.delete(k)
      bytes -= v.byteLength
    }
  }

  return {
    async get(key, render) {
      const hit = entries.get(key)
      if (hit) {
        entries.delete(key)
        entries.set(key, hit)
        return hit
      }
      const pending = inflight.get(key)
      if (pending) return pending
      const run = (async () => {
        try {
          const value = await render()
          if (value) store(key, value)
          return value
        } finally {
          inflight.delete(key)
        }
      })()
      inflight.set(key, run)
      return run
    },
    get size() {
      return entries.size
    },
    get bytes() {
      return bytes
    },
  }
}

/** The process-wide cache the route uses. */
export const creditCache = createCreditCache()
