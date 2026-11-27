/**
 * The creative size a network tag declares for itself, or null when it does not say.
 *
 * Most banner tags carry their size: `atOptions = { 'width' : 320, 'height' : 50 }`, a
 * `data-width`/`data-height` pair, or `width="300" height="250"` on an `<ins>` or `<iframe>`.
 * A slot reserves a box at its default size (728x90 for the anchor on a desktop), and when
 * the operator pastes a 320x50 unit into it the creative sits in one corner of a box twice
 * its size. Reading the size from the tag makes the box match whatever was actually pasted.
 *
 * Only a plausible banner size is believed (between 50 and 1000 px wide, 30 and 1000 tall):
 * a tag that says `width: 1` for a tracking pixel must not shrink the slot to nothing.
 */
export const adTagSize = (html: string | null | undefined): { w: number; h: number } | null => {
  if (!html) return null
  const read = (name: 'width' | 'height'): number | null => {
    const patterns = [
      // atOptions and similar config objects: 'width' : 320, "width": 320, width: 320
      new RegExp(`['"]?${name}['"]?\\s*:\\s*['"]?(\\d{2,4})`, 'i'),
      // data-width="320"
      new RegExp(`data-${name}\\s*=\\s*['"]?(\\d{2,4})`, 'i'),
      // width="320" on the creative element
      new RegExp(`\\s${name}\\s*=\\s*['"]?(\\d{2,4})`, 'i'),
    ]
    for (const re of patterns) {
      const m = re.exec(html)
      if (m?.[1]) return Number(m[1])
    }
    return null
  }
  const w = read('width')
  const h = read('height')
  if (w === null || h === null) return null
  if (w < 50 || w > 1000 || h < 30 || h > 1000) return null
  return { w, h }
}
