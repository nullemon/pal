'use client'

import { useEffect, useRef } from 'react'

/**
 * Runs one ad network's tag inside its reserved slot (docs/11).
 *
 * ## Every tag gets a frame of its own
 *
 * **Framed** (the default): the tag is written into a `srcdoc` frame with no `sandbox`
 * attribute — a "friendly iframe". It shares this site's origin, so the network's script has
 * the cookies and storage it expects, exactly as if it were in the page. What it does not
 * share is the page's globals, and that is the reason it exists.
 *
 * The common banner tag is two scripts: an inline one that assigns a *global*
 * (`atOptions = { key, width, height }`) and an external one that reads it. Placed straight
 * into the page, every inline script runs the moment it is inserted and every external one
 * arrives later, so with five banners on a reader page all five read whichever `atOptions`
 * was assigned last. One banner per page filled and a chapter with in-strip, end and anchor
 * slots stayed empty — "ads show elsewhere but not here". In a frame each tag has its own
 * window, and its scripts run in document order as the network wrote them to, including
 * the ones that still use `document.write`.
 *
 * **Isolated** (`Admin -> Ads -> Protect the site from ad redirects`): the same frame,
 * sandboxed without `allow-same-origin` or any top-navigation token. It cannot touch this
 * document or send the reader to another site — the failure a phone reader hit — but an
 * opaque origin has no cookies and no storage, and a network script that reads either
 * without guarding it dies. That costs fill, so it is a switch, off unless the operator
 * chooses it, read from a `<meta>` the site layout emits (`AdIsolation`) because slots
 * render from too many places to thread a prop.
 *
 * ## The two things true in both modes
 *
 * The tag never renders for a reader holding `no_ads` (`AdSlot` returns before this) or for a
 * slot the operator switched off. And it runs once per mount: re-running a network's script
 * on a re-render re-requests the slot and inflates impressions.
 */

/** Everything an ad needs, and nothing that lets it reach this document. */
export const AD_SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms'

/**
 * The document an isolated tag runs in. `<base target="_blank">` so a creative's link opens a
 * tab, which is also the only navigation the sandbox permits; the margin reset because the
 * frame is sized to the creative and the default 8px body margin would clip it.
 */
export const adFrameDoc = (html: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>html,body{margin:0;padding:0;overflow:hidden;background:transparent}</style></head><body>${html}</body></html>`

const isolationOn = (): boolean =>
  document.querySelector('meta[name="palscans-ad-isolation"]')?.getAttribute('content') === 'on'

/** Put the tag in its own frame inside `host`, sandboxed when isolation is on. */
const runFramed = (host: HTMLElement, slot: string, html: string, isolated: boolean) => {
  const frame = document.createElement('iframe')
  if (isolated) frame.setAttribute('sandbox', AD_SANDBOX)
  frame.setAttribute('title', slot)
  frame.setAttribute('scrolling', 'no')
  /*
   * `color-scheme: normal` matches the frame document's own. The site is dark, the element
   * inherits that, and when the two differ the browser paints the frame opaque white
   * instead of transparent — a white rectangle around every creative smaller than its box.
   */
  frame.style.cssText =
    'display:block;width:100%;height:100%;border:0;background:transparent;color-scheme:normal'
  frame.srcdoc = adFrameDoc(html)
  host.appendChild(frame)
}

export function AdTag({ slot, html }: { slot: string; html: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const ran = useRef<string | null>(null)

  useEffect(() => {
    const host = ref.current
    if (!host || ran.current === html) return
    ran.current = html
    host.replaceChildren()
    // Decided on the client because it is the only place both modes can be built without
    // the server and the browser disagreeing about the markup.
    runFramed(host, slot, html, isolationOn())
  }, [html, slot])

  /*
   * A block that fills the slot rather than `display: contents`: the frame sizes to 100% of
   * its parent, and `contents` has no box to be a percentage of.
   */
  return <div ref={ref} data-ad-tag={slot} className="size-full" />
}
