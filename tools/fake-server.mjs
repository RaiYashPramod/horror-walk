// A stand-in for the real server, to work on the client's screens without it. No dependencies.
// Needs Node 23.5 or a later 23.x: it loads the client's TypeScript with `registerHooks` and the experimental
// `stripTypeScriptTypes`, whose transform mode other major versions may lack. Tried on 23.10.
//   node tools/fake-server.mjs [--catch] [--escape] [--after=60] [--round=480] [--port=8787] [--maze=11] [--needed=3]
//                              [--parts=1] [--badmaps=0] [--onlook[=lamp|dark|power|cover]] [--struggle[=mate]]
// --catch / --escape end the round for everyone who joined, `after` seconds in. Without either, nobody is ever caught.
// --onlook[=lamp|dark|power|cover] stages one catch a round to be watched: 3 s after two have joined the round starts, the first
// to join is put next to it, the second up to 8 m off in plain sight, and `after` seconds into the round it takes the
// first. That is under a corridor's working tube, in an unlit corridor, in a breaker room that has its power, or hiding behind
// what hangs on a wall.
// --struggle has it charge at whoever joined first, `after` seconds into the round, and take hold of them: 16 presses in 4 s
// to break free, 26 the second time, and the third is the end. Once free they have it stunned, then out of breath, and
// then it charges again. With =mate it is the bot that is taken, breaks free twice and is caught.
// It starts in the sample maze `maze` and goes on to the next one after every round. `needed` breakers open the exit.
// --parts cuts every map into that many messages, and the first `badmaps` maps sent are corrupt.
// One bot is always there; it only walks about. Not a reference for the rules: shared/protocol.md and server/ are.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'
import { BREAKER_THROWN, CAUGHT, COUNTDOWN as COUNTING, encodeMap, ESCAPED, EXIT_OPEN, HOLD_TICKS, LIGHTS_FAIL, STRUGGLE_PRESSES, STRUGGLE_TICKS, UNITS_PER_M, VERSION } from './lib/proto.mjs'

// The client's own map and movement code, so that its prediction holds here. Node cannot load it as it is: imports
// have no file extension, and some of its syntax needs translating.
registerHooks({
  resolve: (at, ctx, next) => next(/^\.{1,2}\/.*\/?[a-z]+$/i.test(at) && ctx.parentURL?.endsWith('.ts') ? `${at}.ts` : at, ctx),
  load(url, ctx, next) {
    if (!url.endsWith('.ts')) return next(url, ctx)
    const source = stripTypeScriptTypes(readFileSync(fileURLToPath(url), 'utf8'), { mode: 'transform' })
    return { format: 'module', source, shortCircuit: true }
  },
})
const { MallMap } = await import('../client/src/sim/map.ts')
const { moveStep } = await import('../client/src/sim/move.ts')
const { planLights } = await import('../client/src/render/lightPlan.ts')

const args = new Map(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]))
const number = (name, fallback) => Number(args.get(name) ?? fallback)
const AFTER = number('after', 60) * 30
const ROUND = number('round', 480) * 30
const PORT = number('port', 8787)
const NEEDED = number('needed', 3)
const PARTS = number('parts', 1)
let badMaps = number('badmaps', 0)
const FORCED = args.has('catch') ? 'caught' : args.has('escape') ? 'escaped' : null

const SIZES = [9, 11, 13]
let mazeAt = Math.max(SIZES.indexOf(number('maze', 11)), 0)
/** The maze now played in, as its file has it and as the client reads it, and what follows from it. */
let raw, map, patrol
function loadMaze() {
  raw = JSON.parse(readFileSync(new URL(`../shared/map/maze-${SIZES[mazeAt]}.json`, import.meta.url)))
  map = MallMap.parse(raw)
  // Spread over the maze, far enough apart to be a walk.
  patrol = map.lights.filter((_, i) => i % 5 === 3)
}
loadMaze()

const [LOBBY, COUNTDOWN, PLAY, RESULTS] = [0, 1, 2, 3]
const OUTCOME = { lobby: 0, inside: 1, escaped: 2, caught: 3, spectating: 4 }
const BOT_NAME = 'Asha'
const SEED = 312
const started = performance.now()

