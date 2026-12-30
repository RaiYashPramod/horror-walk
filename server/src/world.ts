// The game: who is playing, the 30 Hz step that runs everything in order, and what each player is sent about it. Pure
// state with no sockets and no clock: `main` feeds it events and sends what it queues. How connections become players is
// in `session.ts`. Player ids and everything else a client says are only ever compared, never used as indices.
import { Bytes } from './bytes.ts'
import {
  BTN_FLASH, BTN_INTERACT, BTN_STRUGGLE, ENT_FEEDING, codec_doors, encode_event, encode_map_data, encode_results, encode_roster, encode_snapshot,
  stamina_to_u8, to_units, type EntitySnap, type GameEvent, type Input, type ResultRow, type Snapshot,
} from './codec.ts'
import {
  entity_confirm_grab, entity_hold, entity_rand, entity_reject_grab, entity_spawn, entity_step, entity_stun, entity_wire,
  type Entity, type Seen,
} from './entity.ts'
import {
  history_clamp_view, history_entity_at, history_new, history_record, type History,
} from './history.ts'
import { cell_of, dist, is_exit, type MallMap, type Vec2 } from './map.ts'
import { generate_maze } from './maze.ts'
import { move_step, type PlayerState } from './move.ts'
import { at, f } from './num.ts'
import { nearest_open, path_centre } from './path.ts'
import {
  BREAKER_HOLD, BREAKER_NOISE, BREAKER_PAUSE, EXIT_NOISE, breaker_in_reach, gate_opens_this_tick, outcome_wire,
  phase_wire, round_doors, round_new, round_score, seconds_left, speed_stage, throw_breaker, tick_round, time_left_s,
  type Outcome, type Round,
} from './round.ts'
import { noise_of, type Noise } from './senses.ts'
import {
  SESSION_MAX_PLAYERS, session_is_joined, session_on_close, session_on_message, session_on_open,
} from './session.ts'
import { world_status, type GameStatus } from './status.ts'
import {
  STRUGGLE_IMMUNE_TICKS, STRUGGLE_STAMINA, struggle_new, struggle_press, struggle_progress, struggle_step, type Struggle,
} from './struggle.ts'

/**
 * Inputs that may stay waiting from tick to tick. With more, a tick applies two instead of one to catch up, and once the
 * allowance for that is spent the oldest are discarded: a client sends one a tick, so what is not caught up on would
 * delay all its later inputs.
 */
const WORLD_BACKLOG = 1
/**
 * A player gains one input's worth of movement a tick and can save up this many, so catching up is paid for by ticks
 * that went without and sending faster than the tick rate gains nothing.
 */
export const WORLD_ALLOWANCE = 4
/** The furthest back, in ticks, that a client's view counts when judging a grab: a client chooses what it says it saw. */
const WORLD_REWIND = 9
/** After this many refusals in a row, a grab of someone within reach right now stands. */
const WORLD_DOUBTS = 2
/** A grab counts only if the prey, on their own screen, had the entity this close (metres). */
const WORLD_GRAB_SLACK = 1.5
/** Metres within which a player still in the maze is told where the entity is. */
const WORLD_ENTITY_VIEW = 25
/** Ticks a disconnected player is kept: 10 s. */
const WORLD_GONE_TICKS = 300
/** The maze made as the server starts, before anyone is there to size it for. */
const WORLD_FIRST_BLOCKS = 11
/**
 * Purposes for `world_derive`: the flickering of the lights, each round's entity (this plus the round's number, which
 * stays below the next) and each maze (this plus the maze's number).
 */
export const WORLD_FLICKER = 0n
const WORLD_ENTITIES = 0n
const WORLD_MAZES = 0x1_0000_0000n

export const WORLD_ALIVE = 1
export const WORLD_CROUCHED = 2
export const WORLD_SPRINTING = 4
export const WORLD_FLASH = 8
export const WORLD_ESCAPED = 16
export const WORLD_CAUGHT = 32
export const WORLD_CONNECTED = 64
export const WORLD_HELD = 128

/**
 * Whoever has not done anything yet since they joined may still be loading the page or reading its warning: nothing takes
 * hold of them until they do, for this many ticks of the round at most, nor for so many after they have.
 */
