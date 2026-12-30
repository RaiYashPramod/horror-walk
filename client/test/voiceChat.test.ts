// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settings } from '../src/game/settings'
import { PHASE_LOBBY, PHASE_RESULTS, PHASE_ROUND } from '../src/game/state'
import { PF_ALIVE, PF_CAUGHT, type PlayerSnap } from '../src/net/codec'
import { setVoiceNote, voiceSwitch } from '../src/ui/switchRow'
import { iceServers, iceUrl } from '../src/voice/ice'
import { MUFFLED_HZ } from '../src/voice/mix'
import { encodeSignal } from '../src/voice/signal'
import { VoiceChat, type VoiceView } from '../src/voice/voiceChat'
import { FakeContext, type FakeNode } from './fakeAudio'
import { playerSnap } from './fakeNet'
import { FakePc, FakeStream } from './fakeRtc'

const THEM = 'fedcba9876543210'
let ctx: FakeContext
let voice: VoiceChat
let track: { enabled: boolean; muted?: boolean; stop: () => void; addEventListener: (type: string, cb: () => void) => void }
let ended: () => void
let pcs: FakePc[]
const getUserMedia = vi.fn()
const settle = (ms = 100) => vi.advanceTimersByTimeAsync(ms)
const debug = () => (window as unknown as { __voice: { me: number; mic: string; peers: Record<string, unknown>[] } }).__voice
const press = (target: EventTarget = window) => target.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV', bubbles: true }))
const note = () => document.querySelector('.voice-row small')!.textContent
const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}

const make = (tone = false) =>
  new VoiceChat({
    iceUrl: 'http://x/ice', tone,
    makePc: (config) => {
      const pc = new FakePc(config)
      pcs.push(pc)
      return pc as unknown as RTCPeerConnection
    },
  })
