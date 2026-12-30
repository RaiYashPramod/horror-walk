/** Somebody else's catch as a function of time since it: what the entity does and what becomes of them. No drawing. */
import { hash } from '../render/lightPlan'
import { CATCH_MS } from './catchScene'

/**
 * Milliseconds, on the same clock as the victim's own scene: the hands take hold as its `kill` begins, and open. Until
 * `seen` the lamps leave it to be looked at.
 */
export const ONLOOK_MS = { kill: CATCH_MS.grab, release: 1050, down: CATCH_MS.floor, over: 1200, seen: CATCH_MS.end } as const
/** How long the torch they dropped still gives light. */
export const TORCH_MS = 8000
/** Seconds into `scream` at which its mouth is open. */
const SCREAM_FROM = 2 / 30

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1)
const ease = (v: number) => v * v * (3 - 2 * v)
const along = (t: number, from: number, to: number) => clamp01((t - from) / (to - from))

/** The clip it plays `tMs` after the catch; null when it is back to what its state says. */
export function ghostClip(tMs: number): 'scream' | 'kill' | null {
  return tMs < 0 || tMs >= ONLOOK_MS.over ? null : tMs < ONLOOK_MS.kill ? 'scream' : 'kill'
}

/** Seconds into that clip. */
export function ghostTime(tMs: number): number {
  return tMs < ONLOOK_MS.kill ? SCREAM_FROM + tMs / 1000 : (tMs - ONLOOK_MS.kill) / 1000
}

export interface VictimPose {
  /** 0..1 of the way from where they stood into its hands. */
  pull: number
  /** 0 upright, and as high as its hands hold them, .. 1 lying on the floor. */
  tip: number
  /** Seconds they have been kicking for. It stops there when they are let go. */
  kicked: number
  /** 0..1: how hard they fight it. */
  fight: number
}

/** Written to `out`. From `ONLOOK_MS.down` on they lie still, so `Infinity` is how to have somebody lie there. */
export function victimPose(tMs: number, out: VictimPose): VictimPose {
  out.pull = ease(along(tMs, 0, ONLOOK_MS.kill))
  // Gathering speed, as things do that fall.
  out.tip = along(tMs, ONLOOK_MS.release, ONLOOK_MS.down) ** 2
  out.kicked = Math.min(Math.max(tMs, 0), ONLOOK_MS.release) / 1000
  // Its hands close at `held`, and that is the end of it.
  out.fight = ease(along(tMs, 0, ONLOOK_MS.kill)) * (1 - ease(along(tMs, CATCH_MS.kill, ONLOOK_MS.release)))
  return out
}

/** At most once in this time does the dropped torch dim or come back: never more than three changes in any second. */
export const TORCH_SPELL_MS = 400
/** How long each change takes. */
const TORCH_CHANGE_MS = 300
const TORCH_FAILS_FROM = 2000
const TORCH_FAILING = 0.15

/** What is left of its light in the `n`th spell. */
function spell(n: number, seed: number): number {
  const at = n * TORCH_SPELL_MS
  if (at < TORCH_FAILS_FROM) return 1
  return hash(seed, n, 7) < 0.1 + 0.7 * (at / TORCH_MS) ** 2 ? TORCH_FAILING : 1
}

/**
 * 0..1: the dropped torch, `tMs` after the catch. It leaves the hand with the grab, and fails more and more often; if
 * `soft`, it only fades. It is a real light on the floor, so it must not strobe.
 */
export function torchLevel(tMs: number, seed: number, soft = false): number {
  if (tMs < CATCH_MS.grab || tMs >= TORCH_MS) return 0
  const left = 1 - (tMs / TORCH_MS) ** 3
  if (soft) return left
  const n = Math.floor(tMs / TORCH_SPELL_MS)
  const [from, to] = [spell(n - 1, seed), spell(n, seed)]
  return left * (from + (to - from) * ease(along(tMs % TORCH_SPELL_MS, 0, TORCH_CHANGE_MS)))
}
