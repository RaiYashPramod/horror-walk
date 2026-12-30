/** The sounds that never stop: their nodes run all the time and only their levels move. */
import type { Vector3 } from 'three/webgpu'
import { raspCurve } from './buffers'
import { createPanner, Glide } from './voice'

export interface BedParts {
  ctx: BaseAudioContext
  pink: AudioBuffer
  brown: AudioBuffer
  random: () => number
}

/** Seconds in which its air follows the building's power. */
const AIR_TAU = 0.6
/** How much of the building is still humming in each light stage. */
const STAGE_LEVEL = [1, 0.55, 0.28]

function loop({ ctx, random }: BedParts, buffer: AudioBuffer): AudioBufferSourceNode {
  const source = ctx.createBufferSource()
  source.buffer = buffer
  source.loop = true
  source.start(0, random() * buffer.duration)
  return source
}

function filter(ctx: BaseAudioContext, type: BiquadFilterType, hz: number, q = 0.7): BiquadFilterNode {
  const node = ctx.createBiquadFilter()
  node.type = type
  node.frequency.value = hz
  node.Q.value = q
  return node
}

function gain(ctx: BaseAudioContext, value: number): GainNode {
  const node = ctx.createGain()
  node.gain.value = value
  return node
}

function oscillator(ctx: BaseAudioContext, type: OscillatorType, hz: number): OscillatorNode {
  const node = ctx.createOscillator()
  node.type = type
  node.frequency.value = hz
  node.start()
  return node
}

/** Makes `param` wander by ±`depth` around its value. */
function sway(ctx: BaseAudioContext, param: AudioParam, hz: number, depth: number): void {
  oscillator(ctx, 'sine', hz).connect(gain(ctx, depth)).connect(param)
}

/** The dead air of the mall. */
export class Ambience {
  private readonly level: Glide

  constructor(parts: BedParts, out: AudioNode) {
    const { ctx, pink, brown } = parts
    const indoors = gain(ctx, 0)
    loop(parts, brown).connect(filter(ctx, 'lowpass', 85)).connect(gain(ctx, 0.017)).connect(indoors)
    const air = gain(ctx, 0.007)
    sway(ctx, air.gain, 0.061, 0.0035)
    loop(parts, pink).connect(filter(ctx, 'bandpass', 420, 0.6)).connect(air).connect(indoors)
    indoors.connect(out)
    this.level = new Glide(indoors.gain, 0)
  }

  update(now: number, lightStage: number): void {
    this.level.to(STAGE_LEVEL[lightStage] ?? STAGE_LEVEL[2]!, now, AIR_TAU)
  }
}

/** Quicker than the tubes themselves, whose light may not flutter like this. */
const FLUTTER_S = 0.05

/** Failing ballasts overhead. */
export class Buzz {
  private readonly level: Glide
  private readonly strain: Glide
  private readonly flutter: Glide
  private readonly random: () => number
  private flutterAt = 0

  constructor(parts: BedParts, out: AudioNode) {
    const { ctx, pink } = parts
    this.random = parts.random
    const drive = gain(ctx, 0.1)
    oscillator(ctx, 'sawtooth', 100).connect(drive)
    oscillator(ctx, 'sawtooth', 200.7).connect(gain(ctx, 0.5)).connect(drive)
    loop(parts, pink).connect(filter(ctx, 'highpass', 1500)).connect(gain(ctx, 0.5)).connect(drive)
    const rasp = ctx.createWaveShaper()
    rasp.curve = raspCurve()
    const flutter = gain(ctx, 1)
    const level = gain(ctx, 0)
    // Thin tin boxes: no body below, a sharp edge above.
    drive.connect(rasp).connect(filter(ctx, 'highpass', 180)).connect(filter(ctx, 'peaking', 2300, 1.5)).connect(flutter).connect(level).connect(out)
    this.strain = new Glide(drive.gain, 0.1)
    this.flutter = new Glide(flutter.gain, 1)
    this.level = new Glide(level.gain, 0)
  }

  /** `threat` 0..1: louder, harsher and less steady. `tubes` 0..1 is how many still work. */
  update(now: number, threat: number, tubes: number): void {
    this.level.to(0.11 * threat * tubes, now, 0.15)
    this.strain.to(0.1 + 0.9 * threat, now, 0.15)
    if (now < this.flutterAt) return
    this.flutterAt = now + FLUTTER_S
    this.flutter.to(this.random() < 0.4 * threat ? 0.45 : 1, now, 0.004)
  }
}

/** What comes out of it while it hunts, and, lower, while it feeds. */
export class Breath {
  private readonly level: Glide
  private readonly muffle: Glide
  private readonly x: Glide
  private readonly y: Glide
  private readonly z: Glide

  constructor(parts: BedParts, out: AudioNode, echo: AudioNode, panning: PanningModelType, deepest: number) {
    const { ctx, pink } = parts
    const body = gain(ctx, 0)
    // In and out, a little too fast.
    const breath = gain(ctx, 0.55)
    sway(ctx, breath.gain, 0.62, 0.42)
    const throat = filter(ctx, 'bandpass', 480, 1.6)
    sway(ctx, throat.frequency, 0.62, 190)
    loop(parts, pink).connect(throat).connect(breath).connect(body)
    // Two low notes beating against each other, broken up at the rate of a growl.
    const growl = gain(ctx, 0.16)
    sway(ctx, growl.gain, 23, 0.1)
    const chest = filter(ctx, 'lowpass', 340)
    oscillator(ctx, 'sawtooth', deepest).connect(chest)
    oscillator(ctx, 'sawtooth', deepest * 1.063).connect(chest)
    chest.connect(growl).connect(body)

    const muffle = filter(ctx, 'lowpass', 400, 0)
    const panner = createPanner(ctx, panning)
    body.connect(muffle).connect(panner).connect(out)
    muffle.connect(gain(ctx, 0.35)).connect(echo)
    this.level = new Glide(body.gain, 0)
    this.muffle = new Glide(muffle.frequency, 400)
    this.x = new Glide(panner.positionX, 0)
    this.y = new Glide(panner.positionY, 0)
    this.z = new Glide(panner.positionZ, 0)
  }

  /** Follows its mouth. `level` 0 leaves it where it was last heard. */
  update(now: number, level: number, muffleHz: number, mouth: Vector3): void {
    this.level.to(level, now, level > 0 ? 0.35 : 0.2)
    if (level === 0) return
    this.muffle.to(muffleHz, now, 0.1)
    this.x.to(mouth.x, now, 0.03)
    this.y.to(mouth.y, now, 0.03)
    this.z.to(mouth.z, now, 0.03)
  }
}
