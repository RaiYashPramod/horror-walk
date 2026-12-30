/** What the server has said so far, as the game needs it. No rendering and no DOM. */
import {
  HOLD_TICKS, OUTCOME_CAUGHT, OUTCOME_ESCAPED, OUTCOME_SPECTATING, PF_ALIVE, PF_CAUGHT, PF_ESCAPED, type EntitySnap, type GameEvent, type PlayerSnap, type ServerMsg, type Snapshot,
} from '../net/codec'
import { MapAssembler } from '../net/mapAssembler'
import { cleanName, tellApart } from './names'
import { MapError, type MallMap, type MapDataPart } from '../sim/map'
import type { Doors, Vec2 } from '../sim/types'

export const PHASE_LOBBY = 0, PHASE_COUNTDOWN = 1, PHASE_ROUND = 2, PHASE_RESULTS = 3
export { OUTCOME_CAUGHT, OUTCOME_ESCAPED, OUTCOME_SPECTATING }

/** Metres. */
const BREAKER_REACH = 1.5

export type Outcome = 'lobby' | 'inside' | 'escaped' | 'caught' | 'spectating'
/** `pos` is where to stand. */
export interface BreakerView { readonly pos: Vec2; thrown: boolean }
export interface ResultView { id: number; name: string; outcome: number; secondsLeft: number }

const NO_EVENTS: GameEvent[] = []

export class GameState {
  me: number | null = null
  phase = PHASE_LOBBY
  timeLeftS = 0
  lightStage = 0
  flickerSeed = 0
  /** Whole seconds left before the shutter opens; 0 when not known. */
  countdown = 0
  roster = new Map<number, { name: string }>()
  /** The maze we are in, once all of it has arrived. */
  map: MallMap | null = null
  /** Goes up with every map that arrives whole. */
  mapSeq = 0
  /** The last map to arrive was of no use, and nothing of another has come since. */
  badMap = false
  /** By breaker id. Made anew with each map; until then `thrown` changes in place. */
  breakers: BreakerView[] = []
  /** How many of them open the exit this round. */
  needed = 0
  readonly doors: Doors = { gate: false, exit: false }
  /** 0..1: how far this player has got with throwing a breaker. It never shows 1: that is what `lastThrown` is for. */
  hold = 0
  /** The last breaker to be thrown and by whom, a new object each time; null before the first in this maze. */
  lastThrown: { breaker: number; player: number } | null = null
  results: { rows: ResultView[]; teamScore: number } | null = null
  /** The newest snapshot's players, not interpolated. */
  players: PlayerSnap[] = []
  private readonly parts = new MapAssembler()
  private events: GameEvent[] = []
  /** Who got out or was caught this round, by id, one after another: once they are gone somebody else may have theirs. */
  private readonly finished = new Map<number, string[]>()

  /** Null, which is what the codec makes of anything it does not know, changes nothing. */
  apply(m: ServerMsg | null): void {
    switch (m?.t) {
      case 'welcome':
        this.me = m.playerId
        this.flickerSeed = m.flickerSeed
        this.enterPhase(m.phase)
        this.results = null
        // Whatever happened before this connection is over.
        this.finished.clear()
        this.players = []
        this.events = []
        break
      case 'snapshot':
        this.applySnapshot(m.snap)
        break
      case 'event':
        this.applyEvent(m.ev)
        break
      case 'roster':
        this.roster = rosterOf(m.players)
        break
      case 'results':
        // Names are looked up now, because players may leave while the table is up.
        this.results = { rows: this.named(m.rows), teamScore: m.teamScore }
        break
      case 'mapData':
        this.applyMap(m.data)
        break
    }
  }

  /** This player's own record in the newest snapshot. */
  self(): PlayerSnap | null {
    for (let i = 0; i < this.players.length; i++) if (this.players[i]!.id === this.me) return this.players[i]!
    return null
  }

  myOutcome(): Outcome {
    const flags = this.self()?.flags ?? 0
    if (flags & PF_ALIVE) return 'inside'
    if (flags & PF_ESCAPED) return 'escaped'
    if (flags & PF_CAUGHT) return 'caught'
    return this.phase === PHASE_LOBBY || this.phase === PHASE_COUNTDOWN ? 'lobby' : 'spectating'
  }

  /** The unthrown breaker that someone at `at` can hold on to, or −1. The rule is the server's, which has the last word. */
  breakerInReach(at: Vec2): number {
    if (!this.map || this.phase !== PHASE_ROUND) return -1
    for (let i = 0; i < this.breakers.length; i++) {
      const { pos, thrown } = this.breakers[i]!
      if (thrown || Math.hypot(pos.x - at.x, pos.z - at.z) > BREAKER_REACH) continue
      if (this.map.lineClear(at, pos, this.doors)) return i
    }
    return -1
  }

  /** Everything that happened since the last call. */
  drainEvents(): GameEvent[] {
    if (!this.events.length) return NO_EVENTS
    const drained = this.events
    this.events = []
    return drained
  }

