/** Decides what is staged: the scenes that end a player's round, the shutter, failing lights and the words on screen. Pure. */
import { type GameEvent, MAX_PLAYERS, type PlayerSnap, yawToRad } from '../net/codec'
import type { Vec2 } from '../sim/types'
import type { CloseReason, SocketStatus } from '../net/socket'
import type { Screen } from '../ui/screens'
import { SCENE_MS, wordsShown } from './cutscene'
import { PHASE_COUNTDOWN, PHASE_LOBBY, PHASE_RESULTS, PHASE_ROUND, type Outcome, type ResultView } from './state'

const SHUTTER_MS = 1000
const LIGHTS_FAIL_MS = 1000
/** Metres. With the entity further than this from whom the server calls caught, it did not take them: time did. */
const GHOST_TOOK = 4

export interface Scene {
  kind: 'caught' | 'escaped'
  since: number
  /** Of the round, when they got out. Null until the server has said. */
  secondsLeft: number | null
}

/** Somebody caught this round, as this client learned of it. Metres and radians, in simulation space. */
export interface Catch {
  player: number
  since: number
  /** This client sees it from inside, by the catch scene, so there is nothing to show or hear of it from outside. */
  own: boolean
  x: number
  z: number
  /** Where they were looking. */
  yaw: number
  /** Where the entity was, if this client knew. */
  ghost: Vec2 | null
}

const NO_CATCHES: readonly Catch[] = []

export interface Stage {
  /** Of the `Seen` this was made from. */
  epoch: number
  scene: Scene | null
  /** Whether this round's scene has begun, or is not to be shown any more. */
  played: boolean
  /** Null until known in this epoch: what is true from the start is not news. */
  outcome: Outcome | null
  /** When the shutter began to rise. */
  shutterFrom: number | null
  /** The tubes that worked before `stage` stutter from `since`. */
  failing: { since: number; stage: number } | null
  /** A bit for each player whose catch is old news. Null until the first snapshot of this epoch. */
  told: number | null
  /** Those presented this round, each once, oldest first. A new array only when one is added or all are dropped. */
  catches: readonly Catch[]
}

/** One frame's worth of facts. */
export interface Seen {
  now: number
  /** Goes up whenever we lost sight of the game: hidden page, lost connection, new connection, new map. */
  epoch: number
  /** False while messages may still be about the past. */
  live: boolean
  me: number | null
  phase: number
  /** Null before the first snapshot. */
  outcome: Outcome | null
  /** What happened since the last frame. */
  events: readonly GameEvent[]
  /** `since` of the catch scene that has been shown to its end. */
  shown?: number | null
  /** A bit for each player the newest snapshot has as caught; null before there is one. */
  out?: number | null
  /** As in the newest snapshot. */
  players?: readonly PlayerSnap[]
  timeLeftS?: number
  /** Where the entity is, or was a moment ago. */
  ghost?: Vec2 | null
  /** Whose eyes a spectator is in. */
  watched?: number | null
  /**
   * False until the player has been past the warning. Whoever is caught before that is old news to them: nothing is
   * shown or heard of it, then or later.
   */
  warned?: boolean
}

export const OPENING: Stage = { epoch: -1, scene: null, played: false, outcome: null, shutterFrom: null, failing: null, told: null, catches: NO_CATCHES }

