'use client'

import { useEffect, useRef } from 'react'

/**
 * Runs one ad network's tag inside its reserved slot (docs/11).
 *
 * ## Two ways to run it, and why the default is the less safe one
 *
 * **Direct** (the default): the tag is placed in this document and its scripts recreated as
 * fresh elements so the browser executes them — `innerHTML` alone inserts scripts that never
 * run. That is how ad networks expect to be placed, and it is what fills.
 *
 * **Isolated** (`Admin -> Ads -> Protect the site from ad redirects`): the tag runs in a
 * `srcdoc` frame sandboxed without `allow-same-origin` or any top-navigation token. It is on
 * an opaque origin, so it cannot touch this document, append an overlay to it, or send the
 * reader to another site — the failure a phone reader hit, redirected off the site on every
 * reload.
 *
 * Isolated was briefly the only mode, and ads stopped showing. An opaque origin has no
 * cookies and no storage: reading `document.cookie` or `localStorage` throws, and a network
 * script that does either without guarding it simply dies. That is common enough that
 * forcing it on everyone traded a rare takeover for a certain loss of revenue. So it is a
 * switch, off unless the operator chooses it, and the choice is read from a `<meta>` the site
 * layout emits (`AdIsolation`) because slots render from too many places to thread a prop.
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

/** Put the tag straight into `host`, re-creating each script so the browser runs it. */
const runDirect = (host: HTMLElement, html: string) => {
  const template = document.createElement('template')
  template.innerHTML = html
  const fragment = template.content
  for (const old of Array.from(fragment.querySelectorAll('script'))) {
    const script = document.createElement('script')
    for (const { name, value } of Array.from(old.attributes)) script.setAttribute(name, value)
    script.text = old.textContent ?? ''
    old.replaceWith(script)
  }
  host.appendChild(fragment)
}

/** Put the tag in a sandboxed frame inside `host`. */
const runIsolated = (host: HTMLElement, slot: string, html: string) => {
  const frame = document.createElement('iframe')
  frame.setAttribute('sandbox', AD_SANDBOX)
  frame.setAttribute('title', slot)
  frame.setAttribute('scrolling', 'no')
  frame.style.cssText = 'display:block;width:100%;height:100%;border:0'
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
    if (isolationOn()) runIsolated(host, slot, html)
    else runDirect(host, html)
  }, [html, slot])

  /*
   * A block that fills the slot rather than `display: contents`: an isolated frame sizes to
   * 100% of its parent, and `contents` has no box to be a percentage of. A direct tag is
   * unaffected — the slot itself is the fixed-size box either way.
   */
  return <div ref={ref} data-ad-tag={slot} className="size-full" />
}
