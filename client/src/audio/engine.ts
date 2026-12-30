/** The sound of the game: one graph, built once, that plays whatever `update` and `oneShot` say is happening. */
import { Vector3 } from 'three/webgpu'
import { ENTITY_DORMANT, ENTITY_FEEDING, ENTITY_HOLDING, ENTITY_HUNT, ENTITY_WINDED, MAX_PLAYERS } from '../net/codec'
import { EYE_STAND, toScene } from '../render/coords'
import { CATCH_MS } from '../game/catchScene'
import type { Vec2 } from '../sim/types'
import { Ambience, Breath, Buzz } from './beds'
import { hallImpulse, limitCurve, noiseBuffer } from './buffers'
import {
  airLowpassHz, ENTITY_REACH, entityStepMs, footstepIntervalMs, heard, heartBpm, OTHER_STEP_LEVEL, paceOf, PLAYER_REACH, Rhythm, STEP_LEVEL, threatMix,
} from './mix'
import { Shriek } from './shriek'
import * as S from './sounds'
import { Glide, HANDOVER_S, Voice, VoicePool } from './voice'

export interface Walker { pos: Vec2; moving: boolean; sprinting: boolean; crouched: boolean }

/** `state` is as in `shared/protocol.md`. */
export interface HeardEntity {
  pos: Vec2
  state: number
  moving: boolean
  /** It is after somebody, and near enough that this is probably you. Whether it really sees you is not sent. */
  hunting: boolean
}

/** What there is to hear this frame. */
export interface AudioView {
  /** Null while the player has no body: watching, or caught. */
  me: Walker | null
  /** Each player keeps their place in the list, and with it their stride. */
  others: readonly Walker[]
  entity: HeardEntity | null
  lightStage: number
  /** The player asked for less: what is there to startle is turned down. */
  soft?: boolean
}

export type OneShot =
  | 'breaker' | 'escaped' | 'lightsFail' | 'countdown' | 'shutter'
  /** The scene in which the player is caught: the scream, or its softer form; the rest; and its end, early or not. */
  | 'catchSting' | 'catchStingSoft' | 'catchRest' | 'catchOver'
  /** Somebody else caught, at a place, or its softer form; and the end of that, early or not. */
  | 'catchFar' | 'catchFarSoft' | 'catchFarOver'
  /** It takes hold of somebody, each press against that, and their breaking free; or the softer forms. Another's have a place. */
  | 'grab' | 'grabSoft' | 'strain' | 'strainSoft' | 'shove' | 'shoveSoft'

export interface EngineOptions {
  /** `equalpower` costs next to nothing; `HRTF` also tells front from back. */
  panning?: PanningModelType
  /** Phones: lifts the lowest notes to where a small speaker can still play them, and shortens the echo. */
  small?: boolean
  random?: () => number
}

export const BUSES = ['own', 'heart', 'others', 'entity', 'ambience', 'buzz', 'sting'] as const
export type Bus = (typeof BUSES)[number]

const VOLUME = 0.8
const VOLUME_FADE_S = 0.02
const FLOOR = 0.1
const MOUTH = 2.3
const OPEN_HZ = 18000

/** The building makes a noise of its own this often, in seconds. */
const STRAY_MIN = 8
const STRAY_MAX = 25
/** How long next to nothing but the scene is heard once the player is caught, and how soon that sets in. */
const HUSH_S = CATCH_MS.end / 1000
const HUSH_LEVEL = 0.04
const HUSH_TAU = 0.012
/** 12 dB less where it is heard: the compressor gives some of it back. */
const SOFT_LEVEL = 0.045
/** For the sounds that startle less than a scream. */
const CALM_LEVEL = 0.35
/** Metres within which its charge and its loss of breath are heard: further than its steps, for they are the warning. */
const WARNING_REACH = 34
const WHEEZE_MS = 1700
/** Another's catch: 6 dB under one's own, carrying further than other sounds, and dull once round some corners. */
const FAR_LEVEL = 0.5
const FAR_REACH = 40
const FAR_CLEAR = 12
/** The tubes still working in each light stage, by ear. */
const TUBES = [1, 0.8, 0.6]

export class AudioEngine {
  /** For meters. */
  readonly buses: Record<Bus, GainNode>
  /** The last node before the speakers. */
  readonly output: AudioNode
  /** For the players' voices: past the compressor and the hush of a catch, but as loud as the player wants the game. */
  readonly voices: AudioNode
  /** How many of each recipe have been started, for tests and `?audiodebug=1`. */
  readonly played = new Map<S.Recipe, number>()