let tick = 0
let phase = LOBBY
let phaseTicks = 0
let entity = null
let thrown = 0
const exitOpen = () => bitCount(thrown) >= NEEDED
const bitCount = (n) => [0, 1, 2].filter((i) => (n >> i) & 1).length
// `thrown` is cleared by the next lobby, and until then the exit stays open.
const doors = () => ({ gate: phase === PLAY, exit: exitOpen() })
const players = []

// ---- messages

const pos = (v) => Math.round(v * UNITS_PER_M)
function bytes(...parts) {
  const out = []
  for (const [size, v] of parts) for (let i = 0; i < size; i++) out.push((v >> (8 * i)) & 0xff)
  return Buffer.from(out)
}
const u8 = (v) => [1, v]
const u16 = (v) => [2, v]
const u32 = (v) => [4, v]

const event = (...body) => broadcast(bytes(u8(0x83), ...body))
const broadcast = (data) => players.forEach((p) => p.conn?.send(data))
const roster = () => Buffer.concat([bytes(u8(0x84), u8(players.length)), ...players.map((p) => {
  const name = Buffer.from(p.name)
  return Buffer.concat([bytes(u8(p.id), u8(name.length)), name])
})])
const sendMap = (conn) => {
  for (const part of encodeMap(raw, { atLeast: PARTS })) {
    // A run of no cells.
    if (badMaps > 0) part[part.length - 2] = 0
    conn.send(Buffer.from(part))
  }
  badMaps--
}
const welcome = (p) => bytes(u8(0x81), u8(VERSION), u8(p.id), u32(tick), u8(30), u8(15), u8(phase), u32(map.seed), u32(SEED))

function flags(p) {
  const on = [p.outcome === 'inside', p.st.crouched, p.st.sprinting, p.st.flashlight, p.outcome === 'escaped', p.outcome === 'caught', p.bot || p.conn, p.held]
  return on.reduce((bits, set, i) => bits | (set ? 1 << i : 0), 0)
}

function snapshot(to) {
  const left = phase === PLAY ? Math.ceil((ROUND - phaseTicks) / 30) : 0
  const near = entity && (to.outcome !== 'inside' || dist(entity.pos, to.st.pos) <= 25)
  const open = doors()
  return bytes(
    u8(0x82), u32(tick), u8(phase), u16(left), u8(lightStage()), u8(thrown), u8(NEEDED), u8((open.gate ? 1 : 0) | (open.exit ? 2 : 0)), u8(to.hold),
    u32(to.lastSeq), u8(Math.round(to.st.stamina * 255)), u8(players.length),
    ...players.flatMap((p) => [u8(p.id), u8(flags(p)), u8(0), u16(pos(p.st.pos.x)), u16(pos(p.st.pos.z)), u16(p.st.yaw), u16(p.st.pitch),
      u8(p.grabs ?? 0), u8(p.held ? Math.min(Math.floor((255 * p.held.presses) / p.held.need), 255) : 0), u8(p.held?.left ?? 0)]),
    u8((near ? 1 : 0) | (entity?.feeding > 0 ? 2 : 0)),
    ...(near ? [u8(entity.feeding > 0 ? 5 : entity.state ?? (entity.prey ? 3 : 1)), u8(0), u16(pos(entity.pos.x)), u16(pos(entity.pos.z)), u16(entity.yaw)] : []),
  )
}

// ---- world

const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const yawTo = (a, b) => Math.round((Math.atan2(b.x - a.x, b.z - a.z) / (2 * Math.PI)) * 65536) & 0xffff
const lightStage = () => (phase !== PLAY ? 0 : phaseTicks >= ROUND * 0.75 ? 2 : phaseTicks >= ROUND * 0.5 ? 1 : 0)
const spawnState = (id) => ({ pos: map.spawns[id % map.spawns.length], yaw: 16384, pitch: 0, stamina: 1, winded: false, crouched: false, sprinting: false, flashlight: false })
const idle = { seq: 0, viewTick: 0, mx: 0, mz: 0, yaw: 16384, pitch: 0, buttons: 0 }