/** The stage after `seen`; `was` itself if nothing changed. */
export function direct(was: Stage, seen: Seen): Stage {
  const { now, phase, outcome } = seen
  // News from a time nobody watched is not acted out: only what holds now counts.
  if (!seen.live || seen.epoch !== was.epoch) {
    // The epoch changes again when live, so within one there is nothing left to clear.
    return seen.epoch === was.epoch ? was : { ...OPENING, epoch: seen.epoch }
  }

  const inRound = phase === PHASE_ROUND || phase === PHASE_RESULTS
  const warned = seen.warned ?? true
  let scene = inRound ? was.scene : null
  // For the whole round: whoever can be caught twice in one, once revived, needs this taken back then.
  let played = inRound && was.played
  let shutterFrom = phase === PHASE_COUNTDOWN ? was.shutterFrom : null
  let failing = phase === PHASE_ROUND ? was.failing : null
  if (scene && (now - scene.since >= SCENE_MS[scene.kind] || (scene.kind === 'caught' && scene.since === seen.shown))) scene = null
  if (failing && now - failing.since >= LIGHTS_FAIL_MS) failing = null

  for (let i = 0; i < seen.events.length; i++) {
    const ev = seen.events[i]!
    if (ev.kind === 'countdown') {
      if (ev.seconds === 1 && phase === PHASE_COUNTDOWN) shutterFrom = now
    } else if (ev.kind === 'lightsFail') {
      if (phase === PHASE_ROUND) failing = { since: now, stage: Math.max(ev.stage - 1, 0) }
    } else if ((ev.kind === 'caught' || ev.kind === 'escaped') && ev.player === seen.me && inRound) {
      const secondsLeft = ev.kind === 'escaped' ? ev.secondsLeft : null
      // Told of again after a reconnect, it is as old as the outcome that was there from the start.
      if (!played && (warned || ev.kind === 'escaped') && (was.outcome ?? outcome) !== ev.kind) scene = { kind: ev.kind, since: now, secondsLeft }
      else if (scene?.kind === ev.kind && scene.secondsLeft !== secondsLeft) scene = { ...scene, secondsLeft }
      played = true
    }
  }
  // Anybody's catch, told once: by the event or by the snapshot, whichever is first.
  let told = inRound ? was.told : 0
  let catches = inRound ? was.catches : NO_CATCHES
  for (let i = 0; i < seen.events.length; i++) {
    const ev = seen.events[i]!
    if (ev.kind !== 'joined') continue
    // Somebody else has the place of one who was caught and has left: not the one who lies there.
    if (told !== null) told &= ~(1 << ev.player)
    if (catches.some((c) => c.player === ev.player)) catches = catches.filter((c) => c.player !== ev.player)
  }
  const out = seen.out ?? null
  if (inRound && out !== null) {
    // Whoever was out before we looked is not news, however often we are told.
    const before = told ?? out
    let fresh = out & ~before
    for (let i = 0; i < seen.events.length; i++) {
      const ev = seen.events[i]!
      if (ev.kind === 'caught') fresh |= (1 << ev.player) & ~before
    }
    told = before | out | fresh
    for (let id = 0; warned && fresh && id < MAX_PLAYERS; id++) {
      const at = fresh & (1 << id) ? seen.players?.find((p) => p.id === id) : undefined
      if (!at) continue
      const mine = id === seen.me
      const ghost = seen.ghost ?? null
      // Time running out catches everybody at once, wherever it is.
      const taken = ghost
        ? Math.hypot(ghost.x - at.x, ghost.z - at.z) <= GHOST_TOOK
        : phase === PHASE_ROUND && (seen.timeLeftS ?? 0) > 1
      if (!mine && !taken) continue
      // Through the victim's eyes, unless a scene of that kind is already running.
      const through = !mine && id === seen.watched && scene?.kind !== 'caught'
      if (through) scene = { kind: 'caught', since: now, secondsLeft: null }
      catches = [...catches, {
        player: id, since: now, own: mine || through, x: at.x, z: at.z, yaw: yawToRad(at.yaw),
        ghost: ghost && { x: ghost.x, z: ghost.z },
      }]
    }
  }
  // The snapshot may tell before the event does.
  if (was.outcome !== null && outcome !== was.outcome && (outcome === 'caught' || outcome === 'escaped') && inRound && !played) {
    if (outcome === 'escaped' || warned) scene = { kind: outcome, since: now, secondsLeft: null }
    played = true
  }

  if (
    scene === was.scene && played === was.played && outcome === was.outcome && shutterFrom === was.shutterFrom && failing === was.failing &&
    told === was.told && catches === was.catches
  ) return was
  return { epoch: was.epoch, scene, played, outcome, shutterFrom, failing, told, catches }
}

/** The lobby's shutter: 0 down .. 1 rolled up. It is on its way up just before the server opens the gate. */
export function shutterRaised(open: boolean, phase: number, shutterFrom: number | null, now: number): number {
  if (open) return 1
  if (phase !== PHASE_COUNTDOWN || shutterFrom === null) return 0
  return Math.min(Math.max((now - shutterFrom) / SHUTTER_MS, 0), 1)
}