  private readonly own: VoicePool
  private readonly chest: VoicePool
  private readonly sting: VoicePool
  private readonly shriek: Shriek
  private readonly far: VoicePool
  private readonly farShriek: Shriek
  private readonly beast: VoicePool
  private readonly around: VoicePool
  private readonly ambience: Ambience
  private readonly buzz: Buzz
  private readonly breath: Breath
  private readonly master: Glide
  private readonly world: Glide
  private readonly echo: Glide
  private readonly ear: Glide[] | null

  private readonly random: () => number
  private readonly small: boolean
  private readonly at: Vec2 = { x: 0, z: 0 }
  private readonly stray: Vec2 = { x: 0, z: 0 }
  private readonly spot = new Vector3()
  private readonly ahead = new Vector3()
  private readonly threat = threatMix(null)

  private readonly ownStride = new Rhythm()
  private readonly otherStrides = Array.from({ length: MAX_PLAYERS }, () => new Rhythm())
  private readonly beastStride = new Rhythm()
  private readonly pulse = new Rhythm()
  private readonly meal = new Rhythm()
  private readonly gasps = new Rhythm()
  /** What it was doing in the last frame; null if there was nothing of it to hear. */
  private was: number | null = null
  private leftFoot = false
  private mealGap = 200
  private strayIn: number
  private hushUntil = 0
  /** Whether the scream last heard was the softer one, for what follows it. */
  private soft = false
  private silent = false
  private volume = VOLUME

  constructor(private readonly ctx: BaseAudioContext, opts: EngineOptions = {}) {
    const { panning = 'HRTF', small = false, random = Math.random } = opts
    this.random = random
    this.small = small
    this.strayIn = this.nextStray()

    const pink = noiseBuffer(ctx, 'pink', 3, random)
    const brown = noiseBuffer(ctx, 'brown', 5, random)
    const bus = () => ctx.createGain()
    this.buses = { own: bus(), heart: bus(), others: bus(), entity: bus(), ambience: bus(), buzz: bus(), sting: bus() }

    const limit = ctx.createWaveShaper()
    limit.curve = limitCurve()
    const master = ctx.createGain()
    this.master = new Glide(master.gain, 0)
    const squeeze = ctx.createDynamicsCompressor()
    squeeze.threshold.value = -12
    squeeze.knee.value = 12
    squeeze.ratio.value = 3
    squeeze.attack.value = 0.004
    squeeze.release.value = 0.18
    squeeze.connect(master).connect(limit).connect(ctx.destination)
    this.output = limit
    this.voices = master

    const world = ctx.createGain()
    this.world = new Glide(world.gain, 1)
    world.connect(squeeze)
    this.buses.sting.connect(squeeze)
    for (const name of BUSES) if (name !== 'sting') this.buses[name].connect(world)

    const hall = ctx.createConvolver()
    hall.buffer = hallImpulse(ctx, small ? 1.4 : 2.8, random)
    const echoIn = ctx.createGain()
    this.echo = new Glide(echoIn.gain, 0)
    echoIn.connect(hall).connect(squeeze)

    const voices = (n: number, out: Bus, spatial: boolean) =>
      new VoicePool(Array.from({ length: n }, () =>
        new Voice({ ctx, noise: pink, out: this.buses[out], echo: echoIn, panning: spatial ? panning : null, random })))
    // Seventeen in all. Separate pools, so that nobody's footsteps can ever drown out the ones that matter.
    this.own = voices(2, 'own', false)
    this.chest = voices(1, 'heart', false)
    this.sting = voices(3, 'sting', false)
    this.shriek = new Shriek(ctx, this.buses.sting, echoIn)
    this.beast = voices(3, 'entity', true)
    // Two sounds for each of two catches at once. Not on the sting's bus: nothing makes way for these.
    this.far = voices(4, 'entity', true)
    this.farShriek = new Shriek(ctx, this.buses.entity, echoIn, panning)
    this.around = voices(4, 'others', true)

    const parts = { ctx, pink, brown, random }
    this.ambience = new Ambience(parts, this.buses.ambience)
    this.buzz = new Buzz(parts, this.buses.buzz)
    this.breath = new Breath(parts, this.buses.entity, echoIn, panning, small ? 92 : 47)

    const { listener } = ctx
    // Firefox has only the old methods.
    this.ear = listener.positionX
      ? [new Glide(listener.positionX, 0), new Glide(listener.positionY, EYE_STAND), new Glide(listener.positionZ, 0),
        new Glide(listener.forwardX, 0), new Glide(listener.forwardZ, -1)]
      : null
  }

