import { describe, expect, it } from 'vitest'
import { pickAvif, pickVariant } from './quality'
import type { ReaderPage } from './types'

/**
 * Every stored page is encoded at each width twice, as AVIF and as WebP. The picker used to
 * see one list sorted by width and take whichever format came first at that width, so a
 * reader got a mix of the two — and a browser without AVIF could be handed one it cannot
 * draw. These pin that the format is chosen deliberately.
 */
const page = (fmts: Array<'avif' | 'webp' | undefined>): ReaderPage => ({
  idx: 0,
  width: 1440,
  height: 2000,
  blurHash: null,
  url: 'https://img/x.1440.webp',
  variants: [480, 720, 1080, 1440].flatMap((w) =>
    fmts.map((fmt) => ({
      w,
      url: `https://img/x.${w}.${fmt ?? 'legacy'}`,
      ...(fmt ? { fmt } : {}),
    })),
  ),
})

describe('pickVariant', () => {
  it('serves WebP by default, whichever format sorts first', () => {
    // AVIF listed first at every width: the case that used to hand out AVIF at random.
    expect(pickVariant(page(['avif', 'webp']), 'auto', 700)).toBe('https://img/x.720.webp')
    expect(pickVariant(page(['webp', 'avif']), 'auto', 700)).toBe('https://img/x.720.webp')
  })

  it('serves the AVIF of the same size when asked', () => {
    expect(pickAvif(page(['webp', 'avif']), 'auto', 700)).toBe('https://img/x.720.avif')
    expect(pickAvif(page(['webp', 'avif']), 'high', 700)).toBe('https://img/x.1440.avif')
    expect(pickAvif(page(['webp', 'avif']), 'saver', 700)).toBe('https://img/x.480.avif')
  })

  it('has no AVIF for a page encoded without one', () => {
    expect(pickAvif(page(['webp']), 'auto', 700)).toBeNull()
  })

  it('still works for variants recorded before the format was', () => {
    expect(pickVariant(page([undefined]), 'auto', 700)).toBe('https://img/x.720.legacy')
  })

  it('serves the page itself when it has no variants (a remote page)', () => {
    const remote = { ...page([]), variants: [], url: 'https://cdn.imgchest.com/files/a.png' }
    expect(pickVariant(remote, 'auto', 700)).toBe('https://cdn.imgchest.com/files/a.png')
    expect(pickAvif(remote, 'auto', 700)).toBeNull()
  })
})
