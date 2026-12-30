// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { Settings } from '../src/game/settings'
import { PauseMenu } from '../src/ui/pause'
import { boxes, css, mapClosePlace, place, type Rect, SHEET, SHEET_AROUND, SHEET_FITS, SHEET_ROWS, STRUGGLE_RING, type Viewport } from '../src/ui/layout'

const NONE = { left: 0, right: 0, top: 0, bottom: 0 }
const VIEWS: Viewport[] = [
  { w: 640, h: 360, inset: { ...NONE, left: 44, right: 44 } },
  { w: 844, h: 390, inset: { ...NONE, left: 47, right: 47, bottom: 21 } },
  { w: 1440, h: 900, inset: NONE },
]
const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

describe.each(VIEWS)('the HUD at $w × $h', (view) => {
  const rects = Object.entries(boxes(view.h)).map(([name, box]) => [name, place(box, view)] as const)

  it('has every part, touch buttons included', () => {
    expect(rects.map(([name]) => name).sort()).toEqual(
      ['crouch', 'flash', 'hold', 'interact', 'line', 'map', 'mic', 'noise', 'pause', 'stamina', 'strip', 'struggle', 'timer', 'voice'])
  })

  /** While this is there, none of the others are. */
  const together = rects.filter(([name]) => name !== 'struggle')

  it('has no part on top of another', () => {
    for (const [i, [a, ra]] of together.entries()) for (const [b, rb] of together.slice(i + 1)) expect(overlap(ra, rb), `${a} and ${b}`).toBe(false)
  })

  it('stays on the screen, inside the safe area', () => {
    for (const [name, r] of rects) {
      expect(r.x, name).toBeGreaterThanOrEqual(view.inset.left)
      expect(r.y, name).toBeGreaterThanOrEqual(view.inset.top)
      expect(r.x + r.w, name).toBeLessThanOrEqual(view.w - view.inset.right)
      expect(r.y + r.h, name).toBeLessThanOrEqual(view.h - view.inset.bottom)
    }
  })

  it('has the cross that closes the large map beside it, clear of everything else', () => {
    const cross = mapClosePlace(view)
    const side = 0.6 * Math.min(view.w, view.h)
    expect(cross.x).toBeGreaterThanOrEqual((view.w + side) / 2)
    expect([cross.w, cross.h]).toEqual([44, 44])
    // The small map is not there while the large one is.
    for (const [name, r] of rects) if (name !== 'map') expect(overlap(cross, r), name).toBe(false)
    expect(overlap(cross, { x: view.w / 3, y: view.h / 3, w: view.w / 3, h: view.h / 3 })).toBe(false)
  })

  it('keeps the stamina bar off the home indicator', () => {
    const { stamina } = Object.fromEntries(rects)
    expect(view.h - view.inset.bottom - (stamina!.y + stamina!.h)).toBeGreaterThanOrEqual(14)
  })

  it('leaves the centre third to the game, but for the ring', () => {
    const centre = { x: view.w / 3, y: view.h / 3, w: view.w / 3, h: view.h / 3 }
    for (const [name, r] of together) if (name !== 'hold') expect(overlap(r, centre), name).toBe(false)
  })

  it('has the ring to hammer on low in the middle, and large', () => {
    const { struggle } = Object.fromEntries(rects)
    expect(struggle!.x + struggle!.w / 2).toBeCloseTo(view.w / 2, 0)
    expect(struggle!.y).toBeGreaterThan(view.h / 2)
    expect(STRUGGLE_RING).toBeGreaterThanOrEqual(96)
  })

  it('has targets big enough for a thumb', () => {
    for (const [name, r] of rects) if (['crouch', 'flash', 'interact', 'map', 'mic', 'pause'].includes(name)) expect(Math.min(r.w, r.h)).toBeGreaterThanOrEqual(44)
  })
})

describe('the pause sheet where the screen is low', () => {
  it.each([[640, 360, 0], [844, 390, 0], [844, 390, 21], [812, 375, 21], [932, 430, 21]])('has no row cut in half at %d × %d with an inset of %d', (_, h, inset) => {
    /** From the top of the settings to where the fade begins, and to where nothing is seen any more. */
    const clear = h - inset - SHEET_AROUND
    const gone = clear + SHEET.fade
    const fits = clear >= SHEET_ROWS + SHEET.gap + SHEET.last
    if (!fits) expect(h).toBeLessThan(SHEET_FITS + 21)
    // Else the others fill the clear part, and the last comes a fade after that.
    const last = fits ? SHEET_ROWS + SHEET.gap : Math.max(clear, SHEET_ROWS) + SHEET.fade
    expect(clear).toBeGreaterThanOrEqual(SHEET_ROWS)
    if (fits) expect(last + SHEET.last).toBeLessThanOrEqual(clear)
    else expect(last).toBeGreaterThanOrEqual(gone)
  })

  it('has the numbers in its style sheet', () => {
    const menu = new PauseMenu(new Settings(() => localStorage, false))
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent).join('')
    menu.dispose()
    expect(css).toContain(`@media (max-height: ${SHEET_FITS + 20}px)`)
    expect(css).toContain(`#pause fieldset { height: ${SHEET.rows.quality}px; }`)
  })
})

it('makes a smaller map of a low screen', () => {
  expect([boxes(699).map.w, boxes(700).map.w]).toEqual([104, 132])
})

it('puts the same numbers into the style sheet', () => {
  expect(css({ x: 'right', y: 'top', dx: 16, dy: 12, w: 44, h: 40 })).toBe(
    'right:calc(16px + env(safe-area-inset-right, 0px));top:calc(12px + env(safe-area-inset-top, 0px));width:44px;height:40px;')
  expect(css({ x: 'center', y: 'at', dx: 0, dy: 56, up: 22, w: 72, h: 66 })).toBe(
    'left:calc(50% - 36px);top:calc(56% - 22px);width:72px;height:66px;')
})
