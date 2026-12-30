/**
 * Voice between the players: the microphone, the connections, and every frame how each of the others is heard. On unless
 * the player turns it off. Without a microphone one still hears the others.
 */
import { settings } from '../game/settings'
import { isPresent } from '../game/state'
import type { PlayerSnap, ServerMsg } from '../net/codec'
import type { Vec2 } from '../sim/types'
import { setVoiceNote, VOICE_NOTE } from '../ui/switchRow'
import { exposeVoice } from './debug'
import { iceServers } from './ice'
import { Mesh } from './mesh'
import { openMic, openTone, watchPrompt, whyNoMic, type Source } from './mic'
import { hearing, silent, Speaking, voiceMix, type Role, type VoiceMix } from './mix'
import { Meter, Speaker } from './speaker'

/** How often levels are read and walls looked for. */
const LOOK_MS = 100
const VOLUME_TAU = 0.03
/** A question that has gone unanswered for this long may never have been seen. */
const UNANSWERED_MS = 1000

export type MicState = 'off' | 'live' | 'muted'

/** Another player who can be heard, or could. */
export interface Heard { speaker: Speaker; mix: VoiceMix; clear: boolean; metres: number; speaking: Speaking }

/** What a frame is seen and heard from. */
export interface VoiceView {
  now: number
  ear: Vec2
  yaw: number
  phase: number
  /** This player's own flags; null while the server has not said, when nobody is heard. */
  flags: number | null
  players: readonly PlayerSnap[]
  clear(from: Vec2, to: Vec2): boolean
}

export interface VoiceOptions {
  iceUrl: string
  /** Beep instead of using the microphone. */
  tone: boolean
  makePc?: (config: RTCConfiguration) => RTCPeerConnection
}

export class VoiceChat {
  /** Passes a payload to another player through the server. */
  send: (to: number, payload: Uint8Array) => void = () => {}
  /** Who speaks and is heard, this player included: bit i for player i. */
  speaking = 0
  readonly heard = new Map<number, Heard>()
  mesh: Mesh | null = null

  private readonly servers: () => Promise<RTCIceServer[]>
  private readonly makePc: ((config: RTCConfiguration) => RTCPeerConnection) | null
  private audio: { ctx: AudioContext; bus: GainNode } | null = null
  private me: number | null = null
  private players: number[] = []
  private welcomed = false

  private source: Source | null = null
  /** The browser is asked once, and after that only when the player turns voice on. */
  private asked = false
  /** Tells an answer that comes too late from the one waited for. */
  private asking = 0
  /** Since when the browser has been asked and has not answered; null while it owes no answer. */
  private pendingSince: number | null = null
  private failure: string | null = null
  /** Whether a click has been kept for the question. Never a second one: the question may never come up. */
  private keptClick = false
  private readonly permission = watchPrompt()
  private muted = false
  private mine: { meter: Meter; node: AudioNode; speaking: Speaking } | null = null

  private wanted = settings.mic
  private stopped = false
  private lookedAt = -Infinity
  private readonly abort = new AbortController()
  private readonly forget = settings.onChange(() => this.follow())
  private readonly unexpose: () => void