const enter = () => voice.start(ctx.asContext(), ctx.destination as unknown as AudioNode)
const greet = (me = 0, ids = [0, 1]) => {
  voice.receive({ t: 'welcome', ver: 2, playerId: me, tick: 0, tickHz: 30, snapHz: 15, phase: 0, seedLo: 0, flickerSeed: 0 })
  voice.receive({ t: 'roster', players: ids.map((id) => ({ id, name: String(id) })) })
}
/** Player 1 has voice on, and its sound arrives. */
const connect = async () => {
  voice.receive({ t: 'signal', from: 1, data: encodeSignal({ t: 'hi', me: THEM, n: 0 })! })
  await settle()
  pcs.at(-1)!.ontrack!({ track: { kind: 'audio' } })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('MediaStream', FakeStream)
  vi.stubGlobal('fetch', async () => Response.json({ iceServers: [{ urls: 'stun:y' }] }))
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue()
  track = { enabled: true, stop: vi.fn(), addEventListener: (_, cb) => (ended = cb) }
  getUserMedia.mockReset().mockImplementation(async () => new FakeStream([track]))
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true })
  document.body.append(voiceSwitch().row)
  pcs = []
  ctx = new FakeContext()
  settings.mic = true
  settings.voiceVolume = 1
  voice = make()
})
afterEach(() => {
  voice.dispose()
  setHidden(false)
  settings.mic = true
  setVoiceNote('')
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the microphone', () => {
  it('is asked for once, as the player comes in, with the echo taken out', async () => {
    await settle()
    expect(getUserMedia).not.toHaveBeenCalled()
    voice.askMic()
    enter()
    voice.askMic()
    greet()
    await settle()
    expect(getUserMedia.mock.calls).toEqual([[{ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }]])
    expect(voice.mic).toBe('live')
  })

  describe('and the click that would lock the pointer', () => {
    const allow = (state: string | null) => {
      const query = async () => {
        if (state === null) throw new TypeError('no such permission')
        return { state }
      }
      Object.defineProperty(navigator, 'permissions', { value: { query }, configurable: true })
      voice.dispose()
      voice = make()
    }
    afterEach(() => void Reflect.deleteProperty(navigator, 'permissions'))

    it.each([['has to ask', 'prompt'], ['cannot say', null]])('are two clicks if the browser %s', async (_, state) => {
      allow(state)
      await settle()
      getUserMedia.mockReturnValue(new Promise(() => {}))
      expect(voice.askFirst()).toBe(true)
      expect(getUserMedia).toHaveBeenCalledOnce()
      expect(voice.report).toEqual({ permission: state ?? 'cannot say', request: 'no answer yet' })
      // Never another, whether or not there is an answer, and not for a question put again either.
      expect(voice.askFirst()).toBe(false)
      enter()
      expect(getUserMedia).toHaveBeenCalledOnce()
    })

    it.each(['granted', 'denied'])('are one if the answer is known: %s', async (state) => {
      allow(state)
      await settle()
      expect(voice.askFirst()).toBe(false)
      expect(getUserMedia).not.toHaveBeenCalled()
      enter()
      expect(getUserMedia).toHaveBeenCalledOnce()
    })

    it('are two only if the question has just been put, and never again after that', async () => {
      allow('prompt')
      getUserMedia.mockReturnValue(new Promise(() => {}))
      voice.askMic()
      await settle(1000)
      expect(voice.askFirst()).toBe(false)
      const again = () => ((settings.mic = false), (settings.mic = true))
      again()
      expect([voice.askFirst(), voice.askFirst()]).toEqual([true, false])
      again()
      expect(voice.askFirst()).toBe(false)
    })

    it('are one if voice is off, or the question was put at Join', async () => {
      allow('prompt')
      settings.mic = false
      expect(voice.askFirst()).toBe(false)
      settings.mic = true
      await settle()
      expect(voice.askFirst()).toBe(false)
      expect(getUserMedia).toHaveBeenCalledOnce()
    })
  })

  it('can be muted before the browser has answered', async () => {
    press()
    expect(voice.mic).toBe('off')
    enter()
    press()
    expect(voice.mic).toBe('muted')
    await settle()
    expect([voice.mic, track.enabled]).toEqual(['muted', false])
  })

  it('is off for as long as the system silences it', async () => {
    enter()
    await settle()
    track.muted = true
    expect(voice.mic).toBe('off')
    track.muted = false
    expect(voice.mic).toBe('live')
  })

  it('is not asked for when voice is off, nor is anybody connected to', async () => {
    settings.mic = false
    voice.send = vi.fn()
    voice.askMic()
    enter()
    greet()
    await settle()
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(voice.send).not.toHaveBeenCalled()
    expect([voice.mic, voice.mesh]).toEqual(['off', null])
  })

  it.each([['NotAllowedError', 'Mic blocked. Switch off and on to retry.'], ['NotFoundError', 'No mic found. Switch off and on to retry.']])(
    'stays off after a %s, still hears the others, and is asked for again only by the switch', async (name, why) => {
      getUserMedia.mockRejectedValueOnce(new DOMException('', name))
      enter()
      greet()
      await connect()
      enter()
      greet()
      await settle()
      expect([voice.mic, note(), getUserMedia.mock.calls.length, voice.heard.size]).toEqual(['off', why, 1, 1])
      expect(pcs[0]!.sending).toBeNull()
      settings.mic = false
      settings.mic = true
      await settle()
      expect([voice.mic, getUserMedia.mock.calls.length]).toEqual(['live', 2])
    })

  it('says that plain HTTP has none', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
    enter()
    await settle()
    expect([voice.mic, note()]).toEqual(['off', 'The mic needs a secure connection (HTTPS).'])
  })

  it('is let go of when voice is turned off, even if the answer comes after that', async () => {
    enter()
    settings.mic = false
    await settle()
    expect(track.stop).toHaveBeenCalledOnce()
    expect(voice.mic).toBe('off')
    settings.mic = true
    await settle()
    settings.mic = false
    expect(track.stop).toHaveBeenCalledTimes(2)
  })

  it('is muted by V, but not while somebody types', async () => {
    enter()
    await settle()
    const field = document.body.appendChild(document.createElement('input'))
    press(field)
    expect([voice.mic, track.enabled]).toEqual(['live', true])
    press()
    expect([voice.mic, track.enabled]).toEqual(['muted', false])
    press()
    expect([voice.mic, track.enabled]).toEqual(['live', true])
  })

  it('hears nothing while the page is out of sight, and stays muted if it was', async () => {
    enter()
    await settle()
    setHidden(true)
    expect(track.enabled).toBe(false)
    setHidden(false)
    expect(track.enabled).toBe(true)
    press()
    setHidden(true)
    setHidden(false)
    expect(track.enabled).toBe(false)
  })

  it('is off when it is unplugged', async () => {
    enter()
    await settle()
    ended()
    expect([voice.mic, note()]).toEqual(['off', 'Mic lost. Switch off and on to retry.'])
  })
})