export const WORLD_ARRIVING_TICKS = 600
export const WORLD_ARRIVED_IMMUNE = 90

const U8_MAX = 0xff
const U32_MAX = 0xffffffff

export interface Player {
  /** 0..3. */
  id: number
  /** Null while disconnected. */
  conn: number | null
  /** 16 bytes. */
  token: Uint8Array
  /** 16 bytes, the same for all tabs of one browser. */
  browser: Uint8Array
  name: string
  st: PlayerState
  outcome: Outcome
  /** Whole seconds of the round that were left when they escaped; 0 if they have not. */
  seconds_left: number
  /** Ticks with an input that they have been at a breaker holding interact, up to now. */
  hold: number
  /** Ticks in a row, up to now, in which no input of theirs was applied. */
  silent: number
  /** Accepted inputs that no tick has applied yet, oldest first. */
  queue: Input[]
  /** Of the newest input accepted into `queue`; only later ones are. */
  accepted_seq: number
  /** Of the newest input applied or discarded: the snapshot's `ack_seq`. */
  last_seq: number
  /** Clamped view tick of the newest input applied. */
  last_view: number
  /** Ticks since the connection was lost. */
  gone_ticks: number
  /** The interact button in the newest input applied or discarded. */
  interact_held: boolean
  /** Interact was pressed in a discarded input; the next tick that applies one counts it as held. */
  press_owed: boolean
  /** The struggle button in the newest input applied or discarded: only its going down is a press. */
  struggle_down: boolean
  /** Times the entity has had hold of them this round. */
  grabs: number
  /** Present exactly while it has. */
  held: Struggle | null
  /** Ticks for which they cannot be grabbed, having just torn loose or begun to play. */
  immune: number
  /** An input of theirs has moved them or pressed a button since they joined. Until then nobody may be there to play. */
  arrived: boolean
  /** Ticks for which that keeps them from being grabbed. */
  arriving: number
  /** Inputs this player may still have applied; see `WORLD_ALLOWANCE`. */
  allowance: number
  /** Messages and bytes they may still have passed on, as of `signal_tick`. A new connection does not refill them. */
  signal_messages: number
  signal_bytes: number
  signal_tick: number
}

/** Send `bytes` to `conn`, unless empty, then close it if there is a code. */
export interface Outbound {
  conn: number
  /** One buffer may be in several of these, so nothing may push to it any more. */
  bytes: Bytes
  close: number | null
}

export class World {
  tick = 0
  /** Nanosecond clocks are u64 and so bigints, as `process.hrtime.bigint()` gives them. */
  start_ns: bigint
  map: MallMap
  round: Round = round_new()
  /** Present exactly while the phase is Round. */
  ent: Entity | null = null
  players: Player[] = []
  /**
   * The rows of those who escaped or were caught this round and whose place has been given up since. Their ids may be
   * other players' by now. There may be more than there are places: who comes after them can be caught as well.
   */
  done: ResultRow[] = []
  /** Those who were in this round and whose place has been given up since: they do not get another life in it. */
  spent: Pick<Player, 'token' | 'browser'>[] = []
  hist: History = history_new()
  /** A u64. */
  seed: bigint
  /** Rounds opened so far. */
  rounds = 0
  /** Mazes made so far, so that each has a seed of its own. */
  mazes = 0
  /** Connections that are open and that nothing has asked to close. */
  conns: number[] = []
  /** Whose grab was last refused, and how many times running. */
  doubted: number | null = null
  doubts = 0

  /** A lobby on `map`, which must have at least one player spawn. No maze has been made yet. */
  constructor(map: MallMap, seed: bigint, now_ns: bigint) {
    this.map = map
    this.seed = seed
    this.start_ns = now_ns
  }

  /** A lobby in a maze of its own. */
  static new(seed: bigint, now_ns: bigint): World {
    const w = new World(generate_maze(world_derive(seed, WORLD_MAZES), WORLD_FIRST_BLOCKS), seed, now_ns)
    w.mazes = 1
    return w
  }

  on_open(conn: number): void {
    session_on_open(this, conn)
  }

  is_joined(conn: number): boolean {
    return session_is_joined(this, conn)
  }

  on_close(conn: number): void {
    session_on_close(this, conn)
  }

