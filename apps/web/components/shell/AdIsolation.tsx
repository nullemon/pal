import { cachedAds } from '@/components/discovery/cached'

/**
 * Tells every ad tag on the page which way to run, in one place.
 *
 * A `<meta>` rather than a prop because ad slots are rendered from a dozen places — six home
 * layouts, six series layouts, the reader's four, the anchor, the in-feed card — and the
 * choice is site-wide. `AdTag` reads it once on mount. It reads the cached settings and
 * nothing about the visitor, so it costs the pages below no caching.
 */
export async function AdIsolation() {
  const ads = await cachedAds()
  return <meta name="palscans-ad-isolation" content={ads.isolate ? 'on' : 'off'} />
}