  /** Call from a click or a tap: until then browsers allow no sound. */
  async resume(): Promise<void> {
    const ctx = this.ctx as AudioContext
    if (ctx.state === 'running') return
    // Refused without a gesture; the next one tries again.
    await ctx.resume().catch(() => {})
  }

  /** Fades everything out, or back in. */
  setSilent(silent: boolean, fadeS: number): void {
    this.silent = silent
    this.master.to(silent ? 0 : this.volume, this.ctx.currentTime, fadeS / 4)
  }

  /** 0..1. */
  setVolume(volume: number): void {
    this.volume = volume
    if (!this.silent) this.master.to(volume, this.ctx.currentTime, VOLUME_FADE_S)
  }

  /** Drops whatever is still sounding, so that it does not go on after a pause. */
  stopVoices(): void {
    const now = this.ctx.currentTime
    for (const pool of [this.own, this.chest, this.sting, this.beast, this.around, this.far]) pool.stop(now)
    this.shriek.stop(now)
    this.farShriek.stop(now)
  }

  /** Simulation space; `yaw` in radians. */
  setListener(pos: Vec2, yaw: number): void {
    this.at.x = pos.x
    this.at.z = pos.z
    if (this.ctx.state !== 'running') return
    toScene(this.at, EYE_STAND, this.spot)
    // The mapping is linear, so it carries directions as well as places.
    this.stray.x = Math.sin(yaw)
    this.stray.z = Math.cos(yaw)
    toScene(this.stray, 0, this.ahead)
    const { spot, ahead, ear } = this
    if (!ear) {
      this.ctx.listener.setPosition(spot.x, spot.y, spot.z)
      this.ctx.listener.setOrientation(ahead.x, 0, ahead.z, 0, 1, 0)
      return
    }
    const now = this.ctx.currentTime
    ear[0]!.to(spot.x, now, 0.015)
    ear[1]!.to(spot.y, now, 0.015)
    ear[2]!.to(spot.z, now, 0.015)
    ear[3]!.to(ahead.x, now, 0.015)
    ear[4]!.to(ahead.z, now, 0.015)
  }

  /** Once per frame, after `setListener`. */
  update(dtMs: number, view: AudioView): void {
    if (this.ctx.state !== 'running') return
    const now = this.ctx.currentTime
    if (!this.silent) this.master.to(this.volume, now, 0.3)
    const hushed = now < this.hushUntil
    this.world.to(hushed ? HUSH_LEVEL : 1, now, hushed ? HUSH_TAU : 0.8)
    this.echo.to(hushed ? 0.2 : 0.5, now, 0.3)
    this.ambience.update(now, view.lightStage)

    this.updateSteps(dtMs, view)
    this.updateEntity(dtMs, view)
    this.updateStray(dtMs, view.lightStage)
  }

  /** `at` is where it happens; without one it is in the player's own hands or head. `into` seconds of it are over already. */
  oneShot(kind: OneShot, at?: Vec2, into = 0): void {
    if (kind === 'catchOver') this.hushUntil = 0
    if (this.ctx.state !== 'running') return
    const now = this.ctx.currentTime
    switch (kind) {
      case 'breaker':
        this.playAt(this.around, S.BREAKER, at ?? this.at, 1.6, 45, 1.3)
        break
      case 'countdown':
        this.play(this.sting, S.COUNTDOWN, 0.6)
        break
      case 'shutter':
        for (const part of [S.RATTLE, S.MOTOR, S.CLANG]) {
          if (at) this.playAt(this.around, part, at, 0.9, 60, 1.6)
          else this.play(this.sting, part, 0.5)
        }
        break
      case 'lightsFail':
        this.playAt(this.around, S.BREAKER, at ?? this.somewhere(18, 22), 1.6, 70, 2.5)
        this.play(this.sting, S.DIE_DOWN, 0.8)
        break
      case 'catchSting':
      case 'catchStingSoft': {
        this.soft = kind === 'catchStingSoft'
        const level = this.soft ? SOFT_LEVEL : 1
        this.stopVoices()
        this.hushUntil = now + HUSH_S
        this.world.to(HUSH_LEVEL, now, HUSH_TAU)
        this.play(this.sting, S.CATCH_HIT, level, this.small ? 1.7 : 1)
        this.shriek.play(now + HANDOVER_S, level)
        break
      }
      case 'catchRest': {
        const level = this.soft ? SOFT_LEVEL : 1
        // All of it at once, on the audio clock: no frame can hold it up any more.
        this.hushUntil = now + HUSH_S - into
        this.play(this.sting, this.soft ? S.CATCH_CRACK_SOFT : S.CATCH_CRACK, level, 1, into)
        this.play(this.sting, S.CATCH_HEART, level, this.small ? 1.7 : 1, into)
        break
      }
      case 'catchOver':
        this.shriek.stop(now)
        this.sting.stop(now)
        break
      case 'catchFar':
      case 'catchFarSoft':
        this.playFar(at!, now, kind === 'catchFarSoft')
        break
      case 'catchFarOver':
        this.far.stop(now)
        this.farShriek.stop(now)
        break
      case 'grab':
      case 'grabSoft':
        this.playNear(this.sting, S.GRAB, kind === 'grab' ? 0.9 : CALM_LEVEL, at)
        break
      case 'strain':
      case 'strainSoft':
        this.play(this.own, S.STRAIN, (kind === 'strain' ? 0.55 : CALM_LEVEL * 0.6) * this.vary(0.15), this.vary(0.12))
        break
      case 'shove':
      case 'shoveSoft':
        this.playNear(this.sting, S.SHOVE, kind === 'shove' ? 0.95 : CALM_LEVEL, at)
        break
      case 'escaped':
        this.play(this.sting, S.ESCAPED_DOOR, 0.7)
        this.play(this.sting, S.ESCAPED_AIR, 1)
        break
    }
  }

