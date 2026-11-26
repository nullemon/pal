import type { ResolvedCredit } from '@palscans/core/credit'
import { describe, expect, it } from 'vitest'
import { createCreditCache, creditCacheKey } from './cache'

/**
 * The credit card cache.
 *
 * These pin the behaviour that stopped an outage: the route used to compose the card on
 * every request, and under a release crowd that held both cores at 100%. The two properties
 * that matter are that a repeat costs nothing and that a burst for an uncached card costs
 * one render, not one per request.
 */

const card = (over: Partial<ResolvedCredit> = {}): ResolvedCredit =>
  ({
    overlayKey: 'credit/overlay.webp',
    backgroundKey: 'credit/bg.webp',
    font: 'display',
    roles: [{ label: 'Translator', name: 'Loki' }],
    note: '',
    discord: 'discord.gg/palscans',
    twitter: '',
    ...over,
  }) as unknown as ResolvedCredit

const jpeg = (n: number) => Buffer.alloc(n, 1)

describe('creditCacheKey', () => {
  it('is the same for two chapters whose cards are the same', () => {
    // The chapter number is not part of the card, so this is the common case: every chapter
    // of a series without a note of its own renders once, between all of them.
    expect(creditCacheKey(card())).toBe(creditCacheKey(card()))
  })

  it('changes when anything drawn on the card changes', () => {
    const base = creditCacheKey(card())
    expect(creditCacheKey(card({ note: 'Thanks for reading' }))).not.toBe(base)
    expect(creditCacheKey(card({ backgroundKey: 'credit/other.webp' }))).not.toBe(base)
    expect(creditCacheKey(card({ discord: 'discord.gg/other' }))).not.toBe(base)
  })
})

describe('createCreditCache', () => {
  it('renders a card once and serves the repeat from memory', async () => {
    const cache = createCreditCache()
    let renders = 0
    const render = async () => {
      renders += 1
      return jpeg(100)
    }
    await cache.get('a', render)
    await cache.get('a', render)
    await cache.get('a', render)
    expect(renders).toBe(1)
  })

  it('shares one render between a burst of concurrent requests', async () => {
    // The cold-cache case under load: every edge location asks at once. Fifty renders here
    // is the original outage, just shorter.
    const cache = createCreditCache()
    let renders = 0
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => {
      release = r
    })
    const render = async () => {
      renders += 1
      await gate
      return jpeg(100)
    }
    const all = Promise.all(Array.from({ length: 50 }, () => cache.get('a', render)))
    release()
    const results = await all
    expect(renders).toBe(1)
    expect(new Set(results).size).toBe(1)
  })

  it('does not cache a missing card, so a later upload is picked up', async () => {
    const cache = createCreditCache()
    let renders = 0
    const render = async () => {
      renders += 1
      return renders === 1 ? null : jpeg(100)
    }
    expect(await cache.get('a', render)).toBeNull()
    expect(await cache.get('a', render)).not.toBeNull()
    expect(renders).toBe(2)
  })

  it('does not cache a failure, and lets the next request retry', async () => {
    const cache = createCreditCache()
    let renders = 0
    const render = async () => {
      renders += 1
      if (renders === 1) throw new Error('storage unreachable')
      return jpeg(100)
    }
    await expect(cache.get('a', render)).rejects.toThrow('storage unreachable')
    expect(await cache.get('a', render)).not.toBeNull()
    expect(renders).toBe(2)
  })

  it('stays inside its byte budget, evicting the least recently used', async () => {
    const cache = createCreditCache(250)
    const render = (n: number) => async () => jpeg(n)
    await cache.get('a', render(100))
    await cache.get('b', render(100))
    await cache.get('a', render(100)) // touch a, so b is now the oldest
    await cache.get('c', render(100))
    expect(cache.bytes).toBeLessThanOrEqual(250)
    let rerendered = false
    await cache.get('b', async () => {
      rerendered = true
      return jpeg(100)
    })
    expect(rerendered).toBe(true)
  })

  it('never keeps a single card larger than the whole budget', async () => {
    const cache = createCreditCache(50)
    await cache.get('huge', async () => jpeg(100))
    expect(cache.size).toBe(0)
    expect(cache.bytes).toBe(0)
  })
})
