/** Every one-shot sound, as data: what a voice's hiss and tone do over time. */

export interface Layer {
  /** Peak level. Noise is weak in any one band, so its levels run above 1. */
  level: number
  /** Seconds to rise, stay and die away. */
  attack: number
  hold: number
  decay: number
  /** Starts at `hz` and slides to `to` over about `glide` seconds. */
  hz: number
  to: number
  glide: number
}

/** `at` seconds, level and pitch relative to the recipe. */
export type Beat = readonly [at: number, level: number, pitch: number]

export interface Recipe {
  noise: Layer | null
  /** Sharpness of the noise band. */
  q: number
  tone: Layer | null
  wave: OscillatorType
  /** How much of it the building gives back. */
  send: number
  beats: readonly Beat[]
}

const ONCE: readonly Beat[] = [[0, 1, 1]]

/** Seconds from the first beat until it has died away. */
export function lengthOf(r: Recipe): number {
  const layer = (l: Layer | null) => (l ? l.attack + l.hold + l.decay : 0)
  return r.beats[r.beats.length - 1]![0] + Math.max(layer(r.noise), layer(r.tone))
}

/** Uneven hits that thin out or thicken, the same every time. */
function clatter(n: number, seconds: number, level: (t: number) => number): readonly Beat[] {
  return Array.from({ length: n }, (_, i) => {
    const jitter = Math.sin(i * 12.9898) * 0.5
    const t = Math.max(i + jitter * 0.7, 0) / n
    return [t * seconds, level(t) * (0.7 + 0.6 * Math.abs(jitter)), 1 + 0.25 * jitter] as const
  })
}

/** A shoe on dusty tile: grit over a dull heel. */
export const STEP: Recipe = {
  noise: { level: 3.2, attack: 0.002, hold: 0.008, decay: 0.11, hz: 1500, to: 420, glide: 0.03 },
  q: 0.8,
  tone: { level: 0.5, attack: 0.003, hold: 0, decay: 0.13, hz: 115, to: 58, glide: 0.03 },
  wave: 'sine',
  send: 0.22,
  beats: [[0, 1, 1], [0.055, 0.32, 1.3]],
}

/** Its foot: more weight than anything that thin should have. */
export const TREAD: Recipe = {
  noise: { level: 3.4, attack: 0.006, hold: 0.02, decay: 0.24, hz: 240, to: 90, glide: 0.06 },
  q: 0.6,
  tone: { level: 0.95, attack: 0.006, hold: 0.03, decay: 0.42, hz: 82, to: 36, glide: 0.07 },
  wave: 'triangle',
  send: 0.5,
  beats: ONCE,
}

/** The other foot, which it does not lift. */
export const DRAG: Recipe = {
  noise: { level: 1.5, attack: 0.14, hold: 0.12, decay: 0.34, hz: 520, to: 1150, glide: 0.2 },
  q: 1.6,
  tone: { level: 0.05, attack: 0.1, hold: 0.1, decay: 0.25, hz: 148, to: 121, glide: 0.2 },
  wave: 'sawtooth',
  send: 0.45,
  beats: [[0.17, 1, 1], [0.31, 0.6, 1.2]],
}

/** Feeding. */
export const WET: Recipe = {
  noise: { level: 4, attack: 0.012, hold: 0.01, decay: 0.1, hz: 950, to: 260, glide: 0.035 },
  q: 3.5,
  tone: { level: 0.22, attack: 0.01, hold: 0, decay: 0.09, hz: 190, to: 85, glide: 0.03 },
  wave: 'sine',
  send: 0.12,
  beats: [[0, 1, 1], [0.06, 0.6, 1.5], [0.15, 0.8, 0.7]],
}
export const GULP: Recipe = {
  noise: { level: 1.6, attack: 0.05, hold: 0.05, decay: 0.2, hz: 300, to: 130, glide: 0.09 },
  q: 2,
  tone: { level: 0.6, attack: 0.03, hold: 0.03, decay: 0.18, hz: 125, to: 52, glide: 0.06 },
  wave: 'triangle',
  send: 0.12,
  beats: ONCE,
}

export const HEART: Recipe = {
  noise: { level: 0.8, attack: 0.01, hold: 0.01, decay: 0.09, hz: 110, to: 70, glide: 0.04 },
  q: 0.7,
  tone: { level: 0.65, attack: 0.012, hold: 0.015, decay: 0.13, hz: 66, to: 42, glide: 0.04 },
  wave: 'sine',
  send: 0,
  beats: [[0, 1, 1], [0.15, 0.62, 0.86]],
}

export const COUNTDOWN: Recipe = {
  noise: { level: 1.2, attack: 0.002, hold: 0, decay: 0.05, hz: 1300, to: 700, glide: 0.02 },
  q: 2.5,
  tone: { level: 0.26, attack: 0.003, hold: 0, decay: 0.3, hz: 196, to: 185, glide: 0.1 },
  wave: 'triangle',
  send: 0.1,
  beats: ONCE,
}

