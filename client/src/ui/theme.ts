/** What everything drawn over the game has in common: thin cold lines on near-black, and one red. */
export const NIGHT = '#05090a'
export const LINE = '#a9bbb8'
/** For what must be read first. */
export const INK = '#c9d6d4'
/** Only for the body and the last minute. As dark as red can be and still be readable as text (4.6:1 on `NIGHT`). */
export const BLOOD = '#db4241'

export const FONT = 'system-ui, sans-serif'
/** Ease-out-quint. */
export const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'

/** What covers what, from the bottom up. */
export const Z = {
  hud: 5,
  touch: 6,
  black: 8,
  screen: 9,
  enterPrompt: 10,
  mapLarge: 12,
  readout: 20,
  pause: 25,
  rotate: 30,
  rejected: 35,
  nameForm: 40,
  error: 50,
} as const

export function fade(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${alpha})`
}

/** The time turns red from here on. */
export const LAST_SECONDS = 60

/** A door with an arrow out of it, as polylines in a box of 14 × 14. */
export const EXIT_SIGN: readonly (readonly [number, number])[][] = [
  [[7.5, 1.5], [1.5, 1.5], [1.5, 12.5], [7.5, 12.5]],
  [[5.5, 7], [13, 7]],
  [[10, 4], [13, 7], [10, 10]],
]