/** The next cell's centre on a shortest path that keeps clear of walls, or null when there or cut off. */
function toward(from, to) {
  const start = map.cellOf(from)
  const goal = map.cellOf(to)
  const id = (c, r) => r * map.w + c
  const open = (c, r) => !map.circleBlocked({ x: (c + 0.5) * map.cell, z: (r + 0.5) * map.cell }, 0.3, { gate: true, exit: false })
  // Backward from the goal, so that whatever leads to the start is the next step.
  const seen = new Set([id(goal.c, goal.r)])
  let ring = [goal]
  while (ring.length) {
    const next = []
    for (const at of ring) {
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const [c, r] = [at.c + dc, at.r + dr]
        if (c === start.c && r === start.r) return { x: (at.c + 0.5) * map.cell, z: (at.r + 0.5) * map.cell }
        if (seen.has(id(c, r)) || !open(c, r)) continue
        seen.add(id(c, r))
        next.push({ c, r })
      }
    }
    ring = next
  }
  return null
}

/** Walks its owner around `route`; the path is only looked up now and then. */
function follow(owner, route) {
  owner.leg ??= 0
  if (dist(owner.pos ?? owner.st.pos, route[owner.leg % route.length]) < 1) owner.leg++
  return route[owner.leg % route.length]
}
function step(owner, pos, goal) {
  if (!owner.next || dist(pos, owner.next) < 0.15 || tick % 15 === 0) owner.next = toward(pos, goal)
  return owner.next
}

function put(p, outcome) {
  p.outcome = outcome
  p.outTick = tick
  p.hold = 0
  if (outcome === 'escaped') {
    p.secondsLeft = Math.floor((ROUND - phaseTicks) / 30)
    event(u8(ESCAPED), u8(p.id), u16(p.secondsLeft))
  } else event(u8(CAUGHT), u8(p.id))
}

function movePlayer(p) {
  if (p.outcome !== 'lobby' && p.outcome !== 'inside') return
  let newest = null
  for (let n = p.queue.length > 4 ? 2 : 1; n > 0; n--) {
    const inp = p.bot ? botInput(p) : p.queue.shift()
    if (!inp) break
    press(p, (inp.buttons & 16) !== 0)
    p.st = moveStep(p.st, p.held ? { ...inp, mx: 0, mz: 0, buttons: inp.buttons & 8 } : inp, map, doors())
    p.lastSeq = inp.seq
    newest = inp
  }
  // Late inputs pause a hold, for six ticks.
  p.silent = newest ? 0 : (p.silent ?? 0) + 1
  if (newest) hold(p, !p.held && (newest.buttons & 4) !== 0)
  else if (p.silent > 6) p.hold = 0
  if (!newest) return
  const { c, r } = map.cellOf(p.st.pos)
  if (phase === PLAY && map.isExit(c, r)) put(p, 'escaped')
}

/** Counts the button going down, twelve times a second at most. */
function press(p, down) {
  const { held } = p
  if (held && down && !p.down) {
    held.recent = held.recent.filter((t) => tick - t < 30)
    if (held.recent.length < 12) held.recent.push(tick), held.presses++
  }
  p.down = down
}

/** Counts the ticks that `p` has held on to a breaker in reach, and throws it at the 60th. */
function hold(p, pressed) {
  const at = p.st.pos
  const id = phase === PLAY && p.outcome === 'inside' && pressed
    ? map.breakers.findIndex((b, i) => !((thrown >> i) & 1) && dist(b, at) <= 1.5 && map.lineClear(at, b, doors()))
    : -1
  p.hold = id < 0 ? 0 : p.hold + 1
  if (p.hold < HOLD_TICKS) return
  p.hold = 0
  const was = exitOpen()
  thrown |= 1 << id
  event(u8(BREAKER_THROWN), u8(id), u8(p.id))
  console.log(`breaker ${id} by ${p.name}`)
  if (!was && exitOpen()) event(u8(EXIT_OPEN))
}

