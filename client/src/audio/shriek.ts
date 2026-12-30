/** What it screams when it has somebody. A voice of its own, built with the rest of the sound and silent until then. */
import type { Vector3 } from 'three/webgpu'
import { raspCurve } from './buffers'
import { createPanner } from './voice'

/** Seconds. */
const RISE = 0.004
const HOLD = 0.5
const FALL = 0.2
/** A throat: where a scream is loudest, how sharply, and how much of each. */
const FORMANTS = [[1250, 2.2, 1], [2700, 3, 1.1], [4300, 4, 0.5]] as const
const FROM_HZ = 900
const TO_HZ = 2400
const TREMBLE_HZ = 17

export class Shriek {
  private readonly pitches: { param: AudioParam; ratio: number }[] = []
  private readonly depth: AudioParam
  private readonly level: AudioParam
  private readonly place: { muffle: AudioParam; panner: PannerNode } | null = null

  /** With `panning`, it comes from a place, and through whatever is in between. */
  constructor(ctx: BaseAudioContext, out: AudioNode, echo: AudioNode, panning: PanningModelType | null = null) {
    const gain = ctx.createGain()
    this.level = gain.gain
    this.level.value = 0
    const rasp = ctx.createWaveShaper()
    rasp.curve = raspCurve()
    const tremble = ctx.createOscillator()
    tremble.frequency.value = TREMBLE_HZ
    const depth = ctx.createGain()
    this.depth = depth.gain
    this.depth.value = 0
    tremble.connect(depth)
    tremble.start()
    // Far enough apart to grate.
    for (const ratio of [1, 1.043]) {
      const osc = ctx.createOscillator()
      osc.type = 'sawtooth'
      osc.frequency.value = FROM_HZ * ratio
      depth.connect(osc.frequency)
      osc.connect(rasp)
      osc.start()
      this.pitches.push({ param: osc.frequency, ratio })
    }
    for (const [hz, q, loud] of FORMANTS) {
      const band = ctx.createBiquadFilter()
      band.type = 'bandpass'
      band.frequency.value = hz
      band.Q.value = q
      const share = ctx.createGain()
      share.gain.value = loud
      rasp.connect(band).connect(share).connect(gain)
    }
    let tail: AudioNode = gain
    const send = ctx.createGain()
    send.gain.value = 0.35
    if (panning) {
      const muffle = ctx.createBiquadFilter()
      muffle.type = 'lowpass'
      muffle.Q.value = 0
      const panner = createPanner(ctx, panning)
      this.place = { muffle: muffle.frequency, panner }
      tail = gain.connect(muffle)
      tail.connect(panner).connect(out)
      // Down a corridor, what comes back is much of it.
      send.gain.value = 0.8
    } else tail.connect(out)
    tail.connect(send).connect(echo)
  }

  /** `from` and `muffleHz` are only for one that has a place. */
  play(at: number, level: number, from?: Vector3, muffleHz = 0): void {
    this.clear(at)
    if (this.place && from) {
      const { muffle, panner } = this.place
      muffle.setTargetAtTime(muffleHz, at, 0.0005)
      panner.positionX.setTargetAtTime(from.x, at, 0.0005)
      panner.positionY.setTargetAtTime(from.y, at, 0.0005)
      panner.positionZ.setTargetAtTime(from.z, at, 0.0005)
    }
    for (const { param, ratio } of this.pitches) {
      param.setTargetAtTime(FROM_HZ * ratio, at, 0.0005)
      param.setTargetAtTime(TO_HZ * ratio, at + 0.01, 0.09)
      // It breaks at the end.
      param.setTargetAtTime(0.62 * TO_HZ * ratio, at + HOLD, 0.1)
    }
    this.depth.setTargetAtTime(170, at, 0.05)
    this.level.setTargetAtTime(level, at, RISE / 3)
    this.level.setTargetAtTime(0, at + RISE + HOLD, FALL / 5)
  }

  stop(now: number): void {
    this.clear(now)
    this.level.setTargetAtTime(0, now, 0.003)
  }

  private clear(from: number): void {
    for (const { param } of this.pitches) param.cancelScheduledValues(from)
    this.depth.cancelScheduledValues(from)
    this.level.cancelScheduledValues(from)
  }
}
