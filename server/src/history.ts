// Where the entity and the players were over the last ticks, so the server can judge a client's action against what that
// client was looking at. A fixed ring: a slot is written over in place, never replaced. Ticks and ids come from clients,
// so nothing is indexed by them except modulo the ring size.
import type { Vec2 } from './map.ts'
import { at, put } from './num.ts'

/** Furthest back, in ticks, that a client's view may be. */
export const MAX_REWIND = 30
/** Ring slots. Must exceed `MAX_REWIND` so every tick in the window has its own slot. */
export const HISTORY_TICKS = 32
/** Players kept per tick; any beyond these are ignored. */
export const HISTORY_PLAYERS = 4

interface Frame {
  /** False until the slot is first written. */
  used: boolean
  tick: number
  entity: Vec2
  /** How many of `ids` and `spots` are filled. */
  count: number
  ids: Uint8Array
  spots: Vec2[]
}

export interface History {
  /** The frame for tick `t` is at `t % HISTORY_TICKS`, until a later lap overwrites it. */
  frames: Frame[]
  /** Entity position of the most recent record, the origin before the first. */
  latest: Vec2
}

const ORIGIN: Vec2 = { x: 0, z: 0 }

export function history_new(): History {
  const frames = Array.from({ length: HISTORY_TICKS }, (): Frame => ({
    used: false,
    tick: 0,
    entity: ORIGIN,
    count: 0,
    ids: new Uint8Array(HISTORY_PLAYERS),
    spots: new Array<Vec2>(HISTORY_PLAYERS).fill(ORIGIN),
  }))
  return { frames, latest: ORIGIN }
}

export function history_record(
  h: History, tick: number, entity: Vec2, players: readonly (readonly [id: number, spot: Vec2])[],
): void {
  const frame = at(h.frames, tick % HISTORY_TICKS)
  frame.used = true
  frame.tick = tick
  frame.entity = entity
  frame.count = 0
  for (let i = 0; i < Math.min(players.length, HISTORY_PLAYERS); i++) {
    const [id, spot] = at(players, i)
    put(frame.ids, i, id)
    put(frame.spots, i, spot)
    frame.count += 1
  }
  h.latest = entity
}

/** `view_tick` limited to `now - MAX_REWIND ..= now`, not going below tick 0. */
export function history_clamp_view(view_tick: number, now: number): number {
  const oldest = now > MAX_REWIND ? now - MAX_REWIND : 0
  if (view_tick > now) return now
  if (view_tick < oldest) return oldest
  return view_tick
}

/** The entity's position at the clamped `tick`, or its latest one if that tick was not recorded. */
export function history_entity_at(h: History, tick: number, now: number): Vec2 {
  const t = history_clamp_view(tick, now)
  const frame = at(h.frames, t % HISTORY_TICKS)
  if (frame.used && frame.tick === t) return frame.entity
  return h.latest
}

/** Player `id`'s position at the clamped `tick`; null if it was not recorded then. */
export function history_player_at(h: History, id: number, tick: number, now: number): Vec2 | null {
  const t = history_clamp_view(tick, now)
  const frame = at(h.frames, t % HISTORY_TICKS)
  if (!frame.used || frame.tick !== t) return null
  for (let i = 0; i < frame.count; i++) {
    if (at(frame.ids, i) === id) return at(frame.spots, i)
  }
  return null
}