describe('the others', () => {
  let players: PlayerSnap[]
  let view: VoiceView
  const clear = vi.fn(() => true)
  const frame = (over: Partial<VoiceView> = {}) => voice.frame(Object.assign(view, { now: view.now + 100 }, over))
  /** The chain of the last voice to come. */
  const chain = () => {
    const source = ctx.nodes.filter((n) => n.kind === 'stream').at(-1)!
    const lowpass = source.outputs.find((n) => n.kind === 'filter')!
    const gain = lowpass.outputs[0]!
    const pan = gain.outputs.find((n: FakeNode) => n.kind === 'stereo')!
    return { source, gain: gain.gain.target, pan: pan.pan.target, hz: lowpass.frequency.target, bus: pan.outputs[0] as FakeNode | undefined }
  }

  beforeEach(async () => {
    clear.mockReset().mockReturnValue(true)
    players = [playerSnap(0, 10, 10), playerSnap(1, 12, 10)]
    view = { now: 0, ear: { x: 10, z: 10 }, yaw: 0, phase: PHASE_ROUND, flags: PF_ALIVE, players, clear }
    enter()
    greet()
    await connect()
  })

  it('are silent until it is known where they are', () => {
    expect(chain().gain).toBe(0)
    frame({ flags: null })
    expect(chain().gain).toBe(0)
    frame({ flags: PF_ALIVE, players: [] })
    expect(chain().gain).toBe(0)
  })

  it('are heard by distance, side and what is between', () => {
    frame()
    expect(chain()).toMatchObject({ gain: 1, pan: 0.9 })
    players[1]!.x = 19
    clear.mockReturnValue(false)
    frame()
    expect(chain()).toMatchObject({ gain: 0.5, hz: MUFFLED_HZ })
    players[1]!.x = 40
    frame()
    expect(chain().gain).toBe(0)
  })

  it('are played by a muted element as well, for Chromium', () => {
    expect(vi.mocked(HTMLMediaElement.prototype.play).mock.contexts.map((e) => (e as HTMLMediaElement).muted)).toEqual([true])
  })

  it('are not heard by the living once caught, but by the dead, and again in the next lobby', () => {
    players[1]!.flags = PF_CAUGHT
    frame()
    expect(chain().gain).toBe(0)
    players[1]!.x = 70
    frame({ flags: PF_CAUGHT })
    expect(chain()).toMatchObject({ gain: 1, pan: 0 })
    frame({ phase: PHASE_RESULTS })
    expect(chain().gain).toBe(1)
    players[1]!.flags = 0
    players[1]!.x = 13
    frame({ phase: PHASE_LOBBY, flags: 0 })
    expect(chain()).toMatchObject({ gain: 1, pan: 0.9 })
  })

  it('are heard by the dead from where they watch', () => {
    players[1]!.x = 30
    frame({ flags: PF_CAUGHT })
    expect(chain().gain).toBe(0)
    frame({ ear: { x: 30, z: 10 } })
    expect(chain()).toMatchObject({ gain: 1, pan: 0 })
  })

  it('are marked as speaking only when they are heard to, and this player when the microphone hears them', () => {
    for (const n of ctx.nodes) if (n.kind === 'analyser') n.loudness = 0.1
    frame()
    expect(voice.speaking).toBe(0b11)
    players[1]!.x = 60
    frame()
    expect(voice.speaking).toBe(0b01)
    for (const n of ctx.nodes) n.loudness = 0
    frame({ now: view.now + 1000 })
    expect(voice.speaking).toBe(0)
  })

  it('look for walls and levels ten times a second at most', () => {
    for (let i = 0; i < 60; i++) frame({ now: 1000 + i * 16 })
    expect(clear.mock.calls.length).toBeLessThanOrEqual(11)
  })

  it('follow their own volume', () => {
    settings.voiceVolume = 0.3
    expect(chain().bus!.gain.target).toBe(0.3)
  })

  it('are gone when they leave, and all when voice is turned off', () => {
    const { source } = chain()
    voice.receive({ t: 'roster', players: [{ id: 0, name: 'a' }] })
    expect([voice.heard.size, source.outputs.length]).toEqual([0, 0])
    settings.mic = false
    expect([voice.mesh, voice.speaking]).toEqual([null, 0])
  })

  it('stay connected while the server says hello again, but not to somebody else', () => {
    greet()
    expect(voice.heard.size).toBe(1)
    greet(2, [1, 2])
    expect(voice.heard.size).toBe(0)
  })

  it('can be read from outside, and only read', () => {
    for (const n of ctx.nodes) if (n.kind === 'analyser') n.loudness = 0.2
    players[1]!.x = 19
    frame()
    expect([debug().me, debug().mic]).toEqual([0, 'live'])
    expect(debug().peers).toEqual([expect.objectContaining({ id: 1, level: 0.2, peak: 0.2, heard: 0.2, metres: 9, gain: 0.5, muffled: false })])
    expect(() => ((debug() as { mic: string }).mic = 'x')).toThrow(TypeError)
    voice.dispose()
    expect(debug()).toBeUndefined()
  })
})