  /** In the player's own hands, or else where it happened. */
  private playNear(pool: VoicePool, r: S.Recipe, level: number, at?: Vec2): void {
    if (at) this.playAt(this.far, r, at, level, WARNING_REACH, MOUTH)
    else this.play(pool, r, level, this.small ? 1.3 : 1)
  }

  private playFar(at: Vec2, now: number, soft: boolean): void {
    const d = this.distance(at)
    if (d > FAR_REACH) return
    // Never louder than one's own would be.
    const level = ((soft ? SOFT_LEVEL : FAR_LEVEL) * (1 - d / FAR_REACH)) / (1 + d / 16)
    const hz = d <= FAR_CLEAR ? OPEN_HZ : Math.max(2600 - 60 * (d - FAR_CLEAR), 900)
    toScene(at, MOUTH, this.spot)
    for (const r of [S.CATCH_HIT, soft ? S.CATCH_CRACK_SOFT : S.CATCH_CRACK]) {
      if (this.far.play(r, now, level, hz, this.small && r === S.CATCH_HIT ? 1.7 : 1, this.spot)) this.count(r)
    }
    this.farShriek.play(now + HANDOVER_S, level, this.spot, hz)
  }

  private updateSteps(dtMs: number, { me, others }: AudioView): void {
    if (this.ownStride.due(dtMs, me?.moving ? footstepIntervalMs(paceOf(me)) : 0)) {
      this.play(this.own, S.STEP, STEP_LEVEL[paceOf(me!)] * this.vary(0.12), this.vary(0.1))
    }
    for (let i = 0; i < this.otherStrides.length; i++) {
      const w = others[i]
      const pace = w?.moving ? paceOf(w) : null
      if (!this.otherStrides[i]!.due(dtMs, pace ? footstepIntervalMs(pace) : 0)) continue
      // Everybody walks a little differently.
      this.playAt(this.around, S.STEP, w!.pos, OTHER_STEP_LEVEL[pace!] * this.vary(0.12), PLAYER_REACH, FLOOR, (0.88 + 0.08 * i) * this.vary(0.06))
    }
  }

