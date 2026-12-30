/** Where everything on the HUD is. One set of numbers, for the style sheets and for the test that nothing overlaps. */
export interface Box {
  x: 'left' | 'center' | 'right'
  /** `at`: `dy` is in percent of the screen's height, and the box begins `up` pixels above that. */
  y: 'top' | 'bottom' | 'at'
  /** Pixels from the edge, inside the safe area. Nothing if centred. */
  dx: number
  dy: number
  up?: number
  w: number
  h: number
}
export interface Rect { x: number; y: number; w: number; h: number }
export interface Viewport { w: number; h: number; inset: { left: number; right: number; top: number; bottom: number } }

const EDGE = 16
/** From this height on there is room for the larger map. */
export const TALL = 700
const THUMB = 56
const RING = 44
/** The part of the screen's short side that the enlarged map takes. */
export const MAP_LARGE = 0.6

export const STAMINA = { bar: 160, sign: 14, gap: 8 } as const
/** On either side of the noise meter's bar, which is as long as the stamina's and above it: its sign and its number. */
export const NOISE_SIDE = 34
/** Across the ring to hammer on. */
export const STRUGGLE_RING = 112
const CLOSE = { size: 44, gap: 8 } as const

/**
 * The pause sheet where there is no room for the tall one, in pixels from top to bottom: header, Resume, the settings and
 * Leave game. Of the settings, `rows` are always in view whole. The last ones, for voice, are only where
 * the screen is at least `SHEET_FITS` high; else they begin below the fade, for whoever scrolls.
 */
export const SHEET = {
  edge: 10, header: 32, button: 36, top: 8, gap: 4, fade: 16,
  rows: { calm: 40, slider: 36, quality: 81 },
  /** The switch, a gap and a slider. */
  last: 80,
} as const
const { edge, header, button, top, gap, fade, rows, last } = SHEET
/** What the rows that are always in view take, and what is around the settings. */
export const SHEET_ROWS = rows.calm + 2 * rows.slider + rows.quality + 3 * gap
export const SHEET_AROUND = 2 * edge + header + 2 * button + top + fade
/** The height, without insets, from which on everything is in view. */
export const SHEET_FITS = SHEET_AROUND + SHEET_ROWS + gap + last

export const mapSize = (screenH: number): number => (screenH >= TALL ? 132 : 104)

export function boxes(screenH: number) {
  const map = mapSize(screenH)
  return {
    strip: { x: 'left', y: 'top', dx: EDGE, dy: EDGE, w: 48, h: 20 },
    timer: { x: 'center', y: 'top', dx: 0, dy: EDGE, w: 180, h: 20 },
    /** What there is to do, under the time. Where the screen is low it is also under the pause button, which is near. */
    line: { x: 'center', y: 'top', dx: 0, dy: EDGE + (screenH >= TALL ? 26 : 46), w: 228, h: 20 },
    map: { x: 'right', y: 'top', dx: EDGE, dy: EDGE, w: map, h: map },
    pause: { x: 'right', y: 'top', dx: EDGE + map + 8, dy: EDGE, w: 44, h: 44 },
    /** The bar in the middle, its sign on the left and as much room on the right. */
    stamina: { x: 'center', y: 'bottom', dx: 0, dy: 18, w: STAMINA.bar + 2 * (STAMINA.sign + STAMINA.gap), h: 14 },
    noise: { x: 'center', y: 'bottom', dx: 0, dy: 40, w: STAMINA.bar + 2 * (NOISE_SIDE + STAMINA.gap), h: 14 },
    /** Where nothing else is while it is there. */
    struggle: { x: 'center', y: 'bottom', dx: 0, dy: 18, w: 228, h: STRUGGLE_RING + 24 },
    /** The ring and the word under it; the ring's centre is at 56 %. */
    hold: { x: 'center', y: 'at', dx: 0, dy: 56, up: RING / 2, w: 72, h: RING + 22 },
    flash: { x: 'right', y: 'bottom', dx: 20, dy: 20, w: THUMB, h: THUMB },
    crouch: { x: 'right', y: 'bottom', dx: 92, dy: 20, w: THUMB, h: THUMB },
    interact: { x: 'right', y: 'bottom', dx: 20, dy: 92, w: THUMB, h: THUMB },
    mic: { x: 'right', y: 'bottom', dx: 92, dy: 92, w: THUMB, h: THUMB },
    /** How the microphone is: a sign, and a word if it is not on. */
    voice: { x: 'left', y: 'bottom', dx: EDGE, dy: 15, w: 84, h: 20 },
  } satisfies Record<string, Box>
}

export function css(b: Box): string {
  const edge = (side: string, px: number) => `${side}:calc(${px}px + env(safe-area-inset-${side}, 0px));`
  const across = b.x === 'center' ? `left:calc(50% - ${b.w / 2}px);` : edge(b.x, b.dx)
  const down = b.y === 'at' ? `top:calc(${b.dy}% - ${b.up ?? 0}px);` : edge(b.y, b.dy)
  return `${across}${down}width:${b.w}px;height:${b.h}px;`
}

/** The cross that closes the enlarged map: outside its top right corner, so that it hides nothing on it. */
export const mapCloseCss =
  `left:calc(50% + ${(MAP_LARGE * 100) / 2}vmin + ${CLOSE.gap}px);top:calc(50% - ${(MAP_LARGE * 100) / 2}vmin);` +
  `right:auto;width:${CLOSE.size}px;height:${CLOSE.size}px;`

export function mapClosePlace({ w, h }: Viewport): Rect {
  const half = (MAP_LARGE * Math.min(w, h)) / 2
  return { x: w / 2 + half + CLOSE.gap, y: h / 2 - half, w: CLOSE.size, h: CLOSE.size }
}

/** A rule for `selector`, and another for tall screens if the part is elsewhere there. */
export function rule(selector: string, part: keyof ReturnType<typeof boxes>): string {
  const [low, tall] = [css(boxes(0)[part]), css(boxes(TALL)[part])]
  return `${selector}{${low}}` + (tall === low ? '' : `@media (min-height:${TALL}px){${selector}{${tall}}}`)
}

export function place(b: Box, { w, h, inset }: Viewport): Rect {
  const x = b.x === 'center' ? (w - b.w) / 2 : b.x === 'left' ? inset.left + b.dx : w - inset.right - b.dx - b.w
  const y = b.y === 'at' ? (h * b.dy) / 100 - (b.up ?? 0) : b.y === 'top' ? inset.top + b.dy : h - inset.bottom - b.dy - b.h
  return { x, y, w: b.w, h: b.h }
}