  constructor(private readonly opts: VoiceOptions) {
    this.servers = iceServers(opts.iceUrl)
    this.makePc = opts.makePc ?? (typeof RTCPeerConnection === 'undefined' ? null : (config) => new RTCPeerConnection(config))
    const { signal } = this.abort
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'KeyV' || e.repeat || e.metaKey) return
      if (!(e.target instanceof HTMLInputElement && e.target.type === 'text')) this.toggleMute()
    }, { signal })
    // Nobody should be overheard by a page they are not looking at.
    document.addEventListener('visibilitychange', () => this.gate(), { signal })
    this.unexpose = exposeVoice(this)
    setVoiceNote(VOICE_NOTE)
  }

  get mic(): MicState {
    // The system may silence it too: a call, or a switch on the device.
    if (this.source?.stream.getAudioTracks()[0]?.muted) return 'off'
    if (this.muted) return 'muted'
    return this.source ? 'live' : 'off'
  }

  get id(): number | null {
    return this.me
  }

  /**
   * Call from a click that would lock the pointer. If the browser is going to put a question about the microphone, this
   * asks now and returns true: the player needs the pointer to answer. True at most once.
   */
  askFirst(): boolean {
    if (this.keptClick) return false
    if (this.pendingSince !== null) return (this.keptClick = performance.now() - this.pendingSince < UNANSWERED_MS)
    if (this.asked || !this.wanted || this.stopped || this.opts.tone || !this.permission.mayPrompt()) return false
    this.askMic()
    return (this.keptClick = true)
  }

  /** For `?inputdebug=1`: what the browser says of the microphone, and what has become of asking for it. */
  get report(): { permission: string; request: string } {
    const request = this.pendingSince !== null ? 'no answer yet' : this.source ? 'granted' : (this.failure ?? 'not asked')
    return { permission: this.permission.state, request }
  }

  /** Call from the click or tap with which the player comes in. Asks for the microphone unless it has been. */
  askMic(): void {
    if (this.asked || !this.wanted || this.stopped) return
    // The beep's pitch is the player's id.
    if (this.opts.tone && this.me === null) return
    this.asked = true
    const asking = ++this.asking
    this.pendingSince = performance.now()
    this.failure = null
    void (this.opts.tone ? openTone(this.me!) : openMic()).then(
      (source) => {
        if (asking !== this.asking) return source.close()
        this.pendingSince = null
        this.source = source
        const [track] = source.stream.getAudioTracks()
        track?.addEventListener('ended', () => {
          if (this.source !== source) return
          this.closeMic()
          setVoiceNote('Mic lost. Switch off and on to retry.')
        })
        setVoiceNote(VOICE_NOTE)
        this.gate()
        this.listenToMyself()
        this.mesh?.updateTrack()
      },
      (e: unknown) => {
        if (asking !== this.asking) return
        this.pendingSince = null
        this.muted = false
        this.failure = e instanceof Error || e instanceof DOMException ? e.name : String(e)
        setVoiceNote(whyNoMic(e))
      },
    )
  }

  /** The sound has started: voices go to `out`. */
  start(ctx: AudioContext, out: AudioNode): void {
    if (this.audio || this.stopped) return
    const bus = ctx.createGain()
    bus.gain.value = settings.voiceVolume
    bus.connect(out)
    this.audio = { ctx, bus }
    this.askMic()
    this.listenToMyself()
    this.connect()
  }

  readonly receive = (m: ServerMsg): void => {
    if (m.t === 'signal') this.mesh?.receive(m.from, m.data)
    else if (m.t === 'welcome') {
      // As somebody else to the others, everything begins anew.
      if (m.playerId !== this.me) this.disconnect()
      this.me = m.playerId
      this.welcomed = true
      if (this.audio) this.askMic()
    } else if (m.t === 'roster') {
      this.players = m.players.map((p) => p.id)
      this.mesh?.setPlayers(this.players, this.welcomed)
      this.welcomed = false
      this.connect()
    }
  }

  /** Also before the browser has answered, for whoever wants to come in muted. */
  toggleMute(): void {
    if (!this.source && this.pendingSince === null) return
    this.muted = !this.muted
    this.gate()
  }

  /** Once per frame. */
  frame(view: VoiceView): void {
    const { now, ear, yaw, players, flags, phase } = view
    const look = now - this.lookedAt >= LOOK_MS
    if (look) this.lookedAt = now
    const role = (f: number): Role => (isPresent(f, phase) ? 'in' : 'out')
    for (const [id, heard] of this.heard) {
      let them: PlayerSnap | null = null
      for (let i = 0; i < players.length; i++) if (players[i]!.id === id) them = players[i]!
      const how = them && flags !== null ? hearing(role(flags), role(them.flags)) : 'not'
      const at = them ?? ear
      heard.metres = Math.hypot(at.x - ear.x, at.z - ear.z)
      if (look && how === 'near') heard.clear = view.clear(ear, at)
      heard.speaker.set(voiceMix(how, ear, yaw, at, heard.clear, heard.mix))
    }
    if (look) this.readLevels(now)
  }

  /** Lets go of the microphone and of everybody. For when no more frames will come. */
  stop(): void {
    this.stopped = true
    this.disconnect()
    this.closeMic()
  }

  dispose(): void {
    this.stop()
    this.abort.abort()
    this.forget()
    this.unexpose()
    this.audio?.bus.disconnect()
    this.audio = null
  }

  /** The settings have changed. */
  private follow(): void {
    this.audio?.bus.gain.setTargetAtTime(settings.voiceVolume, this.audio.ctx.currentTime, VOLUME_TAU)
    if (settings.mic === this.wanted || this.stopped) return
    this.wanted = settings.mic
    if (this.wanted) {
      this.askMic()
      this.connect()
      return
    }
    this.disconnect()
    this.closeMic()
    this.asked = false
    setVoiceNote(VOICE_NOTE)
  }

  private connect(): void {
    const { audio, me, makePc } = this
    if (this.mesh || !audio || me === null || !makePc || !this.wanted || this.stopped || !this.players.length) return
    const track = () => this.source?.stream.getAudioTracks()[0] ?? null
    this.mesh = new Mesh(me, {
      send: (to, payload) => this.send(to, payload),
      servers: this.servers,
      makePc,
      get track() {
        return track()
      },
      onStream: (id, stream) => this.setStream(id, stream),
    })
    this.mesh.setPlayers(this.players, true)
  }

  private disconnect(): void {
    this.mesh?.close()
    this.mesh = null
    this.speaking = 0
  }

  private setStream(id: number, stream: MediaStream | null): void {
    this.heard.get(id)?.speaker.close()
    this.heard.delete(id)
    if (!stream || !this.audio) return
    const { ctx, bus } = this.audio
    this.heard.set(id, { speaker: new Speaker(ctx, bus, stream), mix: silent(), clear: true, metres: 0, speaking: new Speaking() })
  }

  private readLevels(now: number): void {
    let speaking = 0
    for (const [id, { speaker, mix, speaking: s }] of this.heard) {
      speaker.heard.read()
      // Only of those who can be heard: a mark for the others would tell where nobody is supposed to know anything.
      if (s.update(speaker.sent.read(), now) && mix.gain > 0.01) speaking |= 1 << id
    }
    const { mine, me } = this
    if (mine && me !== null && mine.speaking.update(mine.meter.read(), now)) speaking |= 1 << me
    this.speaking = speaking
  }

  /** For the mark that shows the player that the microphone works. Goes nowhere near the speakers. */
  private listenToMyself(): void {
    if (this.mine || !this.audio || !this.source) return
    const { ctx } = this.audio
    try {
      const node = ctx.createMediaStreamSource(this.source.stream)
      this.mine = { node, meter: new Meter(ctx, node), speaking: new Speaking() }
    } catch {
      // Firefox refuses a microphone with another sample rate. The others hear it all the same.
    }
  }

  /** Whether the microphone may be heard at all right now. */
  private gate(): void {
    const open = !this.muted && (!document.hidden || this.opts.tone)
    for (const track of this.source?.stream.getAudioTracks() ?? []) track.enabled = open
  }

  private closeMic(): void {
    this.asking++
    this.pendingSince = null
    this.muted = false
    this.mine?.node.disconnect()
    this.mine = null
    this.source?.close()
    this.source = null
    this.mesh?.updateTrack()
  }
}
