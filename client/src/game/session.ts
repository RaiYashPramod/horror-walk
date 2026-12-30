/** One player's side of the netcode: feeds messages to the state, the predictor and the snapshot buffer. */
import type { ClockSync } from '../net/clock'
import { TICK_MS } from '../net/clock'
import { PF_CAUGHT, PF_CROUCHED, PF_FLASHLIGHT, PF_SPRINTING, type ClientMsg, type ServerMsg, type Snapshot } from '../net/codec'
import { Predictor } from '../net/predictor'
import { SnapshotBuffer, type View } from '../net/snapshots'
import type { SocketStatus } from '../net/socket'
import type { MapDataPart } from '../sim/map'
import type { Input, PlayerState } from '../sim/types'
import type { Seen } from './director'
import { FixedLoop } from './offline'
import { GameState } from './state'

/** After a longer pause than this on a page that was hidden, what it missed is not made up for. */
const GAP_MS = 1000
/** After a pause, messages that arrived meanwhile may still be handed over: until a snapshot is this recent. */
const RECENT_TICKS = 30
/** Longest to wait for that, in case the clock is what is wrong. */
const CATCH_UP_MS = 3000

/** The part of `GameSocket` used here. */
export interface Link {
  onMessage: (m: ServerMsg) => void
  onStatus: (s: SocketStatus) => void
  readonly status: SocketStatus
  readonly clock: ClockSync
  send(m: ClientMsg): void
  /** Gives this connection up and makes another. */
  reconnect(): void
}

export class Session {
  readonly state = new GameState()
  /** Null until there is a map. Every map gets one of its own. */
  predictor: Predictor | null = null
  /** Called after any message but a snapshot or pong, after a snapshot that changes phase or outcome, and on status. */
  onChange: () => void = () => {}
  /** Whoever comes, whoever goes, and what they say about voice: a Welcome, a Roster or a Signal. */
  onPeers: (m: ServerMsg) => void = () => {}
  /** Each input as it is applied. */
  onInput: (inp: Input) => void = () => {}
  /** The predicted player, as of the last step or reset. */
  self: PlayerState | null = null
  /** The server's reason for refusing us. */
  rejectReason: number | null = null
  /** Set while a scene plays, so that the player stands still. */
  frozen = false

  private readonly buffer = new SnapshotBuffer()
  private readonly loop: FixedLoop
  private readonly inputMsg: { t: 'input'; inp: Input } = { t: 'input', inp: { seq: 0, viewTick: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 } }
  private sample: (seq: number, viewTick: number) => Input = () => this.inputMsg.inp
  private welcomed = false
  /** Whether a whole map has come over the present connection. One from before may not be the server's any more. */
  private mapped = false
  /** Whether the predictor has a server state to run from; without one the next snapshot provides it. */
  private ready = false
  private seq = 0
  private viewTick = 0
  private lastTick = -1
  private lastNow: number | null = null
  /** When the pause ended whose backlog is still coming in. */
  private catchingUpFrom: number | null = null
  private everSynced = false
  private readonly seen: Seen = { now: 0, epoch: 0, live: false, me: null, phase: 0, outcome: null, events: [] }

  /**
   * `wasHidden` is whether nobody could see the page at some time since it was last asked. A long frame before the
   * player's eyes is only that: they were there all the time.
   */
  constructor(private readonly link: Link, private readonly wasHidden: () => boolean) {
    this.loop = new FixedLoop(() => this.step(), 30)
    link.onMessage = (m) => this.receive(m)
    link.onStatus = (s) => {
      if (s !== 'open') {
        this.welcomed = this.mapped = this.ready = false
        this.seen.epoch++
      }
      if (s === 'connecting') this.rejectReason = null
      this.onChange()
    }
  }

  /** Whether the server has let us in on the present connection. */
  get joined(): boolean {
    return this.welcomed
  }

  /** Whether we also have the map that the game is on. */
  get entered(): boolean {
    return this.welcomed && this.mapped
  }

  /** Whether the player walks around, rather than watching or waiting. */
  get controlling(): boolean {
    return this.ready && !this.frozen
  }

  /** Runs the input steps due by `nowMs`. `sample` reads the controls. */
  advance(nowMs: number, sample: (seq: number, viewTick: number) => Input): void {
    if (this.wasHidden() && this.lastNow !== null && nowMs - this.lastNow > GAP_MS) {
      this.ready = false
      this.catchingUpFrom = nowMs
      this.seen.epoch++
    }
    this.lastNow = nowMs
    this.sample = sample
    this.loop.advance(nowMs)
  }

