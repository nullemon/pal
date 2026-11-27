import { describe, expect, it } from 'vitest'
import { adTagSize } from './adTagSize'

const atOptions = (w: number, h: number) =>
  `<script>\n  atOptions = {\n    'key' : 'abc',\n    'format' : 'iframe',\n    'height' : ${h},\n    'width' : ${w},\n    'params' : {}\n  };\n</script>\n<script src="https://bauval.org/22/abc"></script>`

describe('adTagSize', () => {
  it('reads the size an atOptions banner declares', () => {
    expect(adTagSize(atOptions(320, 50))).toEqual({ w: 320, h: 50 })
    expect(adTagSize(atOptions(160, 600))).toEqual({ w: 160, h: 600 })
  })

  it('reads data- attributes and plain width/height', () => {
    expect(adTagSize('<div data-width="300" data-height="250"></div>')).toEqual({ w: 300, h: 250 })
    expect(adTagSize('<iframe src="x" width="728" height="90"></iframe>')).toEqual({
      w: 728,
      h: 90,
    })
  })

  it('says nothing for a tag that does not declare a size', () => {
    expect(adTagSize('<script src="https://ads.example/t.js"></script>')).toBeNull()
    expect(adTagSize(null)).toBeNull()
  })

  it('ignores sizes no banner has, such as a tracking pixel', () => {
    expect(adTagSize('<img width="1" height="1">')).toBeNull()
  })
})
