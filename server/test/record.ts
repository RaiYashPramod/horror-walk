// Records the games in `fixtures/`: `node test/record.ts` in server/. `fixtures/README.md` says when, and how one is laid
// out. Bots play whole rounds in this process; of the seeds tried, the first whose game has everything wanted is kept.
import { writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { Bytes } from '../src/bytes.ts'
import { maze_pick } from '../src/maze.ts'
import { at } from '../src/num.ts'
import { SESSION_VERSION, world_player_on } from '../src/session.ts'
import { World, type Outbound } from '../src/world.ts'
import { bot_goal, bot_input, bots_new } from './bots.ts'
import { CLOSE, JUMP, MESSAGE, OPEN, SENT, STATE, STEP, bits, replay, type Replayed } from './recorded.ts'
import { world_test_hello } from './world_helpers.ts'

/** Ticks of the lobby after the round that are part of a game. */
const AFTER = 20

/** A world, and everything done to it and sent by it. */
class Recorder {
  readonly world: World
  readonly bytes = new Bytes()

  constructor(seed: bigint) {
    this.bytes.push_u64_le(seed)
    this.bytes.push_u64_le(0n)
    this.world = World.new(seed, 0n)
  }

  open(conn: number): void {
    this.bytes.push_byte(OPEN)
    this.bytes.push_u32_le(conn)
    this.world.on_open(conn)
  }

  close(conn: number): void {
    this.bytes.push_byte(CLOSE)
    this.bytes.push_u32_le(conn)
    this.world.on_close(conn)
  }

  send(conn: number, payload: Uint8Array): void {
    const now = (BigInt(this.world.tick) * 1_000_000_000n) / 30n
    this.bytes.push_byte(MESSAGE)
    this.bytes.push_u32_le(conn)
    this.bytes.push_u64_le(now)
    this.block(payload)
    const out: Outbound[] = []
    this.world.on_message(conn, payload, now, out)
    this.sent(out)
  }

  jump(phase_ticks: number): void {
    this.bytes.push_byte(JUMP)
    this.bytes.push_u32_le(phase_ticks)
    this.world.round.phase_ticks = phase_ticks
  }

  step(): void {
    this.bytes.push_byte(STEP)
    const out: Outbound[] = []
    this.world.step(out)
    this.sent(out)
    this.state()
  }

  private block(b: Uint8Array): void {
    this.bytes.push_u16_le(b.length)
    this.bytes.push_bytes(b)
  }

  private sent(out: readonly Outbound[]): void {
    for (const o of out) {
      this.bytes.push_byte(SENT)
      this.bytes.push_u32_le(o.conn)
      this.bytes.push_u16_le(o.close ?? 0)
      this.block(o.bytes.view_of())
    }
  }

  private state(): void {
    const { bytes, world: { players, ent } } = this
    bytes.push_byte(STATE)
    bytes.push_byte(players.length)
    for (const { st } of players) for (const v of [st.pos.x, st.pos.z, st.stamina]) bytes.push_u32_le(bits(v))
    bytes.push_byte(ent === null ? 0 : 1)
    if (ent === null) return
    bytes.push_u32_le(bits(ent.pos.x))
    bytes.push_u32_le(bits(ent.pos.z))
    bytes.push_u16_le(ent.yaw)
    bytes.push_u64_le(ent.rng.v)
  }
}

interface Plan {
  players: number
  /** Lost and doubled inputs, old views, and now and then a new connection. */
  wild: boolean
  /** The tick of the round to go on from, once its gate has opened. */
  from?: number
  /**
   * The last of the players comes in 300 ticks into the round. Whoever is held first goes on over a new connection, and
   * whoever is held next loses theirs, and comes back 20 ticks later.
   */
  late?: boolean
}

/** A whole game: joining, the countdown, the round, the results and `AFTER` ticks of the lobby after them. */
function record(seed: bigint, { players, wild, from, late = false }: Plan): Uint8Array {
  const r = new Recorder(seed)
  const w = r.world
  const rng = { v: seed ^ 0x5eedn }
  const chance = (one_in: number): boolean => wild && maze_pick(rng, one_in) === 0
  const bots = bots_new(players)
  const hello = (token: number): Uint8Array => world_test_hello(SESSION_VERSION, token, `p${token}`)
  let conns = players
  const join = (i: number): void => {
    const { conn } = at(bots, i)
    r.open(conn)
    r.send(conn, hello(i + 1))
  }
  for (let i = 0; i < players - (late ? 1 : 0); i++) join(i)
  let holds = 0
  let seized = false
  r.send(1, Uint8Array.of(4))
  let over = false
  for (let after = 0; after < AFTER;) {
    if (late && w.round.phase === 'Round' && w.round.phase_ticks === 300) join(players - 1)
    const victim = w.players.find((p) => p.held !== null && p.held.left === 90)
    if (late && victim !== undefined && !seized) {
      holds += 1
      const i = bots.findIndex((b) => b.conn === victim.conn)
      const b = at(bots, i)
      if (holds === 2) {
        r.close(b.conn)
        for (let n = 0; n < 20; n++) r.step()
      }
      if (holds <= 2) {
        conns += 1
        b.conn = conns
        b.seq = 0
        join(i)
      }
    }
    seized = victim !== undefined
    bots.forEach((b, i) => {
      const p = world_player_on(w, b.conn)
      if (p === null || at(w.players, p).outcome !== 'Inside') return
      if (at(w.players, p).held === null && chance(150)) {
        r.close(b.conn)
        for (let n = maze_pick(rng, 30); n > 0; n--) r.step()
        conns += 1
        b.conn = conns
        b.seq = 0
        r.open(b.conn)
        r.send(b.conn, hello(i + 1))
        return
      }
      const inp = bot_input(w, b, p, bot_goal(w, p), true)
      if (chance(12)) return
      // `view_tick`, up to 15 ticks old.
      if (wild) new DataView(inp.buffer, inp.byteOffset).setUint32(5, Math.max(w.tick - maze_pick(rng, 16), 0), true)
      r.send(b.conn, inp)
      if (chance(12)) r.send(b.conn, inp)
    })
    r.step()
    if (from !== undefined && w.round.phase === 'Round' && w.round.phase_ticks === 1) r.jump(from)
    if (w.round.phase === 'Results') over = true
    if (over && w.round.phase === 'Lobby') after += 1
  }
  return r.bytes.view_of().slice()
}

const has = (g: Replayed, ...outcomes: readonly string[]): boolean => outcomes.every((o) => [...g.outcomes].some((h) => h === o))

const GAMES: readonly { name: string; plan: Plan; wanted: (g: Replayed) => boolean }[] = [
  { name: 'solo-escaped', plan: { players: 1, wild: false }, wanted: (g) => has(g, 'Escaped') },
  { name: 'solo-caught', plan: { players: 1, wild: true }, wanted: (g) => has(g, 'Caught') && g.freed === 2 },
  { name: 'solo-out-of-time', plan: { players: 1, wild: true, from: 14000 }, wanted: (g) => has(g, 'Caught') && g.most_grabs === 0 },
  {
    name: 'four-lights-fail', plan: { players: 4, wild: false, from: 7000 },
    wanted: (g) => has(g, 'Caught', 'Escaped') && g.most_light_stage > 0 && g.freed > 0,
  },
  {
    name: 'late-and-dropped', plan: { players: 3, wild: false, late: true },
    wanted: (g) => has(g, 'Caught', 'Escaped') && g.joined === 1 && g.taken_over > 0 && g.dropped > 0 && g.freed > 0,
  },
]

for (const { name, plan, wanted } of GAMES) {
  for (let seed = 1n; ; seed++) {
    if (seed > 500n) throw new Error(`no seed gives ${name}`)
    const game = record(seed, plan)
    const seen = replay(game)
    if (!wanted(seen)) continue
    writeFileSync(new URL(`fixtures/${name}.bin.gz`, import.meta.url), gzipSync(game, { level: 9 }))
    console.log(name, `seed ${seed}`, { ...seen, phases: [...seen.phases].sort(), outcomes: [...seen.outcomes].sort() })
    break
  }
}
