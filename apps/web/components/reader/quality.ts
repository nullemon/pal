import type { PageVariantUrl, ReaderPage, ReaderQuality } from './types'

export type ImageFormat = 'avif' | 'webp'

/**
 * Pick the width variant to serve (docs/06 settings sheet: quality → the width variant).
 * `auto` takes the smallest encode at or above the rendered width × DPR (capped at 2, the
 * point past which page art stops gaining anything); `high` the largest; `saver` the
 * smallest. Without variants the original object is served.
 *
 * Every width exists twice, as AVIF and as WebP, so the format is chosen first. This used to
 * sort the mixed list by width alone and take whichever of the two came first — a coin-flip
 * per page between the smaller file and the one every browser can decode. A variant with no
 * `fmt` (pages encoded before it was recorded) counts as either.
 */
export const pickVariant = (
  page: ReaderPage,
  quality: ReaderQuality,
  renderedWidth: number,
  dpr = 1,
  fmt: ImageFormat = 'webp',
): string => pickFrom(page, quality, renderedWidth, dpr, fmt) ?? page.url

/** The AVIF for this page at this size, or null when the page has none. */
export const pickAvif = (
  page: ReaderPage,
  quality: ReaderQuality,
  renderedWidth: number,
  dpr = 1,
): string | null => {
  if (!page.variants.some((v) => v.fmt === 'avif')) return null
  return pickFrom(page, quality, renderedWidth, dpr, 'avif')
}

const pickFrom = (
  page: ReaderPage,
  quality: ReaderQuality,
  renderedWidth: number,
  dpr: number,
  fmt: ImageFormat,
): string | null => {
  if (page.variants.length === 0) return null
  const own = page.variants.filter((v) => !v.fmt || v.fmt === fmt)
  const pool = own.length > 0 ? own : page.variants
  const sorted = [...pool].sort((a, b) => a.w - b.w)
  if (quality === 'high') return largest(sorted).url
  if (quality === 'saver') return (sorted[0] ?? largest(sorted)).url
  const target = Math.ceil(Math.max(1, renderedWidth) * Math.min(2, Math.max(1, dpr)))
  const fit = sorted.find((v) => v.w >= target)
  return (fit ?? largest(sorted)).url
}

const largest = (sorted: PageVariantUrl[]): PageVariantUrl =>
  sorted[sorted.length - 1] as PageVariantUrl

const AVIF_KEY = 'pal.avif'

/**
 * Whether this browser decodes AVIF, as last measured. For preloads only: a rendered page
 * goes through `<picture>`, where the browser decides for itself, and a preload has to ask
 * for the same file or it is a wasted download. Unknown reads as no, which is safe.
 */
export const prefersAvif = (): boolean => {
  try {
    return window.localStorage.getItem(AVIF_KEY) === '1'
  } catch {
    return false
  }
}

/** Measure AVIF support once per browser, by decoding a 1x1 image. */
export const probeAvif = (): void => {
  try {
    if (window.localStorage.getItem(AVIF_KEY) !== null) return
  } catch {
    return
  }
  const img = new Image()
  const done = (ok: boolean) => {
    try {
      window.localStorage.setItem(AVIF_KEY, ok ? '1' : '0')
    } catch {}
  }
  img.onload = () => done(img.width > 0)
  img.onerror = () => done(false)
  img.src =
    'data:image/avif;base64,AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADybWV0YQAAAAAAAAAoaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAGxpYmF2aWYAAAAADnBpdG0AAAAAAAEAAAAeaWxvYwAAAABEAAABAAEAAAABAAABGgAAAB0AAAAoaWluZgAAAAAAAQAAABppbmZlAgAAAAABAABhdjAxQ29sb3IAAAAAamlwcnAAAABLaXBjbwAAABRpc3BlAAAAAAAAAAIAAAACAAAAEHBpeGkAAAAAAwgICAAAAAxhdjFDgQ0MAAAAABNjb2xybmNseAACAAIAAYAAAAAXaXBtYQAAAAAAAAABAAEEAQKDBAAAACVtZGF0EgAKCBgANogQEAwgMg8f8D///8WfhwB8+ErK42A='
}
