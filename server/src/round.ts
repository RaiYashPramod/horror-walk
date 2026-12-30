// Round flow, breakers and scoring: pure state, no clock and no network. `tick_round` is one 30 Hz server tick. Player
// ids are only ever compared, never used as indices.
import type { GameEvent } from './codec.ts'
import { dist, line_clear, type Doors, type MallMap, type Vec2 } from './map.ts'
import { F32_MAX, at, div, trap } from './num.ts'

export const COUNTDOWN_TICKS = 150
/** 8 minutes. */
export const ROUND_TICKS = 14400
export const RESULTS_TICKS = 450
/** Round ticks at which the lights fail: stage 1, then stage 2. */
const STAGE1_TICK = 7200
const STAGE2_TICK = 10800
const TICKS_PER_S = 30
/** Breakers to throw before the exit has power, and when one player is alone. */
const ROUND_BREAKERS = 3
const ROUND_BREAKERS_SOLO = 2
/** `Round.thrown` has a bit for each; a map's breakers after these cannot be thrown. */
const ROUND_MAX_BREAKERS = 8
/** Metres. */
const BREAKER_REACH = 1.5
/**
 * Ticks with an input that interact is held for to throw a breaker, and how many in a row without one only pause the
 * hold: inputs that arrive a little late are no reason to start again.
 */
export const BREAKER_HOLD = 60
export const BREAKER_PAUSE = 6
/** How far (metres) a breaker being thrown carries, and the exit grinding open. */
export const BREAKER_NOISE = 30
export const EXIT_NOISE = 20
const SCORE_ESCAPE = 100
const U16_MAX = 0xffff

export type Phase = 'Lobby' | 'Countdown' | 'Round' | 'Results'

export type Outcome = 'InLobby' | 'Inside' | 'Escaped' | 'Caught' | 'Spectating'

export interface Round {
  phase: Phase
  /** Ticks since the current phase began; stays 0 in the lobby. */
  phase_ticks: number
  /** 0, 1 or 2. */
  light_stage: number
  /** How many breakers open the exit: `ROUND_BREAKERS` until the countdown decides. */
  needed: number
  /** Bit i = breaker i, in `MallMap.breakers` order, has been thrown. */
  thrown: number
  /** Stays set through the results. */
  exit_open: boolean
}

const PHASE_WIRE: Readonly<Record<Phase, number>> = { Lobby: 0, Countdown: 1, Round: 2, Results: 3 }

/** The `phase` byte of `shared/protocol.md`. */
export function phase_wire(p: Phase): number {
  return PHASE_WIRE[p]
}

const OUTCOME_WIRE: Readonly<Record<Outcome, number>> = { InLobby: 0, Inside: 1, Escaped: 2, Caught: 3, Spectating: 4 }

/** The Results `outcome` byte of `shared/protocol.md`. */
export function outcome_wire(o: Outcome): number {
  return OUTCOME_WIRE[o]
}

export function round_new(): Round {
  return { phase: 'Lobby', phase_ticks: 0, light_stage: 0, needed: ROUND_BREAKERS, thrown: 0, exit_open: false }
}

function enter_phase(r: Round, phase: Phase): void {
  r.phase = phase
  r.phase_ticks = 0
}

/** Starts the countdown to a round for the `players` in the lobby, if there are any and it is the lobby. */
export function request_start(r: Round, players: number, ev: GameEvent[]): void {
  if (r.phase !== 'Lobby' || players === 0) return
  enter_phase(r, 'Countdown')
  r.needed = players === 1 ? ROUND_BREAKERS_SOLO : ROUND_BREAKERS
  ev.push({ kind: 'Countdown', seconds: div(COUNTDOWN_TICKS, TICKS_PER_S) })
}

/** Whether the next `tick_round` ends the countdown and opens the gate. */
export function gate_opens_this_tick(r: Round): boolean {
  return r.phase === 'Countdown' && r.phase_ticks + 1 >= COUNTDOWN_TICKS
}

/**
 * One server tick. `living_inside` counts the players alive in the maze; on the tick that opens the gate the caller has
 * already moved them in, so a round nobody entered ends at once.
 */
