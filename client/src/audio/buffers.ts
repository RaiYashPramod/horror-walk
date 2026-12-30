/** Noise, echo and distortion, computed once when the sound starts. */

const SEAM_S = 0.05

/** Loops without a click. `brown` is mostly rumble, `pink` is even across the octaves. Peaks at about ±1. */
export function noiseBuffer(ctx: BaseAudioContext, colour: 'pink' | 'brown', seconds: number, random: () => number): AudioBuffer {
  const { sampleRate } = ctx
  const n = Math.round(seconds * sampleRate)
  const seam = Math.round(SEAM_S * sampleRate)
  const raw = new Float32Array(n + seam)
  let [a, b, c, peak] = [0, 0, 0, 0]
  for (let i = 0; i < raw.length; i++) {
    const white = random() * 2 - 1
    if (colour === 'brown') {
      // Leaks, so that it does not wander off.
      a = a * 0.998 + white * 0.05
      raw[i] = a
    } else {
      // Paul Kellet's economical filter.
      a = 0.99765 * a + white * 0.099046
      b = 0.963 * b + white * 0.2965164
      c = 0.57 * c + white * 1.0526913
      raw[i] = a + b + c + white * 0.1848
    }
    peak = Math.max(peak, Math.abs(raw[i]!))
  }
  const buffer = ctx.createBuffer(1, n, sampleRate)
  const out = buffer.getChannelData(0)
  for (let i = 0; i < n; i++) {
    // The start is blended in from what would have followed the end.
    const k = Math.min(i / seam, 1)
    const over = i < seam ? raw[n + i]! * Math.sqrt(1 - k) : 0
    out[i] = (raw[i]! * Math.sqrt(k) + over) / peak
  }
  return buffer
}

/** A big, hard, empty hall: a gap, then a tail that loses its treble first. */
export function hallImpulse(ctx: BaseAudioContext, seconds: number, random: () => number): AudioBuffer {
  const { sampleRate } = ctx
  const n = Math.round(seconds * sampleRate)
  const buffer = ctx.createBuffer(2, n, sampleRate)
  const gap = Math.round(0.022 * sampleRate)
  for (let ch = 0; ch < 2; ch++) {
    const out = buffer.getChannelData(ch)
    let low = 0
    for (let i = gap; i < n; i++) {
      const t = (i - gap) / (n - gap)
      low += (random() * 2 - 1 - low) * (0.04 + 0.5 * (1 - t) ** 4)
      out[i] = low * Math.exp(-6.9 * t) * (1 - t)
    }
  }
  return buffer
}

/** Straight up to `knee`, then bends, never passing `ceiling` however loud the input. */
export function limitCurve(knee = 0.7, ceiling = 0.97): Float32Array<ArrayBuffer> {
  // An odd count puts a point exactly on zero, so silence stays silence.
  return curve((x) => {
    const over = Math.abs(x) - knee
    return over <= 0 ? x : Math.sign(x) * (knee + (ceiling - knee) * Math.tanh(over / (ceiling - knee)))
  })
}

/** Lopsided, for the rasp of a choking ballast. */
export function raspCurve(): Float32Array<ArrayBuffer> {
  return curve((x) => Math.tanh(4 * x) * (x > 0 ? 0.6 : 1))
}

function curve(f: (x: number) => number): Float32Array<ArrayBuffer> {
  const n = 2049
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = f((2 * i) / (n - 1) - 1)
  return out
}