function botInput(p) {
  if (p.held) return { ...idle, yaw: yawTo(p.st.pos, entity.pos), buttons: tick % 4 === 0 ? 16 : 0 }
  if (phase !== PLAY) return { ...idle, yaw: (16384 + Math.round(9000 * Math.sin(tick / 60))) & 0xffff, buttons: tick % 300 < 60 ? 2 : 8 }
  const goal = step(p, p.st.pos, follow(p, patrol))
  const rest = tick % 450 < 90
  return {
    ...idle, yaw: goal ? yawTo(p.st.pos, goal) : p.st.yaw, pitch: Math.round(1500 * Math.sin(tick / 40)) - 1500, mz: rest || !goal ? 0 : 127,
    // Torch on, crouched when it stops.
    buttons: 8 | (rest ? 2 : 0),
  }
}

/** Patrols; every 30 s it comes for the nearest person, stops short, stares, and leaves. */
function moveEntity() {
  const e = entity
  if (e.feeding > 0) return void e.feeding--
  if (args.has('onlook')) return stageOnlook(e)
  if (args.has('struggle')) return stageStruggle(e)
  const people = players.filter((p) => !p.bot && p.outcome === 'inside').sort((a, b) => dist(a.st.pos, e.pos) - dist(b.st.pos, e.pos))
  const forced = FORCED === 'caught' && phaseTicks >= AFTER
  e.prey = forced || phaseTicks % 900 > 450 ? people[0] : undefined
  if (e.prey && forced) {
    if (!e.closing) {
      // Close enough that the catch follows within seconds.
      e.closing = tick
      const at = map.lights.filter((s) => dist(s, e.prey.st.pos) > 7 && toward(s, e.prey.st.pos))
        .sort((a, b) => dist(a, e.prey.st.pos) - dist(b, e.prey.st.pos))[0]
      if (at && dist(e.pos, e.prey.st.pos) > 12) e.pos = { ...at }
    }
    if (dist(e.pos, e.prey.st.pos) < 1 || tick - e.closing > 300) {
      put(e.prey, 'caught')
      e.feeding = 120
      e.closing = 0
      return
    }
  }
  const goal = e.prey ? e.prey.st.pos : follow(e, patrol)
  if (e.prey && !forced && dist(goal, e.pos) < 2.5) return void (e.yaw = yawTo(e.pos, goal))
  const next = dist(e.pos, goal) < 1.2 ? goal : step(e, e.pos, goal)
  if (!next) return
  const d = dist(e.pos, next)
  const go = Math.min((e.prey ? 4 : 1.6) / 30 / Math.max(d, 0.001), 1)
  e.yaw = yawTo(e.pos, next)
  e.pos = { x: e.pos.x + (next.x - e.pos.x) * go, z: e.pos.z + (next.z - e.pos.z) * go }
}

/** Charges, takes hold, lets go, stands stunned, comes after them out of breath, and charges again. */
function stageStruggle(e) {
  const p = players.find((q) => (args.get('struggle') === 'mate') === Boolean(q.bot))
  if (phaseTicks < AFTER || p?.outcome !== 'inside') return void (e.state = 1)
  e.since ??= phaseTicks
  const go = (state) => Object.assign(e, { state, since: phaseTicks })
  const { held } = p
  if (e.state === 7) {
    held.left--
    if (held.presses >= held.need) {
      p.held = null
      p.st = { ...p.st, stamina: Math.max(p.st.stamina, 0.5), winded: false }
      console.log(`${p.name} broke free`)
      return void go(8)
    }
    if (held.left > 0) return
    p.held = null
    put(p, 'caught')
    e.state = undefined
    e.feeding = 120
    return
  }
  const age = phaseTicks - e.since
  if (e.state === 8) return void (age >= 120 && go(6))
  if (e.state === 6 ? age >= 150 : e.state !== 3) {
    // The first time it comes from some way off, in sight if there is such a place.
    if (e.state !== 6) {
      const near = map.lights.filter((s) => dist(s, p.st.pos) > 6 && dist(s, p.st.pos) < 14 && toward(s, p.st.pos))
      const from = near.find((s) => map.lineClear(s, p.st.pos, doors())) ?? near[0]
      if (from) e.pos = { ...from }
    }
    go(3)
  }
  if (dist(e.pos, p.st.pos) < 0.95) {
    e.yaw = yawTo(e.pos, p.st.pos)
    p.grabs = (p.grabs ?? 0) + 1
    const need = STRUGGLE_PRESSES[p.grabs - 1]
    console.log(`${p.name} is held, grab ${p.grabs}`)
    if (!need) {
      put(p, 'caught')
      e.state = undefined
      e.feeding = 120
      return
    }
    p.held = { presses: 0, need, left: STRUGGLE_TICKS, recent: [] }
    p.hold = 0
    return void go(7)
  }
  const next = dist(e.pos, p.st.pos) < 1.2 ? p.st.pos : step(e, e.pos, p.st.pos)
  if (!next) return
  const d = dist(e.pos, next)
  const way = Math.min((e.state === 3 ? 4.6 : 2) / 30 / Math.max(d, 0.001), 1)
  e.yaw = yawTo(e.pos, next)
  e.pos = { x: e.pos.x + (next.x - e.pos.x) * way, z: e.pos.z + (next.z - e.pos.z) * way }
}

