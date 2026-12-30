// Plays a recorded game into the server. `fixtures/README.md` says how one is laid out.
import { Reader } from '../src/bytes.ts'
import type { Outcome, Phase } from '../src/round.ts'
import { World, type Outbound } from '../src/world.ts'
import { check } from './helpers.ts'
import { some } from './world_helpers.ts'

export const OPEN = 1
export const CLOSE = 2
export const MESSAGE = 3
export const STEP = 4
export const SENT = 5
export const STATE = 6
/** `Round.phase_ticks` was set by hand, to get to the late parts of a round. */
export const JUMP = 7

export interface Replayed {
  ticks: number
  /** Messages compared, and their bytes. */
  messages: number
  bytes: number
  most_thrown: number
  most_light_stage: number
  /** The most often that anybody was grabbed, and how often somebody tore loose. */
  most_grabs: number
  freed: number
  /** How many came into the round that was on, and how often somebody held changed or lost their connection. */
  joined: number
  taken_over: number
  dropped: number
  phases: Set<Phase>
  outcomes: Set<Outcome>
}

const f32_bits = new DataView(new ArrayBuffer(4))

export function bits(x: number): number {
  f32_bits.setFloat32(0, x)
  return f32_bits.getUint32(0)
}

const hex = (b: Uint8Array): string => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('hex')

/** Throws at the first message or state that is not the recorded one, to the bit. */
export function replay(recording: Uint8Array): Replayed {
  const r = new Reader(recording)
  const u8 = (): number => some(r.u8())
  const u32 = (): number => some(r.u32_le())
  const u64 = (): bigint => some(r.u64_le())
  const block = (): Uint8Array => some(r.take(some(r.u16_le())))
  const same = (what: string, got: unknown, want: unknown): void =>
    check(got === want, `tick ${w.tick}, ${what}: ${got}, and ${want} in the recording`)

  const seed = u64()
  const w = World.new(seed, u64())
  const seen: Replayed = {
    ticks: 0, messages: 0, bytes: 0, most_thrown: 0, most_light_stage: 0, most_grabs: 0, freed: 0, joined: 0, taken_over: 0, dropped: 0,
    phases: new Set(), outcomes: new Set(),
  }
  let out: Outbound[] = []
  const expect_sent = (): void => {
    const conn = u32()
    const close = some(r.u16_le())
    const want = block()
    const o = out.shift()
    if (o === undefined) throw new Error(`tick ${w.tick}: nothing sent, and in the recording ${hex(want)}`)
    same('connection', o.conn, conn)
    same('close code', o.close ?? 0, close)
    same('message', hex(o.bytes.view_of()), hex(want))
    seen.messages += 1
    seen.bytes += want.length
  }
  const expect_state = (): void => {
    same('players', w.players.length, u8())
    for (const { id, st } of w.players) {
      same(`x of ${id}`, bits(st.pos.x), u32())
      same(`z of ${id}`, bits(st.pos.z), u32())
      same(`stamina of ${id}`, bits(st.stamina), u32())
    }
    same('entity', w.ent !== null, u8() === 1)
    if (w.ent === null) return
    same('entity x', bits(w.ent.pos.x), u32())
    same('entity z', bits(w.ent.pos.z), u32())
    same('entity yaw', w.ent.yaw, r.u16_le())
    same('entity rng', w.ent.rng.v, u64())
  }

  while (r.remaining() > 0) {
    const kind = u8()
    // Everything sent has been in the recording before the next thing happens.
    if (kind !== SENT) same('messages too many', out.length, 0)
    if (kind === OPEN) {
      w.on_open(u32())
    } else if (kind === CLOSE) {
      const conn = u32()
      if (w.players.some((p) => p.conn === conn && p.held !== null)) seen.dropped += 1
      w.on_close(conn)
    } else if (kind === MESSAGE) {
      const conn = u32()
      const now = u64()
      out = []
      const inside = w.players.filter((p) => p.outcome === 'Inside').length
      const held = w.players.find((p) => p.held !== null && p.conn !== null)
      const was = held?.conn
      w.on_message(conn, block(), now, out)
      if (w.players.filter((p) => p.outcome === 'Inside').length > inside) seen.joined += 1
      if (held !== undefined && held.conn !== was) seen.taken_over += 1
    } else if (kind === STEP) {
      out = []
      const held = w.players.filter((p) => p.held !== null)
      w.step(out)
      seen.freed += held.filter((p) => p.held === null && p.outcome === 'Inside').length
      seen.ticks += 1
      seen.most_thrown = Math.max(seen.most_thrown, w.round.thrown.toString(2).replaceAll('0', '').length)
      seen.most_light_stage = Math.max(seen.most_light_stage, w.round.light_stage)
      seen.phases.add(w.round.phase)
      for (const p of w.players) {
        seen.outcomes.add(p.outcome)
        seen.most_grabs = Math.max(seen.most_grabs, p.grabs)
      }
    } else if (kind === JUMP) {
      w.round.phase_ticks = u32()
    } else if (kind === SENT) {
      expect_sent()
    } else {
      same('record', kind, STATE)
      expect_state()
    }
  }
  same('messages too many', out.length, 0)
  return seen
}
