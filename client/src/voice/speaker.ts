/** One other player's voice on its way to the ear: how loud, how dull and from which side, as `mix.ts` says. */
import { Glide } from '../audio/voice'
import { CLEAR_HZ, type VoiceMix } from './mix'

/** Seconds in which the changes settle: too slow to crackle, too fast to notice. */
const LEVEL_TAU = 0.06
const TURN_TAU = 0.03
const MUFFLE_TAU = 0.12
const SAMPLES = 1024
/** How many readings `peak` goes back: 2 s. */
const RECENT = 20

/** Loudness (RMS, 0..1) of what passes `node`. */
export class Meter {
  level = 0
  private readonly analyser: AnalyserNode
  private readonly wave = new Float32Array(SAMPLES)
  private readonly recent: number[] = []

  constructor(ctx: BaseAudioContext, node: AudioNode) {
    this.analyser = ctx.createAnalyser()
    this.analyser.fftSize = SAMPLES
    node.connect(this.analyser)
  }

  read(): number {
    this.analyser.getFloatTimeDomainData(this.wave)
    let sum = 0
    for (let i = 0; i < SAMPLES; i++) sum += this.wave[i]! ** 2
    this.level = Math.sqrt(sum / SAMPLES)
    this.recent.push(this.level)
    if (this.recent.length > RECENT) this.recent.shift()
    return this.level
  }

  /** The most of late. */
  get peak(): number {
    return Math.max(0, ...this.recent)
  }
}

export class Speaker {
  /** What arrives, and what is left of it for the ear. */
  readonly sent: Meter
  readonly heard: Meter
  private readonly source: MediaStreamAudioSourceNode
  private readonly pan: StereoPannerNode
  private readonly gain: Glide
  private readonly side: Glide
  private readonly muffle: Glide
  private readonly element = document.createElement('audio')

  constructor(private readonly ctx: BaseAudioContext, out: AudioNode, stream: MediaStream) {
    // Chromium leaves a stream from another machine silent in Web Audio unless an element plays it as well.
    this.element.muted = true
    this.element.srcObject = stream
    void this.element.play()?.catch(() => {})

    this.source = (ctx as AudioContext).createMediaStreamSource(stream)
    const lowpass = ctx.createBiquadFilter()
    lowpass.type = 'lowpass'
    lowpass.Q.value = 0
    const gain = ctx.createGain()
    this.pan = ctx.createStereoPanner()
    this.source.connect(lowpass).connect(gain).connect(this.pan).connect(out)
    // Nothing is heard until it is known from where.
    this.gain = new Glide(gain.gain, 0)
    this.side = new Glide(this.pan.pan, 0)
    this.muffle = new Glide(lowpass.frequency, CLEAR_HZ)
    this.sent = new Meter(ctx, this.source)
    this.heard = new Meter(ctx, gain)
  }

  set({ gain, pan, lowpassHz }: VoiceMix): void {
    const now = this.ctx.currentTime
    this.gain.to(gain, now, LEVEL_TAU)
    this.side.to(pan, now, TURN_TAU)
    this.muffle.to(lowpassHz, now, MUFFLE_TAU)
  }

  close(): void {
    this.source.disconnect()
    this.pan.disconnect()
    this.element.pause()
    this.element.srcObject = null
  }
}
