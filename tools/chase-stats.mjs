#!/usr/bin/env node
// How a chase goes, in numbers: many rounds of one player who does their best to stay alive, played in this process
// without a server or a clock (Node >= 22.18, no dependencies).
//
//   node tools/chase-stats.mjs [--rounds 300] [--no-struggle] [--press 8] [--server DIR]
//
// The player walks to the breakers and the exit. When the entity has them in sight they run for a place that they reach
// before it does, one with cover first, crouch there and wait until it has gone. Held, they press --press times a second.
// --server is the server/ directory to play: an older one gives the numbers from before a change. It may speak version 2
// of the protocol, in which a grab is the end.
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const args = process.argv.slice(2)
const option = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback)
const ROUNDS = Number(option('rounds', 300))
const PRESS = args.includes('--no-struggle') ? 0 : Number(option('press', 8))
const dir = resolve(option('server', new URL('../server', import.meta.url).pathname))
const load = (name) => import(pathToFileURL(`${dir}/src/${name}.ts`))
const [{ World }, { find_path, path_centre, path_index }, map_, { maze_cells_from }, { breaker_in_reach, round_doors }] =
  await Promise.all(['world', 'path', 'map', 'maze_check', 'round'].map(load))
const { cell_of, circle_blocked, dist, is_cover, line_clear } = map_

const SPRINT = 1, CROUCH = 2, INTERACT = 4, STRUGGLE = 16
const RADIUS = Math.fround(0.3)
const OPEN = { gate: true, exit: true }

function input(seq, view, mz, yaw, buttons) {
  const v = new DataView(new ArrayBuffer(16))
  v.setUint8(0, 2)
  v.setUint32(1, seq, true)
  v.setUint32(5, view, true)
  v.setInt8(10, mz)
  v.setUint16(11, yaw, true)
  v.setUint8(15, buttons)
  return new Uint8Array(v.buffer)
}

/** A lone player in a round about to begin, whichever version the server speaks. */
function start(seed) {
  for (const version of [3, 2]) {
    const w = World.new(BigInt(seed), 0n)
    w.on_open(1)
    w.on_message(1, new Uint8Array([1, version, ...new Uint8Array(version === 3 ? 32 : 16).fill(7), 1, 0x61]), 0n, [])
    if (w.players.length === 0) continue
    w.on_message(1, new Uint8Array([4]), 0n, [])
    while (w.round.phase !== 'Round') w.step([])
    return w
  }
  throw new Error('this server lets nobody in')
}

/** Beside a wall the middle of a cell is too close to it to stand on. */
function clear(m, p) {
  for (const dx of [0, 0.07, -0.07]) {
    for (const dz of [0, 0.07, -0.07]) {
      const q = { x: Math.fround(p.x + dx), z: Math.fround(p.z + dz) }
      if (!circle_blocked(m, q, RADIUS, OPEN)) return q
    }
  }
  return p
}