  private applySnapshot(s: Snapshot): void {
    this.enterPhase(s.phase)
    this.timeLeftS = s.timeLeftS
    this.lightStage = s.lightStage
    this.players = s.players
    for (let i = 0; i < s.players.length; i++) if (s.players[i]!.flags & (PF_ESCAPED | PF_CAUGHT)) this.finish(s.players[i]!.id)
    for (let i = 0; i < this.breakers.length; i++) this.breakers[i]!.thrown = ((s.breakers >> i) & 1) === 1
    this.needed = s.needed
    this.doors.gate = s.doors.gate
    this.doors.exit = s.doors.exit
    this.hold = Math.min(s.hold / HOLD_TICKS, 1)
  }

  private applyEvent(ev: GameEvent): void {
    this.events.push(ev)
    if (ev.kind === 'countdown') this.countdown = ev.seconds
    if (ev.kind === 'caught' || ev.kind === 'escaped') this.finish(ev.player)
    if (ev.kind === 'breakerThrown') {
      this.lastThrown = { breaker: ev.breaker, player: ev.player }
      // The next snapshot says so too, but nobody should be offered it until then.
      const breaker = this.breakers[ev.breaker]
      if (breaker) breaker.thrown = true
    }
  }

  private finish(id: number): void {
    const name = this.roster.get(id)?.name
    if (name === undefined) return
    const names = this.finished.get(id) ?? []
    if (names.at(-1) !== name) this.finished.set(id, [...names, name])
  }

  /**
   * Whoever finished and left keeps their row, while the id may be somebody's who came after them: several rows with one
   * id, in the order in which they had it. Without having seen who it was, a row is better nameless than under another's name.
   */
  private named(rows: readonly { id: number; outcome: number; secondsLeft: number }[]): ResultView[] {
    const over = (outcome: number) => outcome === OUTCOME_ESCAPED || outcome === OUTCOME_CAUGHT
    const names = rows.map((row) => {
      const now = this.roster.get(row.id)?.name ?? '—'
      if (!over(row.outcome)) return now
      const same = rows.filter((r) => r.id === row.id)
      const finishers = same.filter((r) => over(r.outcome))
      const seen = this.finished.get(row.id) ?? []
      // Whom we did not see finish did so before those we did.
      return seen[finishers.indexOf(row) - finishers.length + seen.length] ?? (same.length > 1 ? '—' : now)
    })
    const known = tellApart(names.filter((name) => name !== '—'))
    return rows.map((r, i) => ({ ...r, name: names[i] === '—' ? '—' : known.shift()! }))
  }

  private applyMap(p: MapDataPart): void {
    let map: MallMap | null
    this.badMap = false
    try {
      map = this.parts.add(p)
    } catch (e) {
      if (!(e instanceof MapError)) throw e
      console.warn(`The map from the server cannot be used: ${e.message}`)
      this.badMap = true
      return
    }
    if (!map) return
    if (map.unknownCells) console.warn(`The map has ${map.unknownCells} cells of a kind unknown here; they count as floor`)
    this.map = map
    this.mapSeq++
    this.lastThrown = null
    this.breakers = map.breakers.map((pos) => ({ pos, thrown: false }))
    // They were somewhere on the old map.
    this.players = []
    this.doors.gate = this.doors.exit = false
    this.hold = 0
  }

  private enterPhase(phase: number): void {
    if (phase === PHASE_LOBBY) this.results = null
    if (phase === PHASE_LOBBY || phase === PHASE_COUNTDOWN) this.finished.clear()
    if (phase !== this.phase && phase !== PHASE_COUNTDOWN) this.countdown = 0
    this.phase = phase
  }
}

/** In the order of their ids, so that of two with one name it is always the same who is the second. */
function rosterOf(players: readonly { id: number; name: string }[]): Map<number, { name: string }> {
  const sorted = [...players].sort((a, b) => a.id - b.id)
  const names = tellApart(sorted.map((p) => cleanName(p.name, `Player-${p.id + 1}`)))
  return new Map(sorted.map((p, i) => [p.id, { name: names[i]! }]))
}

/** Whether a player is to be drawn: in the mall, or waiting for it to open. */
export function isPresent(flags: number, phase: number): boolean {
  if (flags & PF_ALIVE) return true
  return (phase === PHASE_LOBBY || phase === PHASE_COUNTDOWN) && !(flags & (PF_ESCAPED | PF_CAUGHT))
}

/** 0 calm .. 1 upon you: a slow build from 25 m that steepens inside 12 m. */
export function dread(at: Vec2, entity: Pick<EntitySnap, 'x' | 'z'> | null): number {
  if (!entity) return 0
  const d = Math.hypot(entity.x - at.x, entity.z - at.z)
  return 0.3 * Math.max(1 - d / 25, 0) + 0.7 * Math.max(1 - d / 12, 0)
}
