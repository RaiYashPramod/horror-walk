// What the test files share with each other.
import { readFileSync } from 'node:fs'
import type { Input } from '../src/codec.ts'
import { map_from_cells, parse_map, type Cell, type Doors, type MallMap, type Vec2 } from '../src/map.ts'
import { maze_paint } from '../src/maze.ts'
import { move_step, type PlayerState } from '../src/move.ts'
import { Trap, f } from '../src/num.ts'

/** Every door open, and only the gate shut. */
export const MAP_TEST_OPEN: Doors = { gate: true, exit: true }
export const MAP_TEST_SHUT: Doors = { gate: false, exit: true }

export const shared = (path: string): string => readFileSync(new URL(`../../shared/${path}`, import.meta.url), 'utf8')

export const fixture = (): MallMap => parse_map(shared('map/fixture.json'))

/** A point whose coordinates are f32. */
export const at = (x: number, z: number): Vec2 => ({ x: f(x), z: f(z) })

export const ascii = (s: string): Uint8Array => Uint8Array.from(Buffer.from(s, 'latin1'))

/** For the hot loops, where `expect` is slow. */
export function check(ok: boolean, what = 'check failed'): void {
  if (!ok) throw new Trap(what)
}

export function fresh(x: number, z: number): PlayerState {
  return {
    pos: at(x, z), yaw: 0, pitch: 0, stamina: 1, winded: false, crouched: false, sprinting: false, flashlight: false,
  }
}

export function pad(mx: number, mz: number, buttons: number): Input {
  return { seq: 0, view_tick: 0, mx, mz, yaw: 0, pitch: 0, buttons }
}

export function hold(start: PlayerState, inp: Input, m: MallMap, doors: Doors, steps: number): PlayerState {
  let p = start
  for (let i = 0; i < steps; i++) p = move_step(p, inp, m, doors)
  return p
}

/** `m` with other cells, and its lists to match. */
export function maze_test_with(m: MallMap, kinds: Uint8Array): MallMap {
  return map_from_cells(m.id, m.cell, m.w, m.h, kinds, m.rooms.map((room) => ({ ...room })), m.seed)
}

/** `m` with a rectangle of its cells made `kind`, and its lists to match. */
export function maze_test_fill(m: MallMap, from: Cell, w: number, h: number, kind: number): MallMap {
  const kinds = m.kinds.slice()
  maze_paint(kinds, m.w, from, w, h, kind)
  return maze_test_with(m, kinds)
}