/** Slats going round the drum, for the second in which the shutter rises. */
export const RATTLE: Recipe = {
  noise: { level: 4.5, attack: 0.002, hold: 0.004, decay: 0.07, hz: 2500, to: 1500, glide: 0.03 },
  q: 3,
  tone: { level: 0.14, attack: 0.002, hold: 0, decay: 0.09, hz: 415, to: 400, glide: 0.05 },
  wave: 'square',
  send: 0.5,
  beats: clatter(19, 0.96, (t) => 0.5 + 0.4 * t),
}
export const MOTOR: Recipe = {
  noise: { level: 2.2, attack: 0.08, hold: 0.8, decay: 0.3, hz: 210, to: 300, glide: 0.5 },
  q: 0.9,
  tone: { level: 0.2, attack: 0.1, hold: 0.78, decay: 0.25, hz: 48, to: 63, glide: 0.4 },
  wave: 'sawtooth',
  send: 0.4,
  beats: ONCE,
}
/** The last slat meets the housing. */
export const CLANG: Recipe = {
  noise: { level: 5, attack: 0.002, hold: 0.01, decay: 0.3, hz: 900, to: 420, glide: 0.08 },
  q: 1.5,
  tone: { level: 0.3, attack: 0.002, hold: 0, decay: 0.7, hz: 173, to: 168, glide: 0.2 },
  wave: 'triangle',
  send: 0.8,
  beats: [[1, 1, 1], [1.05, 0.5, 1.4]],
}

/** Somebody threw a switch a long way off. Nobody else is here. */
export const BREAKER: Recipe = {
  noise: { level: 6, attack: 0.002, hold: 0.012, decay: 0.16, hz: 700, to: 240, glide: 0.04 },
  q: 1,
  tone: { level: 0.7, attack: 0.002, hold: 0.01, decay: 0.4, hz: 94, to: 47, glide: 0.06 },
  wave: 'triangle',
  send: 1,
  beats: [[0, 1, 1], [0.09, 0.45, 1.5]],
}
/** The tubes' ballasts running down with it. */
export const DIE_DOWN: Recipe = {
  noise: { level: 0.5, attack: 0.05, hold: 0.35, decay: 1, hz: 3200, to: 500, glide: 0.5 },
  q: 2.5,
  tone: { level: 0.1, attack: 0.04, hold: 0.45, decay: 1.3, hz: 200, to: 38, glide: 0.55 },
  wave: 'sawtooth',
  send: 0.5,
  beats: [[0.16, 1, 1]],
}

/** The catch scene, from its first frame: `Shriek` over this, `CATCH_MS` in catchScene.ts for the rest. */
export const CATCH_HIT: Recipe = {
  noise: { level: 9, attack: 0.001, hold: 0.035, decay: 0.03, hz: 2600, to: 1200, glide: 0.03 },
  q: 0.4,
  tone: { level: 1.7, attack: 0.002, hold: 0.04, decay: 0.25, hz: 95, to: 45, glide: 0.03 },
  wave: 'sine',
  send: 0.5,
  beats: ONCE,
}
/** Bone, and then something wet. */
export const CATCH_CRACK: Recipe = {
  noise: { level: 9, attack: 0.001, hold: 0.008, decay: 0.09, hz: 2100, to: 330, glide: 0.022 },
  q: 1.1,
  tone: { level: 0.9, attack: 0.001, hold: 0.005, decay: 0.12, hz: 210, to: 58, glide: 0.02 },
  wave: 'triangle',
  send: 0.15,
  beats: [[0.8, 1, 1], [0.828, 0.7, 1.5], [0.862, 0.85, 0.75], [0.96, 0.4, 0.5], [1.05, 0.25, 0.65], [1.5, 0.8, 0.35]],
}
/** In the softer form of the scene the player is let down slowly, and the last of it comes when they are down. */
export const CATCH_CRACK_SOFT: Recipe = { ...CATCH_CRACK, beats: [...CATCH_CRACK.beats.slice(0, -1), [2.2, 0.8, 0.35]] }
/** One's own, giving up. */
export const CATCH_HEART: Recipe = {
  ...HEART,
  tone: { level: 0.95, attack: 0.012, hold: 0.02, decay: 0.16, hz: 66, to: 40, glide: 0.04 },
  beats: [[1.56, 0.9, 1], [1.72, 0.55, 0.86], [2.2, 0.6, 0.95], [2.38, 0.35, 0.8]],
}