/** How long the exit's shutter takes to open. */
const EXIT_MS = 2500

/** The exit's shutter: 0 down .. 1 up. `was` is null if we have not seen it in this maze: what is open then has long been open. */
export function exitRaised(was: number | null, open: boolean, dt: number): number {
  if (!open) return 0
  return was === null ? 1 : Math.min(was + dt / EXIT_MS, 1)
}

export interface Situation {
  now: number
  status: SocketStatus
  closeReason: CloseReason
  rejectReason: number | null
  badMap: boolean
  joined: boolean
  /** Joined, and the map is here. */
  entered: boolean
  scene: Scene | null
  phase: number
  outcome: Outcome
  countdown: number
  names: string[]
  /** Until this page has once shown the game: there is no picture to say anything over. */
  fresh?: boolean
  results: { rows: ResultView[]; teamScore: number } | null
  touch: boolean
  /** Whether there is anybody else whom a spectator could turn to. */
  choice: boolean
}

export const REJECT_FULL = 1
/** How long a full lobby is left alone before asking again. */
const FULL_RETRY_MS = 10_000
const RELOAD = { note: 'Reload it to go on.', action: 'Reload the page', over: true } as const
const REFUSED: Screen = { kind: 'rejected', text: 'The server refused to let you in.', ...RELOAD, note: 'Reload the page to try again.' }
const REJECTED: Record<number, Screen> = {
  [REJECT_FULL]: { kind: 'rejected', text: 'The game is full.', note: 'You go in as soon as a seat is free. Checking every 10 seconds.', action: 'Check now' },
  2: { kind: 'rejected', text: 'This page is out of date.', ...RELOAD, note: 'Reload it to get the current version of the game.' },
  3: { kind: 'rejected', text: 'The server did not understand this page.', ...RELOAD },
}

const BAD_MAP = 'Could not load the maze. Reconnecting…'

/** What to say, in order of urgency. */
export function screenFor(s: Situation): Screen {
  if (s.closeReason === 'takenOver') return { kind: 'rejected', text: 'Playing in another tab', note: 'If you play here, the other tab stops.', action: 'Play here', over: true }
  if (s.status === 'rejected') return REJECTED[s.rejectReason ?? 2] ?? REFUSED
  const front = s.fresh ? { front: true as const } : {}
  if (s.status === 'reconnecting') return s.badMap ? { kind: 'reconnecting', text: BAD_MAP, ...front } : { kind: 'reconnecting', ...front }
  if (!s.joined) return { kind: 'connecting', ...front }
  if (!s.entered) return { kind: 'entering', ...front }
  if (s.scene) {
    if (s.scene.kind === 'caught' || !wordsShown(s.now - s.scene.since)) return { kind: 'none' }
    return { kind: 'escaped', secondsLeft: s.scene.secondsLeft }
  }
  switch (s.phase) {
    case PHASE_LOBBY:
      return {
        kind: 'lobby',
        prompt: s.touch ? 'Tap the hand at the shutter to enter the maze' : 'Press E at the shutter to enter the maze',
        names: s.names,
      }
    case PHASE_COUNTDOWN:
      return s.countdown ? { kind: 'countdown', seconds: s.countdown } : { kind: 'none' }
    case PHASE_RESULTS:
      // The table is sent once; whoever connects after that has missed it.
      return s.results ? { kind: 'results', ...s.results } : { kind: 'roundOver' }
  }
  if (s.outcome === 'inside') return { kind: 'none' }
  if (s.outcome === 'spectating') return { kind: 'spectating', text: 'Round in progress — you’ll join the next one' }
  if (!s.choice) return { kind: 'none' }
  return { kind: 'spectating', text: s.touch ? 'Tap left or right to watch someone else' : 'Q / E to watch someone else' }
}

/** Whether the game is over for this tab, so that it should neither draw nor sound any more. */
export function isFinal(shown: Screen): boolean {
  return shown.kind === 'rejected' && (!shown.action || shown.over === true)
}

/** Whether to try again without being asked, once `shown` has been up for `forMs`. */
export function retryDue(shown: Screen, forMs: number): boolean {
  return shown.kind === 'rejected' && shown.action !== undefined && !shown.over && forMs >= FULL_RETRY_MS
}
