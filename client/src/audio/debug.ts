/** `?audiodebug=1`, development only: meters on every bus, as `window.__audio`. */
import { BUSES, type AudioEngine } from './engine'
import { RECIPES } from './sounds'

export interface Reading { rms: number; peak: number }

/** Returns what takes the meters away again. */
export function exposeMeters(ctx: AudioContext, engine: AudioEngine): () => void {
  const meter = (node: AudioNode, channel?: number) => {
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 2048
    if (channel === undefined) node.connect(analyser)
    else {
      const split = ctx.createChannelSplitter(2)
      node.connect(split)
      split.connect(analyser, channel)
    }
    const wave = new Float32Array(analyser.fftSize)
    return (): Reading => {
      analyser.getFloatTimeDomainData(wave)
      let [sum, peak] = [0, 0]
      for (const v of wave) {
        sum += v * v
        peak = Math.max(peak, Math.abs(v))
      }
      return { rms: Math.sqrt(sum / wave.length), peak }
    }
  }
  const meters: Record<string, () => Reading> = {
    master: meter(engine.output), left: meter(engine.output, 0), right: meter(engine.output, 1),
  }
  for (const name of BUSES) meters[name] = meter(engine.buses[name])

  const read = () => Object.fromEntries(Object.entries(meters).map(([name, m]) => [name, m()]))
  const played = () => Object.fromEntries(Object.entries(RECIPES).map(([name, r]) => [name, engine.played.get(r) ?? 0]))
  Object.assign(window, { __audio: { ctx, engine, read, played } })
  return () => {
    delete (window as { __audio?: unknown }).__audio
  }
}