/** Someone to be taken, what takes them, and someone to see it with nothing in between, all standing free. */
function stage() {
  const where = ['dark', 'power', 'cover'].includes(args.get('onlook')) ? args.get('onlook') : 'lamp'
  const free = (p) => !map.circleBlocked(p, 0.35, { gate: true, exit: false })
  const tubes = planLights(map, SEED)
  const lit = (f) => f.breaker < 0 && f.until > 0
  // Whoever watches does not look through a curtain.
  const clear = (p) => free(p) && ![-0.7, -0.35, 0, 0.35, 0.7].some((x) => [-0.7, -0.35, 0, 0.35, 0.7].some((z) => {
    const { c, r } = map.cellOf({ x: p.x + x, z: p.z + z })
    return map.isCover(c, r)
  }))
  const wanted = {
    lamp: (f) => !f.room && lit(f) && !f.faulty,
    dark: (f) => !f.room && tubes.every((g) => !lit(g) || dist(f.at, g.at) > 7),
    power: (f) => f.breaker >= 0,
  }[where]
  // As near to the middle of such a cell as the wall behind lets one stand.
  const hidden = () => Array.from({ length: map.w * map.h }, (_, i) => [i % map.w, Math.floor(i / map.w)])
    .filter(([c, r]) => map.isCover(c, r))
    .flatMap(([c, r]) => [[0, 0.06], [0, -0.06], [0.06, 0], [-0.06, 0]].map(([x, z]) => ({ at: { x: (c + 0.5) * map.cell + x, z: (r + 0.5) * map.cell + z }, breaker: -1 })))
    .filter(({ at }) => !map.circleBlocked(at, 0.3, { gate: true, exit: false }))
  let best = null
  for (const { at, breaker } of wanted ? tubes.filter(wanted) : hidden()) {
    for (let way = 0; way < 2 * Math.PI; way += Math.PI / 8) {
      const from = (p, d, a = way) => ({ x: p.x + d * Math.sin(a), z: p.z + d * Math.cos(a) })
      for (let d = 8; d > (best?.d ?? 2.5); d -= 0.5) {
        const watcher = from(at, d)
        // It stands beyond them, so that the watcher sees both; with a wall behind them, beside them.
        const ghost = [8, 5, 11, 4, 12].map((n) => from(at, 1, way + (n * Math.PI) / 8)).find((p, i) => (!wanted || !i) && free(p))
        if (ghost && (!wanted || free(at)) && clear(watcher) && map.lineClear(watcher, ghost, { gate: true, exit: false })) best = { d, victim: { ...at }, watcher, ghost, breaker }
      }
    }
  }
  return best
}

/** `after` seconds into the round it takes whoever joined first, before the eyes of the second. */
function stageOnlook(e) {
  const [victim, watcher] = players.filter((p) => !p.bot)
  if (!watcher || victim.outcome !== 'inside') return
  if (phaseTicks === 1) {
    const set = stage()
    if (!set) throw new Error(`no place for --onlook=${args.get('onlook')} in this maze`)
    console.log('staged', JSON.stringify(set))
    victim.st = { ...victim.st, pos: set.victim }
    watcher.st = { ...watcher.st, pos: set.watcher }
    e.pos = set.ghost
    e.yaw = yawTo(e.pos, watcher.st.pos)
    if (set.breaker >= 0) thrown |= 1 << set.breaker
  }
  if (phaseTicks < AFTER) return
  put(victim, 'caught')
  e.feeding = 1e9
}