  on_message(conn: number, payload: Uint8Array, now_ns: bigint, out: Outbound[]): void {
    session_on_message(this, conn, payload, now_ns, out)
  }

  status(): GameStatus {
    return world_status(this)
  }

  /** One 30 Hz tick. The order matters: a player who reaches the exit is out before the entity acts. */
  step(out: Outbound[]): void {
    this.tick = (this.tick + 1) >>> 0
    const ev: GameEvent[] = []
    const noises: Noise[] = []
    const holding = world_move_players(this, noises)
    if (this.round.phase === 'Round') {
      world_hold_breakers(this, holding, noises, ev)
      world_let_out(this, ev)
      world_step_entity(this, noises, ev)
    }
    const before = this.round.phase
    world_advance_round(this, ev)
    world_send_events(this, ev, out)
    const after = this.round.phase
    if (after !== before && after === 'Results') world_send_results(this, out)
    world_remove_gone(this, out)
    if (after !== before && after === 'Lobby') world_change_maze(this, world_blocks_for(world_lobby_count(this)), out)
    world_record(this)
    if (this.tick % 2 === 0) world_send_snapshots(this, out)
  }
}

/** A seed for purpose `n`, so that no two purposes share one. */
export function world_derive(seed: bigint, n: bigint): bigint {
  return entity_rand({ v: seed ^ n })
}

export function world_index(w: World, id: number): number | null {
  for (let i = 0; i < w.players.length; i++) {
    if (at(w.players, i).id === id) return i
  }
  return null
}

/** `view` limited to what a grab may be judged against. */
function world_recent_view(view: number, now: number): number {
  return Math.max(view, now - WORLD_REWIND, 0)
}

/** Takes note of the struggle button in an input, whatever becomes of the rest of it. */
function world_note_press(p: Player, inp: Input, now: number): void {
  const down = (inp.buttons & BTN_STRUGGLE) !== 0
  if (down && !p.struggle_down && p.held !== null) struggle_press(p.held, now)
  p.struggle_down = down
}

/**
 * Drops the oldest waiting input unapplied, all but its presses of interact and struggle. The next one applied
 * acknowledges it.
 */
export function world_discard_oldest(p: Player, now: number): void {
  const inp = p.queue.shift()
  if (inp === undefined) return
  world_note_press(p, inp, now)
  const held = (inp.buttons & BTN_INTERACT) !== 0
  if (held && !p.interact_held) p.press_owed = true
  p.interact_held = held
}

/** Forgets the inputs waiting, which are acknowledged like any discarded ones, and what those left to do. */
export function world_clear_inputs(p: Player): void {
  p.queue.length = 0
  p.last_seq = p.accepted_seq
  p.interact_held = false
  p.press_owed = false
  p.struggle_down = false
  p.hold = 0
}

/**
 * Applies each player's queued inputs, as far as their allowance goes, and discards a backlog it does not cover. Without
 * an input a player stands still. Returns the ids of those holding interact: they had an input applied, and either the
 * newest one has the button down or a discarded one before it pressed it.
 */
export function world_move_players(w: World, noises: Noise[]): number[] {
  const holding: number[] = []
  const doors = round_doors(w.round)
  for (const p of w.players) {
    p.allowance = Math.min(p.allowance + 1, WORLD_ALLOWANCE)
    if (p.outcome !== 'InLobby' && p.outcome !== 'Inside') {
      p.st.sprinting = false
      continue
    }
    const want = p.queue.length > WORLD_BACKLOG ? 2 : 1
    const take = Math.min(want, p.allowance)
    if (take === p.allowance) {
      // The last of the allowance: it goes on the newest inputs.
      while (p.queue.length > take + WORLD_BACKLOG) world_discard_oldest(p, w.tick)
    }
    let applied = false
    for (let k = 0; k < take; k++) {
      const inp = p.queue.shift()
      if (inp === undefined) break
      p.allowance -= 1
      applied = true
      world_note_press(p, inp, w.tick)
      if (!p.arrived && (inp.mx !== 0 || inp.mz !== 0 || inp.buttons !== 0)) world_arrive(p)
      const from = p.st.pos
      p.st = move_step(p.st, p.held === null ? inp : world_pinned(inp), w.map, doors)
      p.last_seq = inp.seq
      p.last_view = history_clamp_view(inp.view_tick, w.tick)
      const moved = p.st.pos.x !== from.x || p.st.pos.z !== from.z
      const noise = noise_of(p.st, moved)
      if (noise !== null) noises.push(noise)
      p.interact_held = (inp.buttons & BTN_INTERACT) !== 0
      if (!p.interact_held) p.hold = 0
    }
    if (!applied) {
      p.silent = Math.min(p.silent + 1, U8_MAX)
      // Nothing moved them, so they are not running.
      p.st.sprinting = false
      continue
    }
    p.silent = 0
    if (p.held === null && (p.interact_held || p.press_owed)) holding.push(p.id)
    p.press_owed = false
  }
  return holding
}

