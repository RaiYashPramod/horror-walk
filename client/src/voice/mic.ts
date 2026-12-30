/** Where the player's own voice comes from: the microphone, or for `?voice=tone` a beep that needs nobody's leave. */
export interface Source { readonly stream: MediaStream; close(): void }

const release = (stream: MediaStream) => {
  for (const track of stream.getTracks()) track.stop()
}

/** Asks the browser, and the browser perhaps the player. Rejects with a `DOMException`, or without a secure page. */
export async function openMic(): Promise<Source> {
  // Browsers have no `mediaDevices` on plain HTTP, whatever the types say.
  const devices = navigator.mediaDevices as MediaDevices | undefined
  if (!devices) throw new DOMException('no secure connection', 'SecurityError')
  const stream = await devices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
  return { stream, close: () => release(stream) }
}

/** The browser's word on the microphone: 'prompt', 'granted' or 'denied', or why there is none. */
export interface MicPermission { readonly state: string; mayPrompt(): boolean }

/**
 * Whether opening the microphone may put a question to the player. Until the browser has said, and where it cannot say, it
 * may. One that was refused for good is refused without a question.
 */
export function watchPrompt(): MicPermission {
  if (!(navigator.mediaDevices as MediaDevices | undefined)) return { state: 'no microphone here', mayPrompt: () => false }
  let without = 'not said yet'
  let status: PermissionStatus | null = null
  void (async () => {
    try {
      status = await navigator.permissions.query({ name: 'microphone' as PermissionName })
    } catch {
      // Not every browser knows of this one.
      without = 'cannot say'
    }
  })()
  return {
    get state() {
      return status?.state ?? without
    },
    mayPrompt: () => status === null || status.state === 'prompt',
  }
}

/** C, E, G and B above middle C, low enough to come through a wall. */
const PITCHES = [262, 330, 392, 494]
const TONE_LEVEL = 0.25

/** Half a second of tone, half a second of nothing. Has a context of its own, so that a page out of sight still sounds. */
export async function openTone(id: number): Promise<Source> {
  const ctx = new AudioContext()
  const tone = ctx.createOscillator()
  tone.frequency.value = PITCHES[id % PITCHES.length]!
  // A square wave of ±1/2 around 1/2.
  const pulse = ctx.createOscillator()
  pulse.type = 'square'
  pulse.frequency.value = 1
  const depth = ctx.createGain()
  const level = ctx.createGain()
  depth.gain.value = level.gain.value = TONE_LEVEL / 2
  const out = ctx.createMediaStreamDestination()
  pulse.connect(depth).connect(level.gain)
  tone.connect(level).connect(out)
  tone.start()
  pulse.start()
  void ctx.resume().catch(() => {})
  return {
    stream: out.stream,
    close: () => {
      release(out.stream)
      void ctx.close().catch(() => {})
    },
  }
}

/** Why there is no microphone, in a few words. */
export function whyNoMic(e: unknown): string {
  const name = e instanceof Error || e instanceof DOMException ? e.name : ''
  if (name === 'SecurityError') return 'The mic needs a secure connection (HTTPS).'
  if (name === 'NotAllowedError') return 'Mic blocked. Switch off and on to retry.'
  return 'No mic found. Switch off and on to retry.'
}