function enter(next) {
  phase = next
  phaseTicks = 0
  entity = null
  if (next === LOBBY) {
    mazeAt = (mazeAt + 1) % SIZES.length
    loadMaze()
    thrown = 0
    for (const p of players) {
      Object.assign(p, { outcome: 'lobby', secondsLeft: 0, hold: 0, queue: [], leg: 0, next: null, st: { ...p.st, pos: map.spawns[p.id] } })
      if (p.conn) sendMap(p.conn)
    }
  } else if (next === COUNTDOWN) {
    for (const p of players) p.st = { ...p.st, pos: map.spawns[p.id] }
    event(u8(COUNTING), u8(5))
  } else if (next === PLAY) {
    for (const p of players) Object.assign(p, { outcome: 'inside', grabs: 0, held: null })
    entity = { pos: { ...map.entitySpawns[0] }, yaw: 0, feeding: 0 }
  } else {
    for (const p of players) if (p.outcome === 'inside') put(p, 'caught')
    const out = players.filter((p) => p.outcome === 'escaped')
    const total = 100 * out.length + Math.min(...out.map((p) => p.secondsLeft), ROUND) * (out.length ? 1 : 0)
    broadcast(bytes(u8(0x86), u8(players.length), ...players.flatMap((p) => [u8(p.id), u8(OUTCOME[p.outcome]), u16(p.secondsLeft)]), u16(total)))
  }
  console.log(['lobby', 'countdown', 'round', 'results'][next])
}

function advance() {
  tick++
  phaseTicks++
  players.forEach(movePlayer)
  if (phase === LOBBY) {
    if (args.has('onlook') && phaseTicks >= 90 && players.filter((p) => !p.bot && p.conn).length === 2) enter(COUNTDOWN)
  } else if (phase === COUNTDOWN) {
    if (phaseTicks >= 150) enter(PLAY)
    else if (phaseTicks % 30 === 0) event(u8(COUNTING), u8((150 - phaseTicks) / 30))
  } else if (phase === PLAY) {
    moveEntity()
    if (phaseTicks === ROUND * 0.5) event(u8(LIGHTS_FAIL), u8(1))
    if (phaseTicks === ROUND * 0.75) event(u8(LIGHTS_FAIL), u8(2))
    if (FORCED === 'escaped' && phaseTicks === AFTER) for (const p of players) if (!p.bot && p.outcome === 'inside') put(p, 'escaped')
    // The bot gives the spectators something to watch, then leaves too.
    const people = players.filter((p) => !p.bot)
    const bot = players.find((p) => p.bot)
    if (bot.outcome === 'inside' && people.length && people.every((p) => p.outcome !== 'inside' && tick - (p.outTick ?? 0) > 600)) put(bot, 'escaped')
    if (phaseTicks >= ROUND || players.every((p) => p.outcome !== 'inside')) enter(RESULTS)
  } else if (phase === RESULTS && phaseTicks >= 450) enter(LOBBY)

  const gone = players.filter((p) => !p.bot && !p.conn && tick - p.lostTick > 300)
  for (const p of gone) {
    if (p.outcome === 'inside') put(p, 'caught')
    players.splice(players.indexOf(p), 1)
  }
  if (gone.length) broadcast(roster())
  if (tick % 2 === 0) for (const p of players) p.conn?.send(snapshot(p))
}

function addPlayer(id, name, rest) {
  const p = {
    id, name, conn: null, st: spawnState(id), outcome: phase === PLAY || phase === RESULTS ? 'spectating' : 'lobby',
    secondsLeft: 0, hold: 0, queue: [], lastSeq: 0, ...rest,
  }
  players.push(p)
  return p
}

// ---- connections