/** They have begun to play. */
function world_arrive(p: Player): void {
  p.arrived = true
  if (p.arriving > 0) p.immune = Math.max(p.immune, WORLD_ARRIVED_IMMUNE)
  p.arriving = 0
}

const world_immune = (p: Player): boolean => p.immune > 0 || p.arriving > 0

/** All that somebody held can still do is look about and use the torch. */
function world_pinned(inp: Input): Input {
  return { ...inp, mx: 0, mz: 0, buttons: inp.buttons & BTN_FLASH }
}

/**
 * Counts the tick for each of the `holding` players who is at a breaker. A hold that is only short of an input stays as
 * it is for `BREAKER_PAUSE` ticks; everyone else starts again from nothing. Of several at one breaker only the lowest id
 * counts, or keeps a hold that is paused.
 */
export function world_hold_breakers(w: World, holding: readonly number[], noises: Noise[], ev: GameEvent[]): void {
  const taken: number[] = []
  // Players are not kept in the order of their ids.
  for (let id = 0; id < SESSION_MAX_PLAYERS; id++) {
    const i = world_index(w, id)
    if (i === null) continue
    const p = at(w.players, i)
    const paused = p.hold > 0 && p.silent > 0 && p.silent <= BREAKER_PAUSE
    const breaker = p.outcome === 'Inside' && (paused || holding.includes(id))
      ? breaker_in_reach(w.round, w.map, p.st.pos)
      : null
    if (breaker === null || taken.includes(breaker)) {
      p.hold = 0
      continue
    }
    taken.push(breaker)
    if (paused) continue
    p.hold = Math.min(p.hold + 1, U8_MAX)
    if (p.hold < BREAKER_HOLD) continue
    p.hold = 0
    const opened = throw_breaker(w.round, breaker, id, ev)
    noises.push({ pos: at(w.map.breakers, breaker), radius: BREAKER_NOISE })
    const pos = opened ? world_exit_centre(w.map) : null
    if (pos !== null) noises.push({ pos, radius: EXIT_NOISE })
  }
}

function world_exit_centre(m: MallMap): Vec2 | null {
  if (m.exit_cells.length === 0) return null
  let sum: Vec2 = { x: 0, z: 0 }
  for (const c of m.exit_cells) {
    const p = path_centre(m, c)
    sum = { x: f(sum.x + p.x), z: f(sum.z + p.z) }
  }
  const n = f(m.exit_cells.length)
  return { x: f(sum.x / n), z: f(sum.z / n) }
}

/** Players in an exit cell are out. */
function world_let_out(w: World, ev: GameEvent[]): void {
  const left = seconds_left(w.round)
  for (const p of w.players) {
    if (p.outcome !== 'Inside' || !is_exit(w.map, cell_of(w.map, p.st.pos))) continue
    p.outcome = 'Escaped'
    p.seconds_left = left
    ev.push({ kind: 'Escaped', player: p.id, seconds_left: left })
  }
}

/** The players in the maze, for the entity to perceive. */
export function world_seen(w: World): Seen[] {
  const seen: Seen[] = []
  for (const p of w.players) {
    if (p.outcome === 'Inside') seen.push({ id: p.id, st: { ...p.st }, immune: world_immune(p) })
  }
  return seen
}

function world_step_entity(w: World, noises: readonly Noise[], ev: GameEvent[]): void {
  const e = w.ent
  if (e === null) return
  if (e.state === 'Holding') world_struggle(w, e, ev)
  const seen = world_seen(w)
  const act = entity_step(e, w.map, seen, noises, w.round.phase_ticks, speed_stage(w.round), round_doors(w.round))
  world_answer_grab(w, e, act.grabbed, ev)
  for (const p of w.players) {
    p.immune = Math.max(p.immune - 1, 0)
    p.arriving = Math.max(p.arriving - 1, 0)
  }
}

