/** `window.__voice`: how voice is doing, to read and nothing more. */
import type { VoiceChat } from './voiceChat'

const round = (v: number) => Math.round(v * 10_000) / 10_000

/** Returns what takes it away again. */
export function exposeVoice(chat: VoiceChat): () => void {
  const peers = () =>
    Array.from(chat.mesh?.peers ?? [], ([id, { link }]) => {
      const heard = chat.heard.get(id)
      const { mix, speaker } = heard ?? {}
      return {
        id,
        state: link?.state ?? 'waiting',
        /** Loudness (RMS, 0..1) of what arrives and of what is left for the ear: now, and the most in the last 2 s. */
        level: round(speaker?.sent.level ?? 0),
        peak: round(speaker?.sent.peak ?? 0),
        heard: round(speaker?.heard.level ?? 0),
        heardPeak: round(speaker?.heard.peak ?? 0),
        metres: round(heard?.metres ?? 0),
        gain: round(mix?.gain ?? 0),
        pan: round(mix?.pan ?? 0),
        muffled: heard ? !heard.clear : false,
      }
    })
  const view = Object.freeze({
    get me() { return chat.id },
    get mic() { return chat.mic },
    get peers() { return peers() },
  })
  Object.defineProperty(window, '__voice', { value: view, configurable: true })
  return () => {
    delete (window as { __voice?: unknown }).__voice
  }
}