  /** The frame's facts for `direct`, and all events since the last call. Overwritten by the next one. */
  observe(nowMs: number): Seen {
    const { seen, state } = this
    seen.now = nowMs
    seen.live = this.entered && this.catchingUpFrom === null
    seen.me = state.me
    seen.phase = state.phase
    seen.outcome = state.self() ? state.myOutcome() : null
    seen.events = state.drainEvents()
    seen.players = state.players
    seen.timeLeftS = state.timeLeftS
    seen.out = null
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i]!
      seen.out = (seen.out ?? 0) | (p.flags & PF_CAUGHT ? 1 << p.id : 0)
    }
    return seen
  }

  /** Whether the player's last step got them anywhere. */
  get moved(): boolean {
    return this.predictor?.moved ?? false
  }

  /** How far the present is between the last two steps, for `predictor.renderPos`. */
  alpha(): number {
    return this.loop.alpha()
  }

  /** Everyone else, a moment ago. Overwritten by the next call. */
  view(nowMs: number): View | null {
    const view = this.buffer.sample(this.link.clock.serverTickAt(nowMs))
    if (view) this.viewTick = Math.max(view.viewTick, 0)
    return view
  }

  /** Milliseconds that all players agree on, once the clock has been synced. It runs on through a reconnect. */
  sharedMs(nowMs: number): number {
    const { clock } = this.link
    this.everSynced ||= clock.synced
    return this.everSynced ? clock.serverTickAt(nowMs) * TICK_MS : nowMs
  }

  private receive(m: ServerMsg): void {
    switch (m.t) {
      case 'snapshot':
        this.receiveSnapshot(m)
        return
      case 'pong': {
        const { clock } = this.link
        if (clock.synced) this.buffer.setDelay(clock.jitterMs, clock.rttMs)
        return
      }
      case 'welcome':
        this.welcomed = true
        this.catchingUpFrom = null
        this.seen.epoch++
        this.ready = false
        this.seq = 0
        this.viewTick = 0
        this.lastTick = -1
        this.buffer.reset()
        break
      case 'reject':
        this.rejectReason = m.reason
        break
      case 'mapData':
        this.receiveMap(m)
        return
      case 'signal':
        this.onPeers(m)
        return
    }
    this.state.apply(m)
    if (m.t === 'welcome' || m.t === 'roster') this.onPeers(m)
    this.onChange()
  }

  /** A new map is a new place: nothing seen, predicted or staged on the old one holds there. Inputs are numbered on. */
  private receiveMap(m: { t: 'mapData'; data: MapDataPart }): void {
    const { state } = this
    const { mapSeq } = state
    state.apply(m)
    if (state.badMap) this.link.reconnect()
    if (state.mapSeq === mapSeq) return
    this.predictor = new Predictor(state.map!)
    this.self = null
    this.mapped = true
    this.ready = false
    this.buffer.reset()
    this.seen.epoch++
    this.onChange()
  }

  private receiveSnapshot(m: { t: 'snapshot'; snap: Snapshot }): void {
    const { snap } = m
    if (snap.tick <= this.lastTick) return
    this.lastTick = snap.tick
    this.buffer.push(snap, 0)
    this.catchUp(snap.tick)

    const { state } = this
    const phase = state.phase
    const outcome = state.myOutcome()
    state.apply(m)
    const now = state.myOutcome()
    const me = state.self()
    const { predictor } = this
    if (!predictor || !this.mapped || !me || (now !== 'lobby' && now !== 'inside')) this.ready = false
    else if (this.catchingUpFrom !== null) this.ready = false
    else if (this.ready) predictor.reconcile(me, snap.stamina, snap.ackSeq, state.doors)
    else {
      this.self = {
        pos: { x: me.x, z: me.z }, yaw: me.yaw, pitch: me.pitch, stamina: snap.stamina, winded: false,
        crouched: (me.flags & PF_CROUCHED) !== 0,
        sprinting: (me.flags & PF_SPRINTING) !== 0,
        flashlight: (me.flags & PF_FLASHLIGHT) !== 0,
      }
      predictor.reset(this.self, state.doors)
      this.ready = true
    }
    if (state.phase !== phase || now !== outcome) this.onChange()
  }

  private catchUp(tick: number): void {
    if (this.catchingUpFrom === null) return
    const now = this.lastNow!
    const { clock } = this.link
    const recent = !this.everSynced || clock.serverTickAt(now) - tick <= RECENT_TICKS
    if (!recent && now - this.catchingUpFrom < CATCH_UP_MS) return
    this.catchingUpFrom = null
    this.seen.epoch++
  }

  private step(): void {
    if (!this.controlling || this.link.status !== 'open') return
    const inp = this.sample(++this.seq, this.viewTick)
    this.self = this.predictor!.step(inp, this.state.doors)
    this.inputMsg.inp = inp
    this.link.send(this.inputMsg)
    this.onInput(inp)
  }
}
