/** Who hears whom, how loudly, from which side and how dully: the decisions behind voice, without any Web Audio. */
import type { Vec2 } from '../sim/types'

/** Metres: up to the first a voice is at its full level, from the second on there is nothing of it. */
export const VOICE_FULL = 3
export const VOICE_REACH = 15
/** What gets through where nothing is in the way, and round a corner. */
export const CLEAR_HZ = 18000
export const MUFFLED_HZ = 800
/** Closer than this, a voice moves to the middle: one step should not throw it from ear to ear. */
const FACE_TO_FACE = 1
/** Never quite in one ear only. */
const WIDEST = 0.9

/** `out` is whoever got away, was caught or only watches. */
export type Role = 'in' | 'out'
/** `near` is by distance; `everywhere` at full level from nowhere in particular. */
export type Hearing = 'near' | 'everywhere' | 'not'

/** Those out of the round hear everybody. Those in it hear only each other. */
export function hearing(me: Role, them: Role): Hearing {
  return them === 'in' ? 'near' : me === 'out' ? 'everywhere' : 'not'
}

export interface VoiceMix {
  /** 0..1. */
  gain: number
  /** −1 left .. 1 right. */
  pan: number
  lowpassHz: number
}
export const silent = (): VoiceMix => ({ gain: 0, pan: 0, lowpassHz: CLEAR_HZ })

/** 1 up to `VOICE_FULL`, then down along an S to 0 at `VOICE_REACH`. */
export function voiceGain(distM: number): number {
  // Not a number is no distance at which to hear anybody.
  if (!(distM < VOICE_REACH)) return 0
  const t = Math.max((distM - VOICE_FULL) / (VOICE_REACH - VOICE_FULL), 0)
  return 1 - t * t * (3 - 2 * t)
}

/**
 * Somebody speaking at `at`, to an ear at `ear` that faces `yaw` (radians). `clear` is whether nothing is between them.
 * Writes to `out`.
 */
export function voiceMix(how: Hearing, ear: Vec2, yaw: number, at: Vec2, clear: boolean, out: VoiceMix): VoiceMix {
  out.gain = how === 'everywhere' ? 1 : 0
  out.pan = 0
  out.lowpassHz = CLEAR_HZ
  if (how !== 'near') return out
  const dx = at.x - ear.x
  const dz = at.z - ear.z
  const d = Math.hypot(dx, dz)
  out.gain = voiceGain(d)
  // Ahead is (sin, cos), so the right hand is at (cos, −sin).
  if (out.gain > 0) out.pan = (WIDEST * (dx * Math.cos(yaw) - dz * Math.sin(yaw))) / Math.max(d, FACE_TO_FACE)
  if (!clear) out.lowpassHz = MUFFLED_HZ
  return out
}

const SPEAKING_RMS = 0.012
const SPEAKING_HOLD_MS = 350

/** Whether somebody speaks, from the level of what they send. Lasts over the gaps between words. */
export class Speaking {
  on = false
  private until = -Infinity

  update(rms: number, now: number): boolean {
    if (rms >= SPEAKING_RMS) this.until = now + SPEAKING_HOLD_MS
    return (this.on = now < this.until)
  }
}
