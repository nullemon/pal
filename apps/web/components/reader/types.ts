/**
 * Serialisable data the server page hands to the reader island. Everything here crosses
 * the RSC boundary, so: no Dates (ISO strings), no functions, no class instances.
 */

export type ReaderMode = 'strip' | 'single' | 'double'
export type ReaderDirection = 'ltr' | 'rtl'
export type ReaderFit = 'width' | 'height' | 'original'
export type ReaderQuality = 'auto' | 'high' | 'saver'
export type ReaderPreload = 3 | 5 | 10
export type ReaderBackground = 'black' | 'dark' | 'sepia' | 'white'
export type ReaderGap = 0 | 8 | 16

export interface ReaderSettings {
  mode: ReaderMode
  direction: ReaderDirection
  fit: ReaderFit
  quality: ReaderQuality
  preload: ReaderPreload
  background: ReaderBackground
  gap: ReaderGap
  /**
   * Magnification of the artwork, 1–4, continuous because a pinch is (see `zoom.ts`).
   *
   * Persisted with the rest: somebody who needs 150% to read comfortably needs it on every
   * chapter, and re-pinching at the top of each one is the kind of small tax that makes a
   * reader go somewhere else. It is the one preference a reader can also change by gesture.
   */
  zoom: number
}

export interface PageVariantUrl {
  /** Encoded width in CSS pixels of the source. */
  w: number
  url: string
  /**
   * The encoding. Every width is written twice, AVIF and WebP; without this the two were
   * indistinguishable here and the reader served whichever sorted first.
   */
  fmt?: 'avif' | 'webp'
}

export interface ReaderPage {
  idx: number
  width: number
  height: number
  blurHash: string | null
  /** The original object, used when no width variant fits. */
  url: string
  /** Width variants, ascending by `w`. Empty when the chapter has not been processed yet. */
  variants: PageVariantUrl[]
}

export interface ChapterLink {
  number: number
  label: string
  href: string
  locked: boolean
}

export interface ReaderAds {
  /** False when the viewer holds `no_ads` — nothing is rendered at all. */
  enabled: boolean
  skyscrapers: boolean
  skySize: { w: 160 | 300; h: 600 }
  /** 0 = off. */
  mobileInterval: 0 | 2 | 4 | 6
  endSlot: boolean
  /** Draw the dashed placeholder (no network tag configured yet). */
  placeholder: boolean
  /**
   * The network's tag per reader slot, from `Admin → Business → Ads`. Null leaves the box
   * reserved and empty, which is the state before a network is signed up.
   */
  tags: {
    sky: string | null
    skyRight: string | null
    instrip: string | null
    end: string | null
    anchor: string | null
  }
}

export interface ReaderResume {
  pageIdx: number
  scrollPct: number
}

export interface ReaderData {
  series: {
    id: number
    slug: string
    title: string
    href: string
    readingDirection: 'ltr' | 'rtl' | 'vertical'
    /** `manga` | `manhwa` | … — the type chip on a locally-remembered card. */
    type: string
    /** Public cover URL, written into the device's own progress record. */
    coverSrc: string | null
  }
  chapter: {
    id: number
    number: number
    /** "Chapter 301" */
    label: string
    /** "Chapter 301 · The winter gate" when the chapter has a title. */
    labelWithTitle: string
    title: string | null
    href: string
    /** Alt text template with `{n}` left for the page number. */
    altTemplate: string
  }
  pages: ReaderPage[]
  prev: ChapterLink | null
  next: ChapterLink | null
  chapters: ChapterLink[]
  /**
   * The translation being read and the ones this series has (migration 9044). Empty or a
   * single entry means the reader shows no language control at all, which is every series
   * on a single-language site.
   */
  language: string
  languages: Array<{ code: string; native: string; href: string }>
  defaults: {
    mode: 'strip' | 'paged'
    background: ReaderBackground
  }
  ads: ReaderAds
  viewer: {
    signedIn: boolean
    /**
     * Which account is reading. The reader is where a signed-out reader most often signs
     * in (the paywall and the header both come back here), so it is also where this
     * browser's anonymous reading is handed over — and the handover has to know which
     * account it has already been given to.
     */
    userId: number | null
    resume: ReaderResume | null
  }
  links: {
    subscribe: string
    signIn: string
  }
  /** Prefetch source for the next chapter's first pages (docs/06: at 80%). */
  nextPagesEndpoint: string | null
}