export function tick_round(r: Round, living_inside: number, ev: GameEvent[]): void {
  switch (r.phase) {
    case 'Lobby':
      break
    case 'Countdown': {
      const opens = gate_opens_this_tick(r)
      r.phase_ticks += 1
      if (opens) {
        enter_phase(r, 'Round')
        if (living_inside === 0) enter_phase(r, 'Results')
      } else if (r.phase_ticks % TICKS_PER_S === 0) {
        ev.push({ kind: 'Countdown', seconds: div(COUNTDOWN_TICKS - r.phase_ticks, TICKS_PER_S) })
      }
      break
    }
    case 'Round':
      r.phase_ticks += 1
      if (r.phase_ticks === STAGE1_TICK || r.phase_ticks === STAGE2_TICK) {
        r.light_stage += 1
        ev.push({ kind: 'LightsFail', stage: r.light_stage })
      }
      if (living_inside === 0 || r.phase_ticks >= ROUND_TICKS) enter_phase(r, 'Results')
      break
    case 'Results':
      r.phase_ticks += 1
      if (r.phase_ticks >= RESULTS_TICKS) Object.assign(r, round_new())
      break
    default:
      r.phase satisfies never
  }
}

export function gate_open(r: Round): boolean {
  return r.phase === 'Round'
}

/** Which doors can be walked through. */
export function round_doors(r: Round): Doors {
  return { gate: gate_open(r), exit: r.exit_open }
}

/** Seconds of round time left, rounded up, for the clock; 0 outside the round. */
export function time_left_s(r: Round): number {
  if (r.phase !== 'Round' || r.phase_ticks >= ROUND_TICKS) return 0
  return div(ROUND_TICKS - r.phase_ticks + TICKS_PER_S - 1, TICKS_PER_S)
}

/** Whole seconds of round time left, for the score; 0 outside the round. */
export function seconds_left(r: Round): number {
  if (r.phase !== 'Round' || r.phase_ticks >= ROUND_TICKS) return 0
  return div(ROUND_TICKS - r.phase_ticks, TICKS_PER_S)
}

/** How soon the entity has its breath back: it follows the lights. */
export function speed_stage(r: Round): number {
  return r.light_stage
}

/** The nearest breaker not thrown yet that is within reach of `pos` with nothing in between. */
export function breaker_in_reach(r: Round, m: MallMap, pos: Vec2): number | null {
  let best: number | null = null
  let best_dist = F32_MAX
  for (let id = 0; id < Math.min(m.breakers.length, ROUND_MAX_BREAKERS); id++) {
    if ((r.thrown & (1 << id)) !== 0) continue
    const spot = at(m.breakers, id)
    const d = dist(pos, spot)
    // A NaN distance is not within reach either.
    if (!(d <= BREAKER_REACH) || d >= best_dist || !line_clear(m, pos, spot, round_doors(r))) continue
    best = id
    best_dist = d
  }
  return best
}

/** Throws breaker `id`, one that `breaker_in_reach` gave. True if that has opened the exit. */
export function throw_breaker(r: Round, id: number, player: number, ev: GameEvent[]): boolean {
  if (id >= ROUND_MAX_BREAKERS) trap(`no bit for breaker ${id}`)
  r.thrown |= 1 << id
  ev.push({ kind: 'BreakerThrown', id, player })
  if (r.exit_open || popcount(r.thrown) < r.needed) return false
  r.exit_open = true
  ev.push({ kind: 'ExitOpen' })
  return true
}

function popcount(bits: number): number {
  let n = 0
  for (let rest = bits; rest !== 0; rest >>>= 1) n += rest & 1
  return n
}

/**
 * The team's score, given the seconds that were left as each player escaped: a hundred for each and what the last one
 * had left. Capped at what the wire can say, which four players never reach.
 */
export function round_score(escapes: readonly number[]): number {
  if (escapes.length === 0) return 0
  let last = U16_MAX
  for (const left of escapes) last = Math.min(last, left)
  return Math.min(SCORE_ESCAPE * escapes.length + last, U16_MAX)
}