function receive(conn, m) {
  const p = players.find((q) => q.conn === conn)
  switch (m[0]) {
    case 0x01: {
      if (m[1] !== VERSION) return conn.send(bytes(u8(0x87), u8(2)))
      const token = m.subarray(2, 18).toString('hex')
      const name = m.subarray(35, 35 + m[34]).toString()
      let me = players.find((q) => q.token === token)
      if (!me) {
        const id = [0, 1, 2, 3].find((i) => !players.some((q) => q.id === i))
        if (id === undefined) return conn.send(bytes(u8(0x87), u8(1)))
        me = addPlayer(id, name, { token })
      }
      me.conn?.close(4001)
      Object.assign(me, { conn, name, queue: [], lastSeq: 0 })
      conn.send(welcome(me))
      broadcast(roster())
      sendMap(conn)
      console.log(`${name} joined as ${me.id}`)
      return
    }
    case 0x02: {
      if (!p) return
      const inp = {
        seq: m.readUInt32LE(1), viewTick: m.readUInt32LE(5), mx: m.readInt8(9), mz: m.readInt8(10),
        yaw: m.readUInt16LE(11), pitch: m.readInt16LE(13), buttons: m[15],
      }
      if (inp.seq <= (p.queue.at(-1)?.seq ?? p.lastSeq)) return
      if (p.queue.length === 8) p.queue.shift()
      p.queue.push(inp)
      return
    }
    case 0x03:
      return conn.send(Buffer.concat([bytes(u8(0x85)), m.subarray(1, 9), bytes(u32(Math.trunc(performance.now() - started)), u32(tick))]))
    case 0x04:
      if (p && phase === LOBBY) enter(COUNTDOWN)
  }
}

/** The server half of RFC 6455, for small unfragmented binary messages. */
function accept(socket, key) {
  socket.setNoDelay(true)
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
      `${createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`,
  )
  const write = (opcode, data) => {
    if (!socket.writable) return
    const long = data.length > 125
    const head = Buffer.from([0x80 | opcode, long ? 126 : data.length, ...(long ? [data.length >> 8, data.length & 0xff] : [])])
    socket.write(Buffer.concat([head, data]))
  }
  const conn = {
    send: (data) => write(2, data),
    close(code) {
      write(8, Buffer.from([code >> 8, code & 0xff]))
      socket.end()
    },
  }
  let pending = Buffer.alloc(0)
  socket.on('data', (chunk) => {
    pending = Buffer.concat([pending, chunk])
    while (pending.length >= 2) {
      const opcode = pending[0] & 15
      let size = pending[1] & 127
      let at = 2
      // Nothing a client sends is anywhere near this long.
      if (size === 127 || !(pending[1] & 128)) return conn.close(1002)
      if (size === 126) {
        if (pending.length < 4) return
        size = pending.readUInt16BE(2)
        at = 4
      }
      if (pending.length < at + 4 + size) return
      const mask = pending.subarray(at, at + 4)
      const data = Buffer.from(pending.subarray(at + 4, at + 4 + size)).map((b, i) => b ^ mask[i & 3])
      pending = pending.subarray(at + 4 + size)
      if (opcode === 8) return conn.close(1000)
      if (opcode === 9) write(10, data)
      if (opcode === 2 && data.length) receive(conn, data)
    }
  })
  socket.on('error', () => socket.destroy())
  socket.on('close', () => {
    const p = players.find((q) => q.conn === conn)
    if (p) Object.assign(p, { conn: null, lostTick: tick, queue: [] })
  })
}

addPlayer(3, BOT_NAME, { bot: true })
createServer((_, res) => res.writeHead(426).end('WebSocket only: /ws\n'))
  .on('upgrade', (req, socket) => (req.url.startsWith('/ws') ? accept(socket, req.headers['sec-websocket-key']) : socket.destroy()))
  .listen(PORT, '127.0.0.1', () => console.log(`fake server on ws://127.0.0.1:${PORT}/ws`))

// Catches up after a late timer, so that ticks keep to the clock that pongs report.
setInterval(() => {
  while ((tick + 1) * (1000 / 30) <= performance.now() - started) advance()
}, 5)