function play(seed) {
  const w = start(seed)
  const m = w.map
  const covers = []
  for (let r = 0; r < m.h; r++) for (let c = 0; c < m.w; c++) if (is_cover(m, { c, r })) covers.push({ c, r })
  const spots = [...covers, ...m.wander.map((p) => cell_of(m, p))]
  const [me] = w.players
  const got = { chases: 0, chasesLost: 0, charges: 0, chargesLost: 0, grabs: 0, freed: 0, caughtAt: null, escapedAt: null }
  let seq = 0, path = [], wp = 0, goal = null, age = 0, flight = null, still = 0, was = null, charging = false, held = false

  const work = () => {
    if (w.round.exit_open) return path_centre(m, m.exit_cells[1])
    const left = m.breakers.filter((_, i) => !((w.round.thrown >> i) & 1))
    return left.sort((a, b) => dist(a, me.st.pos) - dist(b, me.st.pos))[0]
  }
  /** Somewhere they are before it is: out of its sight and with cover if they are well ahead, else as far as can be. */
  const refuge = () => {
    const doors = round_doors(w.round)
    const mine = maze_cells_from(m, [path_index(m, cell_of(m, me.st.pos))], doors)
    const its = maze_cells_from(m, [path_index(m, cell_of(m, w.ent.pos))], doors)
    let best = null, most = -Infinity
    for (const c of spots) {
      const i = path_index(m, c)
      if (mine[i] < 0 || mine[i] < 4 || mine[i] > 80 || its[i] <= mine[i]) continue
      const at = path_centre(m, c)
      const hidden = !line_clear(m, w.ent.pos, at, doors)
      const lead = its[i] - mine[i]
      // With it at their heels a hiding place is a dead end: then the further the better.
      const value = lead + mine[i] / 2 + (hidden ? 20 : 0) + (hidden && lead > 16 && is_cover(m, c) ? 30 : 0)
      if (value > most) [best, most] = [at, value]
    }
    return best
  }
  const steer = (to, buttons) => {
    const at = me.st.pos
    if (!path.length || ++age >= 15 || goal !== to) {
      goal = to
      age = wp = 0
      find_path(m, at, to, round_doors(w.round), path)
    }
    while (wp < path.length && dist(at, clear(m, path[wp])) < 0.2) wp++
    const next = wp < path.length ? clear(m, path[wp]) : to
    const yaw = Math.round((Math.atan2(next.x - at.x, next.z - at.z) / (2 * Math.PI)) * 65536) & 0xffff
    return input(++seq, w.tick, 127, yaw, buttons)
  }
  const act = () => {
    const e = w.ent
    const at = me.st.pos
    if (me.held) {
      // Presses are spread evenly over the second, each down for one input.
      const beat = (n) => Math.floor((n * PRESS) / 30)
      return input(++seq, w.tick, 0, 0, PRESS && beat(w.tick) !== beat(w.tick - 1) ? STRUGGLE : 0)
    }
    const d = dist(e.pos, at)
    const watched = d <= 20 && !['Dormant', 'Stunned', 'Feeding'].includes(e.state) && line_clear(m, e.pos, at, OPEN)
    if (e.state === 'Stunned' && !flight) flight = refuge()
    if (watched && (e.state === 'Hunt' || d < 10)) {
      if (!flight || w.tick % 15 === 0) flight = refuge() ?? flight
      still = 0
    }
    if (flight) {
      if (dist(at, flight) > 0.4) return steer(flight, SPRINT)
      // Wait for it to go: 3 s without it near, but no longer than 20 s.
      still += 1
      const near = d < 12 && ['Hunt', 'Search'].includes(e.state)
      if (still > 600 || (still > 90 && !near)) flight = null
      return input(++seq, w.tick, 0, 0, CROUCH)
    }
    if (breaker_in_reach(w.round, m, at) !== null) return input(++seq, w.tick, 0, 0, INTERACT)
    return steer(work(), 0)
  }

  while (w.round.phase === 'Round') {
    w.on_message(1, act(), 0n, [])
    w.step([])
    const { state, charge } = w.ent ?? { state: null }
    const grabbed = state === 'Holding' || state === 'Feeding'
    if (state === 'Hunt' && was !== 'Hunt') got.chases++
    if (was === 'Hunt' && state !== 'Hunt' && !grabbed && me.outcome === 'Inside') got.chasesLost++
    const charges = state === 'Hunt' && charge > 0
    if (charges && !charging) got.charges++
    if (!charges && charging && !grabbed && me.outcome === 'Inside') got.chargesLost++
    charging = charges
    if (me.held && !held) got.grabs++
    if (held && !me.held && me.outcome === 'Inside') got.freed++
    held = Boolean(me.held)
    was = state
    if (me.outcome === 'Caught') got.caughtAt = w.round.phase === 'Round' || w.tick < 14500 ? (w.tick - 150) / 30 : null
    if (me.outcome === 'Escaped') got.escapedAt = (w.tick - 150) / 30
  }
  return got
}

const all = Array.from({ length: ROUNDS }, (_, i) => play(i + 1))
const sum = (what) => all.reduce((n, g) => n + g[what], 0)
const share = (a, b) => (b ? `${((100 * a) / b).toFixed(1)} % (${a} of ${b})` : '-')
const caught = all.map((g) => g.caughtAt).filter((t) => t !== null).sort((a, b) => a - b)
const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : NaN).toFixed(1)
console.log(`${ROUNDS} solo rounds, ${PRESS} presses a second, ${dir}`)
console.log(`  chases escaped       ${share(sum('chasesLost'), sum('chases'))}`)
if (sum('charges')) console.log(`  charges escaped      ${share(sum('chargesLost'), sum('charges'))}`)
if (sum('grabs')) console.log(`  struggles won        ${share(sum('freed'), sum('grabs'))}`)
console.log(`  caught by it         ${share(caught.length, ROUNDS)}`)
console.log(`  got out              ${share(all.filter((g) => g.escapedAt !== null).length, ROUNDS)}`)
console.log(`  time to first catch  mean ${mean(caught)} s, median ${caught[Math.floor(caught.length / 2)]?.toFixed(1) ?? '-'} s, earliest ${caught[0]?.toFixed(1) ?? '-'} s`)