  private updateEntity(dtMs: number, { me, entity, lightStage, soft = false }: AudioView): void {
    const now = this.ctx.currentTime
    const d = entity ? this.distance(entity.pos) : null
    const { threat } = this
    threatMix(d, threat)
    // The lights stutter near it even while it sleeps, and the buzz is theirs.
    this.buzz.update(now, threat.buzz, TUBES[lightStage] ?? TUBES[2]!)

    const awake = entity !== null && entity.state !== ENTITY_DORMANT
    const beating = awake && me !== null && threat.heartbeat > 0
    if (this.pulse.due(dtMs, beating ? 60_000 / heartBpm(d!) : 0)) {
      this.play(this.chest, S.HEART, threat.heartbeat * (entity!.hunting ? 1 : 0.6), this.small ? 1.7 : 1)
    }

    const feeding = awake && entity.state === ENTITY_FEEDING
    const hunting = awake && entity.state === ENTITY_HUNT
    const winded = awake && entity.state === ENTITY_WINDED
    const holding = awake && entity.state === ENTITY_HOLDING
    const near = awake ? heard(d!, ENTITY_REACH) : 0
    if (entity) toScene(entity.pos, MOUTH, this.spot)
    this.breath.update(now, hunting ? 0.75 * near : winded || holding ? 0.4 * near : feeding ? 0.22 * near : 0, threat.lowpassHz + 200, this.spot)

    if (this.beastStride.due(dtMs, awake && entity.moving ? entityStepMs(entity.state) : 0)) {
      this.leftFoot = !this.leftFoot
      const level = near * (hunting ? 1.15 : 1) * this.vary(0.1)
      const pitch = (this.small ? 1.7 : 1) * (this.leftFoot ? 1 : 0.9)
      this.playMuffled(this.beast, S.TREAD, entity!.pos, level, pitch)
      if (this.leftFoot) this.playMuffled(this.beast, S.DRAG, entity!.pos, level, this.vary(0.15))
    }

    // What it has begun, and what it can no longer do: the player goes by these.
    const calm = soft ? CALM_LEVEL : 1
    if (hunting && this.was !== ENTITY_HUNT) this.playAt(this.beast, S.CHARGE, entity.pos, 1.5 * calm, WARNING_REACH, MOUTH, this.small ? 1.5 : 1)
    if (winded && this.was === ENTITY_HUNT) this.playAt(this.beast, S.SPENT, entity.pos, 1.3 * calm, WARNING_REACH, MOUTH, this.small ? 1.4 : 1)
    this.was = entity?.state ?? null
    if (this.gasps.due(dtMs, winded ? WHEEZE_MS : 0)) this.playAt(this.beast, S.WHEEZE, entity!.pos, 0.9 * calm, ENTITY_REACH, MOUTH, this.vary(0.08))

    if (this.meal.due(dtMs, feeding ? this.mealGap : 0)) {
      this.mealGap = 170 + 330 * this.random()
      this.playMuffled(this.beast, this.random() < 0.7 ? S.WET : S.GULP, entity!.pos, near, this.vary(0.25))
    }
  }

  /** Now and then the building itself. Quieter as its power goes. */
  private updateStray(dtMs: number, lightStage: number): void {
    this.strayIn -= dtMs / 1000
    if (this.strayIn > 0) return
    this.strayIn = this.nextStray()
    const announcement = lightStage === 0 && this.random() < 0.35
    this.playAt(this.around, announcement ? S.PA_CRACKLE : S.TICK, this.somewhere(12, 24), announcement ? 0.5 : 0.6, 45, 3, this.vary(0.2))
  }

  private play(pool: VoicePool, r: S.Recipe, level: number, pitch = 1, into = 0): void {
    if (pool.play(r, this.ctx.currentTime, level, OPEN_HZ, pitch, null, into)) this.count(r)
  }

  private playAt(pool: VoicePool, r: S.Recipe, at: Vec2, level: number, reach: number, height: number, pitch = 1): void {
    const d = this.distance(at)
    toScene(at, height, this.spot)
    if (pool.play(r, this.ctx.currentTime, level * heard(d, reach), airLowpassHz(d), pitch, this.spot)) this.count(r)
  }

  /** The entity's own sounds lose their edge much sooner: far off there is only the weight of it. */
  private playMuffled(pool: VoicePool, r: S.Recipe, at: Vec2, level: number, pitch: number): void {
    toScene(at, FLOOR, this.spot)
    const floorHz = this.small ? 250 : 0
    if (pool.play(r, this.ctx.currentTime, level, this.threat.lowpassHz + floorHz, pitch, this.spot)) this.count(r)
  }

  private count(r: S.Recipe): void {
    this.played.set(r, (this.played.get(r) ?? 0) + 1)
  }

  private distance(p: Vec2): number {
    return Math.hypot(p.x - this.at.x, p.z - this.at.z)
  }

  private somewhere(from: number, to: number): Vec2 {
    const a = 2 * Math.PI * this.random()
    const d = from + (to - from) * this.random()
    this.stray.x = this.at.x + d * Math.sin(a)
    this.stray.z = this.at.z + d * Math.cos(a)
    return this.stray
  }

  private nextStray(): number {
    return STRAY_MIN + (STRAY_MAX - STRAY_MIN) * this.random()
  }

  /** Around 1, by up to ±`by`. */
  private vary(by: number): number {
    return 1 + by * (2 * this.random() - 1)
  }
}