/** Its hands close. No scream: that is for the end. */
export const GRAB: Recipe = {
  noise: { level: 6, attack: 0.002, hold: 0.02, decay: 0.2, hz: 760, to: 190, glide: 0.05 },
  q: 0.8,
  tone: { level: 1, attack: 0.003, hold: 0.04, decay: 0.4, hz: 118, to: 44, glide: 0.08 },
  wave: 'triangle',
  send: 0.4,
  beats: [[0, 1, 1], [0.08, 0.6, 0.7]],
}
/** Breath forced out through one's teeth, once for each press. */
export const STRAIN: Recipe = {
  noise: { level: 1.6, attack: 0.012, hold: 0.02, decay: 0.12, hz: 950, to: 1700, glide: 0.05 },
  q: 1.5,
  tone: { level: 0.05, attack: 0.012, hold: 0.02, decay: 0.09, hz: 168, to: 132, glide: 0.05 },
  wave: 'sawtooth',
  send: 0.1,
  beats: ONCE,
}
/** A blow, cloth tearing, and one's own gasp. */
export const SHOVE: Recipe = {
  noise: { level: 6.5, attack: 0.002, hold: 0.02, decay: 0.22, hz: 1500, to: 320, glide: 0.05 },
  q: 0.8,
  tone: { level: 1, attack: 0.002, hold: 0.02, decay: 0.24, hz: 165, to: 50, glide: 0.05 },
  wave: 'triangle',
  send: 0.45,
  beats: [[0, 1, 1], [0.1, 0.45, 2], [0.42, 0.22, 1.5]],
}
/** It has seen somebody, and comes. */
export const CHARGE: Recipe = {
  noise: { level: 4.5, attack: 0.12, hold: 0.32, decay: 0.5, hz: 320, to: 1500, glide: 0.22 },
  q: 1.1,
  tone: { level: 0.55, attack: 0.1, hold: 0.35, decay: 0.45, hz: 68, to: 172, glide: 0.24 },
  wave: 'sawtooth',
  send: 0.8,
  beats: ONCE,
}
/** It has run itself out of breath: a rattle that gives way, and then the air dragged back in, over and over. */
export const SPENT: Recipe = {
  noise: { level: 3.6, attack: 0.05, hold: 0.2, decay: 0.7, hz: 1500, to: 260, glide: 0.3 },
  q: 1.4,
  tone: { level: 0.4, attack: 0.04, hold: 0.15, decay: 0.7, hz: 150, to: 46, glide: 0.3 },
  wave: 'sawtooth',
  send: 0.7,
  beats: ONCE,
}
export const WHEEZE: Recipe = {
  noise: { level: 3.2, attack: 0.3, hold: 0.1, decay: 0.35, hz: 620, to: 1750, glide: 0.25 },
  q: 2.4,
  tone: { level: 0.05, attack: 0.25, hold: 0.1, decay: 0.3, hz: 96, to: 128, glide: 0.2 },
  wave: 'sawtooth',
  send: 0.5,
  beats: [[0, 1, 1], [0.78, 0.6, 0.55]],
}

/** A door, and then air that moves. */
export const ESCAPED_DOOR: Recipe = { ...CLANG, send: 0.6, beats: [[0, 0.5, 0.7]] }
export const ESCAPED_AIR: Recipe = {
  noise: { level: 0.8, attack: 1.3, hold: 0.4, decay: 3, hz: 180, to: 1900, glide: 0.9 },
  q: 0.5,
  tone: null,
  wave: 'sine',
  send: 0,
  beats: [[0.25, 1, 1]],
}

/** Building noises: a loose panel cooling, and the announcements that nobody switched off. */
export const TICK: Recipe = {
  noise: { level: 1.5, attack: 0.001, hold: 0, decay: 0.03, hz: 3100, to: 2400, glide: 0.02 },
  q: 5,
  tone: { level: 0.25, attack: 0.001, hold: 0, decay: 0.45, hz: 1270, to: 1262, glide: 0.1 },
  wave: 'sine',
  send: 1,
  beats: [[0, 1, 1], [0.19, 0.4, 1.02], [0.31, 0.2, 0.97]],
}
export const PA_CRACKLE: Recipe = {
  noise: { level: 2.6, attack: 0.001, hold: 0.01, decay: 0.05, hz: 1700, to: 1500, glide: 0.05 },
  q: 2.2,
  tone: { level: 0.05, attack: 0.004, hold: 0.02, decay: 0.09, hz: 480, to: 455, glide: 0.05 },
  wave: 'square',
  send: 0.9,
  beats: clatter(13, 1.5, (t) => 0.25 + 0.75 * Math.sin(Math.PI * t)),
}

/** Everything a voice may be asked to play, for checking them all. */
export const RECIPES: Record<string, Recipe> = {
  STEP, TREAD, DRAG, WET, GULP, HEART, COUNTDOWN, RATTLE, MOTOR, CLANG, BREAKER, DIE_DOWN,
  CATCH_HIT, CATCH_CRACK, CATCH_CRACK_SOFT, CATCH_HEART, GRAB, STRAIN, SHOVE, CHARGE, SPENT, WHEEZE, ESCAPED_DOOR, ESCAPED_AIR, TICK, PA_CRACKLE,
}