function world_answer_grab(w: World, e: Entity, grabbed: number | null, ev: GameEvent[]): void {
  // Refusals count against one prey in one hunt, whether or not a later one is ever reported.
  if (e.prey !== w.doubted) {
    w.doubted = null
    w.doubts = 0
  }
  if (grabbed === null) return
  const i = world_index(w, grabbed)
  if (i !== null && !world_immune(at(w.players, i)) && world_judge_grab(w, i, e.pos)) {
    world_seize(w, i, e, ev)
  } else {
    entity_reject_grab(e)
  }
}

/**
 * Rules on a reported grab of player `i` by the entity at `entity`. It stands if the entity was also in reach on the
 * prey's own screen; if not the player is favoured, but not for ever: after `WORLD_DOUBTS` refusals running, being in
 * reach now is enough.
 */
export function world_judge_grab(w: World, i: number, entity: Vec2): boolean {
  const p = at(w.players, i)
  if (p.outcome !== 'Inside') return false
  const pos = p.st.pos
  if (w.doubted !== p.id) {
    w.doubted = p.id
    w.doubts = 0
  }
  const then = history_entity_at(w.hist, world_recent_view(p.last_view, w.tick), w.tick)
  const stands = dist(pos, then) <= WORLD_GRAB_SLACK
    || (w.doubts >= WORLD_DOUBTS && dist(pos, entity) <= WORLD_GRAB_SLACK)
  if (stands) {
    w.doubted = null
    w.doubts = 0
  } else {
    w.doubts = Math.min(w.doubts + 1, U32_MAX)
  }
  return stands
}

/** A grab has landed. Player `i` may struggle, unless they have used that up or are not there to do it. */
function world_seize(w: World, i: number, e: Entity, ev: GameEvent[]): void {
  const p = at(w.players, i)
  p.grabs = Math.min(p.grabs + 1, U8_MAX)
  p.held = p.conn === null ? null : struggle_new(p.grabs)
  if (p.held === null) {
    entity_confirm_grab(e)
    world_catch(w, i, ev)
    return
  }
  p.hold = 0
  p.st = { ...p.st, sprinting: false, crouched: false }
  entity_hold(e, p.id, p.st.pos)
}

/** One tick of the struggle with whom the entity holds. Whoever has lost their connection has lost it. */
function world_struggle(w: World, e: Entity, ev: GameEvent[]): void {
  const i = e.prey === null ? null : world_index(w, e.prey)
  const p = i === null ? null : at(w.players, i)
  if (i === null || p === null || p.held === null) {
    entity_stun(e)
    return
  }
  const how = p.conn === null ? 'lost' : struggle_step(p.held)
  if (how === 'held') return
  if (how === 'lost') {
    entity_confirm_grab(e)
    world_catch(w, i, ev)
    return
  }
  p.held = null
  p.immune = STRUGGLE_IMMUNE_TICKS
  p.st = { ...p.st, stamina: Math.max(p.st.stamina, STRUGGLE_STAMINA), winded: false }
  entity_stun(e)
}

function world_catch(w: World, i: number, ev: GameEvent[]): void {
  const p = at(w.players, i)
  p.held = null
  p.outcome = 'Caught'
  ev.push({ kind: 'Caught', player: p.id })
}