describe('?voice=tone', () => {
  it('beeps at a pitch of its own, asks for nothing, and goes on out of sight', async () => {
    voice.dispose()
    const own = new FakeContext()
    vi.stubGlobal('AudioContext', function () {
      return Object.assign(own, { createMediaStreamDestination: () => Object.assign(own.createGain(), { stream: new FakeStream([track]) }) })
    })
    voice = make(true)
    enter()
    await settle()
    expect(voice.mic).toBe('off')
    greet(2, [2])
    await settle()
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(voice.mic).toBe('live')
    expect(own.nodes.filter((n) => n.kind === 'oscillator').map((n) => n.frequency.value)).toContain(392)
    setHidden(true)
    expect(track.enabled).toBe(true)
  })
})

describe('the servers', () => {
  it('are beside the game', () => {
    expect([iceUrl('wss://a.b/ws'), iceUrl('ws://127.0.0.1:8801/ws')]).toEqual(['https://a.b/ice', 'http://127.0.0.1:8801/ice'])
  })

  it('are asked for once in five minutes, and public ones do if there is no answer', async () => {
    const get = vi.fn(async () => Response.json({ iceServers: [{ urls: 'turn:z' }] }))
    const servers = iceServers('http://x/ice', get)
    expect([await servers(), await servers()]).toEqual([[{ urls: 'turn:z' }], [{ urls: 'turn:z' }]])
    expect(get).toHaveBeenCalledOnce()
    await settle(300_000)
    get.mockRejectedValueOnce(new Error('offline'))
    expect(await servers()).toEqual([{ urls: 'stun:stun.l.google.com:19302' }])
    expect(await servers()).toEqual([{ urls: 'turn:z' }])
  })
})
