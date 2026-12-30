/**
 * Voices that are built once and never stop: each hisses and hums behind closed gains, and a sound is those gains
 * opening for a moment. So playing one creates no nodes.
 */
import type { Vector3 } from 'three/webgpu'
import { lengthOf, type Layer, type Recipe } from './sounds'

/** Moves a parameter smoothly, and only when it has somewhere to go. */
export class Glide {
  constructor(private readonly param: AudioParam, private target: number) {
    param.value = target
  }

  to(value: number, now: number, seconds: number): void {
    if (value === this.target || (value !== 0 && Math.abs(value - this.target) < 0.001 * Math.abs(this.target))) return
    this.target = value
    this.param.setTargetAtTime(value, now, seconds)
  }
}

/** A chain of nodes is silenced for this long before it changes its tune. */
export const HANDOVER_S = 0.012
const CLOSE_TAU = 0.003

export interface VoiceParts {
  ctx: BaseAudioContext
  noise: AudioBuffer
  out: AudioNode
  /** Where the building's echo is made. */
  echo: AudioNode
  /** Null for sounds inside the player's own head or hands. */
  panning: PanningModelType | null
  random: () => number
}

export class Voice {
  private readonly hiss: GainNode
  private readonly band: BiquadFilterNode
  private readonly tone: GainNode
  private readonly osc: OscillatorNode
  private readonly muffle: BiquadFilterNode
  private readonly send: GainNode
  private readonly panner: PannerNode | null
  private level = 0
  private startsAt = 0
  private endsAt = 0

  constructor({ ctx, noise, out, echo, panning, random }: VoiceParts) {
    const source = ctx.createBufferSource()
    source.buffer = noise
    source.loop = true
    this.band = ctx.createBiquadFilter()
    this.band.type = 'bandpass'
    this.hiss = ctx.createGain()
    this.osc = ctx.createOscillator()
    this.tone = ctx.createGain()
    this.muffle = ctx.createBiquadFilter()
    this.muffle.type = 'lowpass'
    this.muffle.Q.value = 0
    this.send = ctx.createGain()
    this.hiss.gain.value = this.tone.gain.value = this.send.gain.value = 0

    source.connect(this.band).connect(this.hiss).connect(this.muffle)
    this.osc.connect(this.tone).connect(this.muffle)
    this.panner = panning && createPanner(ctx, panning)
    if (this.panner) this.muffle.connect(this.panner).connect(out)
    else this.muffle.connect(out)
    this.muffle.connect(this.send).connect(echo)
    source.start(0, random() * noise.duration)
    this.osc.start()
  }

  /** How much would be missed if this voice were taken now. */
  loudness(now: number): number {
    if (now >= this.endsAt) return 0
    return this.level * Math.min((this.endsAt - now) / (this.endsAt - this.startsAt), 1)
  }

  /** From `into` seconds into the recipe: beats before that are left out. */
  play(r: Recipe, now: number, level: number, muffleHz: number, pitch: number, at: Vector3 | null, into = 0): void {
    const t = now + HANDOVER_S
    this.level = level
    this.startsAt = now
    this.endsAt = t + lengthOf(r) - into
    this.close(now)
    if (this.osc.type !== r.wave) this.osc.type = r.wave
    aim(this.muffle.frequency, muffleHz, t)
    aim(this.band.Q, r.q, t)
    aim(this.send.gain, r.send, t)
    if (this.panner && at) {
      aim(this.panner.positionX, at.x, t)
      aim(this.panner.positionY, at.y, t)
      aim(this.panner.positionZ, at.z, t)
    }
    for (let i = 0; i < r.beats.length; i++) {
      const [beat, loud, high] = r.beats[i]!
      const after = beat - into
      if (after < 0) continue
      if (r.noise) shape(this.hiss.gain, this.band.frequency, r.noise, t + after, level * loud, pitch * high)
      if (r.tone) shape(this.tone.gain, this.osc.frequency, r.tone, t + after, level * loud, pitch * high)
    }
  }

  stop(now: number): void {
    this.endsAt = 0
    this.close(now)
  }

  private close(now: number): void {
    for (const p of [this.hiss.gain, this.tone.gain, this.band.frequency, this.osc.frequency]) p.cancelScheduledValues(now)
    this.hiss.gain.setTargetAtTime(0, now, CLOSE_TAU)
    this.tone.gain.setTargetAtTime(0, now, CLOSE_TAU)
  }
}

/** Direction only: how loud and how dull distance makes a sound is decided in `mix.ts`. */
export function createPanner(ctx: BaseAudioContext, model: PanningModelType): PannerNode {
  const panner = ctx.createPanner()
  panner.panningModel = model
  panner.rolloffFactor = 0
  return panner
}

/** Sets a parameter while nothing can be heard of it. */
function aim(param: AudioParam, value: number, t: number): void {
  param.cancelScheduledValues(t - HANDOVER_S)
  param.setTargetAtTime(value, t - HANDOVER_S / 2, 0.001)
}

/** Rises at least this long are swells: slow at first and steepest at the end, in steps too soft to hear. */
const SWELL_FROM = 0.5
const SWELL_STAIRS = 10

/** Every change starts from wherever the parameter then is, so nothing can click. */
function shape(gain: AudioParam, freq: AudioParam, l: Layer, t: number, level: number, pitch: number): void {
  freq.setTargetAtTime(l.hz * pitch, Math.max(t - 0.004, 0), 0.0008)
  freq.setTargetAtTime(l.to * pitch, t, l.glide)
  if (l.attack < SWELL_FROM) gain.setTargetAtTime(l.level * level, t, l.attack / 3)
  else {
    for (let k = 1; k <= SWELL_STAIRS; k++) {
      const share = (k / SWELL_STAIRS) ** 3
      gain.setTargetAtTime(l.level * level * share, t + ((k - 1) / SWELL_STAIRS) * l.attack, l.attack / SWELL_STAIRS / 2)
    }
  }
  gain.setTargetAtTime(0, t + l.attack + l.hold, l.decay / 5)
}

/** A few voices for one kind of sound. When all are busy the quietest gives way, unless the new sound is quieter still. */
export class VoicePool<V extends Pick<Voice, 'loudness' | 'play' | 'stop'> = Voice> {
  constructor(private readonly voices: readonly V[]) {}

  play(r: Recipe, now: number, level: number, muffleHz: number, pitch = 1, at: Vector3 | null = null, into = 0): boolean {
    let pick = this.voices[0]!
    let least = Infinity
    for (let i = 0; i < this.voices.length; i++) {
      const loudness = this.voices[i]!.loudness(now)
      if (loudness >= least) continue
      least = loudness
      pick = this.voices[i]!
    }
    if (level <= least) return false
    pick.play(r, now, level, muffleHz, pitch, at, into)
    return true
  }

  stop(now: number): void {
    for (let i = 0; i < this.voices.length; i++) this.voices[i]!.stop(now)
  }
}