/** Ticks the round and carries out the phase change, if there is one. */
function world_advance_round(w: World, ev: GameEvent[]): void {
  const before = w.round.phase
  if (gate_opens_this_tick(w.round)) {
    // In before the gate opens, or the round would end at once for want of players.
    for (const p of w.players) {
      if (p.outcome !== 'InLobby') continue
      p.outcome = 'Inside'
      p.arriving = p.arrived ? 0 : WORLD_ARRIVING_TICKS
    }
  }
  const inside = world_seen(w)
  tick_round(w.round, inside.length, ev)
  const after = w.round.phase
  if (after === before) return
  switch (after) {
    case 'Lobby':
      w.done.length = 0
      w.spent.length = 0
      for (const p of w.players) {
        p.outcome = 'InLobby'
        p.seconds_left = 0
        p.st.stamina = 1
        p.st.winded = false
        p.st.crouched = false
        p.st.sprinting = false
        p.grabs = 0
        p.held = null
        p.immune = 0
        p.arriving = 0
        world_clear_inputs(p)
      }
      break
    case 'Countdown':
      break
    case 'Round':
      w.rounds += 1
      w.doubted = null
      w.doubts = 0
      w.ent = entity_spawn(
        w.map, inside, world_derive(w.seed, WORLD_ENTITIES + BigInt(w.rounds)), round_doors(w.round),
      )
      break
    case 'Results':
      w.ent = null
      for (const p of w.players) p.hold = 0
      // Whoever is still inside when time runs out is caught.
      for (const [i, p] of w.players.entries()) {
        if (p.outcome === 'Inside') world_catch(w, i, ev)
      }
      break
    default:
      after satisfies never
  }
}

/**
 * Whether somebody new may still come into the round that is on: until the first of them is out by the exit, and not if
 * they have had their life in it. That is so for whoever comes from a browser whose player was caught in it or has left
 * it. One with a player who is alive and there may have another.
 */
export function world_admits(w: World, token: Uint8Array, browser: Uint8Array): boolean {
  const out = outcome_wire('Escaped')
  return w.round.phase === 'Round' && !w.players.some((p) => p.outcome === 'Escaped')
    && !w.done.some((row) => row.outcome === out) && !w.spent.some((s) => same_token(s.token, token) || same_token(s.browser, browser))
    && !w.players.some((p) => same_token(p.browser, browser) && (p.outcome === 'Caught' || (p.outcome === 'Inside' && p.conn === null)))
}

export const same_token = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i])

/** Connected players waiting in the lobby: those a round is made for. */
export function world_lobby_count(w: World): number {
  let n = 0
  for (const p of w.players) if (p.outcome === 'InLobby' && p.conn !== null) n += 1
  return n
}

/** Blocks along the side of the maze for a round of `players`. */
export function world_blocks_for(players: number): number {
  return players <= 1 ? 9 : players <= 3 ? 11 : 13
}

/**
 * Puts a new maze of `blocks` x `blocks` blocks round everyone in the lobby and sends it to them. What they did in the
 * old one no longer means anything, so the inputs waiting go.
 */
export function world_change_maze(w: World, blocks: number, out: Outbound[]): void {
  w.map = generate_maze(world_derive(w.seed, WORLD_MAZES + BigInt(w.mazes)), blocks)
  w.mazes += 1
  for (const p of w.players) world_clear_inputs(p)
  world_line_up(w)
  const parts: Bytes[] = []
  encode_map_data(w.map, parts)
  for (const part of parts) world_broadcast(w, part, out)
}

/** The spawn point of player `id`; on a map with four or more, each id has its own. */
export function world_spawn_point(m: MallMap, id: number): Vec2 {
  if (m.spawns.length === 0) return nearest_open(m, { x: 0, z: 0 }, { gate: false, exit: false })
  return at(m.spawns, id % m.spawns.length)
}

/** Puts everyone in the lobby on their spawn point. */
export function world_line_up(w: World): void {
  for (const p of w.players) {
    if (p.outcome === 'InLobby') p.st.pos = world_spawn_point(w.map, p.id)
  }
}

/**
 * Counts down the disconnected and removes those whose time is up. Of players who have escaped or been caught the row
 * for the results stays.
 */
function world_remove_gone(w: World, out: Outbound[]): void {
  let removed = false
  for (const p of w.players) {
    if (p.conn !== null) continue
    p.gone_ticks = Math.min(p.gone_ticks + 1, U32_MAX)
    if (!world_expired(p)) continue
    removed = true
    if (p.outcome === 'Escaped' || p.outcome === 'Caught') w.done.push(world_row(p))
    if (p.outcome !== 'InLobby' && p.outcome !== 'Spectating') w.spent.push({ token: p.token, browser: p.browser })
  }
  if (!removed) return
  w.players = w.players.filter((p) => !world_expired(p))
  world_broadcast(w, world_roster(w), out)
}

function world_expired(p: Player): boolean {
  return p.conn === null && p.gone_ticks >= WORLD_GONE_TICKS
}

function world_row(p: Player): ResultRow {
  return { id: p.id, outcome: outcome_wire(p.outcome), seconds_left: p.seconds_left }
}

function world_record(w: World): void {
  // Without an entity the position is never asked for: nothing grabs early in a round.
  const entity = w.ent !== null ? w.ent.pos : { x: 0, z: 0 }
  history_record(w.hist, w.tick, entity, w.players.map((p) => [p.id, p.st.pos] as const))
}

export function world_send(conn: number, bytes: Bytes, out: Outbound[]): void {
  out.push({ conn, bytes, close: null })
}

/** To every connected player. They share `bytes`. */
export function world_broadcast(w: World, bytes: Bytes, out: Outbound[]): void {
  for (const p of w.players) {
    if (p.conn !== null) world_send(p.conn, bytes, out)
  }
}

/** Sends and clears `ev`. */
export function world_send_events(w: World, ev: GameEvent[], out: Outbound[]): void {
  for (const e of ev) {
    const bytes = new Bytes()
    encode_event(bytes, e)
    world_broadcast(w, bytes, out)
  }
  ev.length = 0
}

function world_send_results(w: World, out: Outbound[]): void {
  const rows = [...w.done, ...w.players.map(world_row)]
  const escapes: number[] = []
  for (const row of rows) if (row.outcome === outcome_wire('Escaped')) escapes.push(row.seconds_left)
  const bytes = new Bytes()
  encode_results(bytes, { rows, team_score: round_score(escapes) })
  world_broadcast(w, bytes, out)
}

export function world_roster(w: World): Bytes {
  const bytes = new Bytes()
  encode_roster(bytes, w.players.map(({ id, name }) => ({ id, name })))
  return bytes
}

function world_flags(p: Player): number {
  let flags = 0
  if (p.outcome === 'Inside') flags |= WORLD_ALIVE
  if (p.st.crouched) flags |= WORLD_CROUCHED
  if (p.st.sprinting) flags |= WORLD_SPRINTING
  if (p.st.flashlight) flags |= WORLD_FLASH
  if (p.outcome === 'Escaped') flags |= WORLD_ESCAPED
  if (p.outcome === 'Caught') flags |= WORLD_CAUGHT
  if (p.conn !== null) flags |= WORLD_CONNECTED
  if (p.held !== null) flags |= WORLD_HELD
  return flags
}

/** The entity as `p` may know it: a player in the maze is not told of one far away. */
function world_entity_for(w: World, p: Player): EntitySnap | null {
  const e = w.ent
  if (e === null || (p.outcome === 'Inside' && !(dist(e.pos, p.st.pos) <= WORLD_ENTITY_VIEW))) return null
  return { state: entity_wire(e), floor: 0, x: to_units(e.pos.x), z: to_units(e.pos.z), yaw: e.yaw }
}

/** One snapshot per connected player: alike but for the acknowledgement, stamina, hold and entity. */
function world_send_snapshots(w: World, out: Outbound[]): void {
  const snap: Snapshot = {
    tick: w.tick, phase: phase_wire(w.round.phase), time_left_s: time_left_s(w.round),
    light_stage: w.round.light_stage,
    breakers: w.round.thrown, needed: w.round.needed, doors: codec_doors(round_doors(w.round)), hold: 0,
    ack_seq: 0, stamina: 0,
    players: w.players.map((p) => ({
      id: p.id, flags: world_flags(p), floor: 0, x: to_units(p.st.pos.x), z: to_units(p.st.pos.z),
      yaw: p.st.yaw, pitch: p.st.pitch, grabs: p.grabs,
      struggle: p.held === null ? 0 : struggle_progress(p.held), struggle_left: p.held === null ? 0 : p.held.left,
    })),
    ent_flags: w.ent !== null && w.ent.state === 'Feeding' ? ENT_FEEDING : 0, entity: null,
  }
  for (const p of w.players) {
    if (p.conn === null) continue
    snap.ack_seq = p.last_seq
    snap.hold = p.hold
    snap.stamina = stamina_to_u8(p.st.stamina)
    snap.entity = world_entity_for(w, p)
    const bytes = new Bytes()
    encode_snapshot(bytes, snap)
    world_send(p.conn, bytes, out)
  }
}
