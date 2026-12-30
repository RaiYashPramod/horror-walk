import { describe, expect, it, vi } from 'vitest'
import { limitCurve, noiseBuffer } from '../src/audio/buffers'
import { AudioEngine, type AudioView, type OneShot, type Walker } from '../src/audio/engine'
import {
  airLowpassHz, ENTITY_REACH, entityStepMs, footstepIntervalMs, heard, heartBpm, Motion, OTHER_STEP_LEVEL, PLAYER_REACH, Rhythm, STEP_LEVEL, threatMix,
} from '../src/audio/mix'
import { AudioScene, playCues } from '../src/audio/scene'
import * as S from '../src/audio/sounds'
import { VoicePool, type Voice } from '../src/audio/voice'
import { CATCH_MS, SOFT_DOWN } from '../src/game/catchScene'
import { OPENING, type Seen, type Stage } from '../src/game/director'
import { PHASE_ROUND } from '../src/game/state'
import { PF_ALIVE, type PlayerSnap } from '../src/net/codec'
import { FakeContext, type FakeNode } from './fakeAudio'

const FRAME = 1000 / 60
const SHOTS: OneShot[] = ['breaker', 'escaped', 'lightsFail', 'countdown', 'shutter', 'catchSting', 'catchStingSoft', 'catchOver', 'catchFar', 'catchFarSoft', 'catchFarOver', 'grab', 'grabSoft', 'strain', 'strainSoft', 'shove', 'shoveSoft']

const walker = (over: Partial<Walker> = {}): Walker => ({ pos: { x: 0, z: 0 }, moving: false, sprinting: false, crouched: false, ...over })
const scene = (over: Partial<AudioView> = {}): AudioView => ({ me: walker(), others: [], entity: null, lightStage: 0, ...over })

async function engine(running = true) {
  const ctx = new FakeContext()
  const audio = new AudioEngine(ctx.asContext(), { random: () => 0.5 })
  if (running) await audio.resume()
  const run = (frames: number, view: AudioView) => {
    for (let i = 0; i < frames; i++) {
      ctx.currentTime += FRAME / 1000
      audio.setListener({ x: 0, z: 0 }, 0)
      audio.update(FRAME, view)
    }
  }
  const played = (r: S.Recipe) => audio.played.get(r) ?? 0
  return { ctx, audio, run, played }
}

describe('footsteps', () => {
  it('have an interval for each pace', () => {
    expect([footstepIntervalMs('crouch'), footstepIntervalMs('walk'), footstepIntervalMs('sprint')]).toEqual([620, 480, 290])
  })

  it.each([
    ['walk', {}, 480],
    ['crouch', { crouched: true }, 620],
    ['sprint', { sprinting: true }, 290],
  ])('fall at the %s interval, within a frame', async (_, gait, interval) => {
    const { audio, run, played } = await engine()
    const at: number[] = []
    for (let f = 0; f < 600; f++) {
      const before = played(S.STEP)
      run(1, scene({ me: walker({ moving: true, ...gait }) }))
      if (played(S.STEP) > before) at.push(f * FRAME)
    }
    expect(at.length).toBeGreaterThan(10)
    for (let i = 1; i < at.length; i++) expect(Math.abs(at[i]! - at[i - 1]! - interval)).toBeLessThanOrEqual(FRAME + 1e-6)
    expect(audio.played.size).toBe(1)
  })

  it('are not heard from someone standing still', async () => {
    const { run, played } = await engine()
    run(600, scene({ others: [walker()] }))
    expect(played(S.STEP)).toBe(0)
  })

  /** The most that the hiss of a step opens to, the only gain that goes beyond 0..1 by the recipe's level. */
  const loudest = async (view: AudioView, recipe = S.STEP) => {
    const { ctx, run } = await engine()
    const silent = new Set(ctx.nodes.filter((n) => n.kind === 'gain' && n.gain.target === 0))
    run(70, view)
    const hiss = [...silent].filter((n) => n.outputs[0]?.kind === 'filter')
    return Math.max(...hiss.flatMap((n) => n.gain.events.map((e: { value: number }) => e.value))) / recipe.noise!.level
  }
  const PACES = [['crouch', { crouched: true }], ['walk', {}], ['sprint', { sprinting: true }]] as const
  const dB = (ratio: number) => 20 * Math.log10(ratio)

  it.each(PACES)('are as loud as set for the player at a %s', async (pace, gait) => {
    expect(STEP_LEVEL).toEqual({ crouch: 0.02, walk: 0.106, sprint: 0.45 })
    expect(await loudest(scene({ me: walker({ moving: true, ...gait }) }))).toBeCloseTo(STEP_LEVEL[pace], 5)
  })

  it('are 9 dB softer walking and 6 dB running than they were, and tell the paces apart as the noise meter does', () => {
    expect(dB(STEP_LEVEL.walk / 0.3)).toBeCloseTo(-9, 1)
    expect(dB(STEP_LEVEL.sprint / 0.9)).toBeCloseTo(-6, 1)
    expect(dB(STEP_LEVEL.walk / STEP_LEVEL.crouch)).toBeGreaterThan(12)
    expect(dB(STEP_LEVEL.sprint / STEP_LEVEL.walk)).toBeGreaterThan(12)
  })

  it.each(PACES)('of somebody at a %s 3 m away are no louder than one\'s own, but not much softer', async (pace, gait) => {
    expect(OTHER_STEP_LEVEL).toEqual({ crouch: 0.035, walk: 0.18, sprint: 0.75 })
    const theirs = await loudest(scene({ me: null, others: [walker({ pos: { x: 3, z: 0 }, moving: true, ...gait })] }))
    expect(theirs).toBeCloseTo(OTHER_STEP_LEVEL[pace] * heard(3, PLAYER_REACH), 5)
    expect(dB(theirs / STEP_LEVEL[pace])).toBeLessThanOrEqual(0)
    expect(dB(theirs / STEP_LEVEL[pace])).toBeGreaterThan(-3)
  })

  it('of the entity are as loud as ever: over the player\'s own walk from 10 m off', async () => {
    const tread = (z: number) => loudest(scene({ me: null, entity: { pos: { x: 0, z }, state: 1, moving: true, hunting: false } }), S.TREAD)
    expect(await tread(3)).toBeCloseTo(heard(3, ENTITY_REACH), 5)
    expect(await tread(10)).toBeCloseTo(heard(10, ENTITY_REACH), 5)
    expect(dB((await tread(10)) / STEP_LEVEL.walk)).toBeGreaterThan(6)
  })

  it('come one at a time after a long frame', () => {
    const rhythm = new Rhythm()
    rhythm.due(16, 480)
    expect(rhythm.due(5000, 480)).toBe(true)
    let beats = 0
    for (let i = 0; i < 10; i++) if (rhythm.due(16, 480)) beats++
    expect(beats).toBeLessThanOrEqual(1)
  })
})

describe('threatMix', () => {
  it('is silent without an entity', () => {
    expect(threatMix(null)).toMatchObject({ buzz: 0, heartbeat: 0 })
  })

  it('rises all the way from 25 m to 1 m, the heartbeat from 15 m', () => {
    expect(threatMix(25).buzz).toBe(0)
    expect(threatMix(40).buzz).toBe(0)
    expect(threatMix(15).heartbeat).toBe(0)
    for (let d = 24; d >= 1; d--) {
      expect(threatMix(d).buzz).toBeGreaterThan(threatMix(d + 1).buzz)
      expect(threatMix(d).lowpassHz).toBeGreaterThan(threatMix(d + 1).lowpassHz)
      if (d < 15) expect(threatMix(d).heartbeat).toBeGreaterThan(threatMix(d + 1).heartbeat)
    }
  })

  it('beats from 70 to 140 a minute', () => {
    expect(heartBpm(15)).toBe(70)
    expect(heartBpm(0)).toBe(140)
  })

  it('lets the entity be heard at 20 m but not where it leaves the snapshots, and only as a thud', () => {
    expect(20 * Math.log10(heard(20, ENTITY_REACH))).toBeGreaterThan(-30)
    expect(heard(25, ENTITY_REACH)).toBeLessThan(0.01)
    expect(threatMix(20).lowpassHz).toBeLessThan(250)
    expect(airLowpassHz(20)).toBeGreaterThan(threatMix(20).lowpassHz)
  })
})

describe('Motion', () => {
  /** Feeds positions along x given a speed per frame. */
  const feed = (m: Motion, speeds: number[], from = 0) => {
    let x = from
    return speeds.map((v) => m.update({ x: (x += (v * FRAME) / 1000), z: 0 }, FRAME))
  }
  const times = (n: number, v: number) => new Array<number>(n).fill(v)

  it('hears a crouched walk, and not the jitter of rounding', () => {
    expect(feed(new Motion(), times(30, 1.1)).at(-1)).toBe(true)
    const m = new Motion()
    // A centimetre back and forth at each snapshot.
    const jitter = Array.from({ length: 120 }, (_, i) => m.update({ x: Math.floor(i / 4) % 2 ? 0.01 : 0, z: 0 }, FRAME))
    expect(jitter).not.toContain(true)
  })

  it('does not stutter when a snapshot is late', () => {
    const m = new Motion()
    // Crouched, the slowest there is, and so the nearest to standing still.
    feed(m, times(30, 1.1))
    expect(feed(m, [...times(8, 0), ...times(20, 1.1)], 0.55)).not.toContain(false)
  })

  it('stops soon after the walker does', () => {
    const m = new Motion()
    feed(m, times(30, 4.5))
    const after = feed(m, times(40, 0), 2.25)
    expect(after.indexOf(false) * FRAME).toBeLessThan(450)
    expect(after.at(-1)).toBe(false)
  })

  it('does not take being moved for running', () => {
    const m = new Motion()
    m.update({ x: 0, z: 0 }, FRAME)
    expect(m.update({ x: 60, z: 0 }, FRAME)).toBe(false)
    expect(m.update({ x: 60, z: 0 }, FRAME)).toBe(false)
  })
})

describe('direction', () => {
  /** Where the engine puts a step at `source`, seen from a listener at `at`: metres to the right and ahead. */
  async function placed(at: { x: number; z: number }, yaw: number, source: { x: number; z: number }) {
    const { ctx, audio } = await engine()
    for (let i = 0; i < 20; i++) {
      audio.setListener(at, yaw)
      audio.update(FRAME, scene({ me: null, others: [walker({ pos: source, moving: true })] }))
    }
    const l = ctx.listener
    const panner = ctx.nodes.find((n) => n.kind === 'panner' && n.positionY.events.some((e: { value: number }) => e.value === 0.1))!
    const to = [0, 1, 2].map((i) => panner[`position${'XYZ'[i]}`].target - l[`position${'XYZ'[i]}`].target)
    const [fx, fz] = [l.forwardX.target, l.forwardZ.target]
    // Web Audio's right is forward × up, with y up.
    return { right: -fz * to[0]! + fx * to[2]!, ahead: fx * to[0]! + fz * to[2]! }
  }

  // Facing +z, +x is on the player's right; facing +x, −z is. See `render/coords.ts`.
  it.each([
    ['right at yaw 0', 0, { x: 15, z: 20 }, 5, 0],
    ['left at yaw 0', 0, { x: 5, z: 20 }, -5, 0],
    ['ahead at yaw 0', 0, { x: 10, z: 25 }, 0, 5],
    ['right at a quarter turn', Math.PI / 2, { x: 10, z: 15 }, 5, 0],
    ['ahead at a quarter turn', Math.PI / 2, { x: 15, z: 20 }, 0, 5],
    ['behind at a half turn', Math.PI, { x: 10, z: 25 }, 0, -5],
  ])('hears what is %s there', async (_, yaw, source, right, ahead) => {
    const got = await placed({ x: 10, z: 20 }, yaw, source)
    expect(got.right).toBeCloseTo(right, 5)
    expect(got.ahead).toBeCloseTo(ahead, 5)
  })
})

describe('AudioEngine', () => {
  it('does nothing, and does not throw, before the first gesture', async () => {
    const { ctx, audio, run } = await engine(false)
    for (const kind of SHOTS) audio.oneShot(kind, { x: 0, z: 0 })
    run(10, scene({ me: walker({ moving: true }) }))
    expect(audio.played.size).toBe(0)
    const events = ctx.nodes.flatMap((n) => Object.values(n)).filter((p) => p?.events?.length)
    expect(events).toEqual([])
  })

  it('survives a refused resume', async () => {
    const { ctx, audio } = await engine(false)
    ctx.refuse = true
    await expect(audio.resume()).resolves.toBeUndefined()
  })

  it('creates no nodes once built, whatever happens', async () => {
    const { ctx, audio, run } = await engine()
    const built = ctx.nodes.length
    const busy = scene({
      me: walker({ moving: true, sprinting: true }),
      others: [walker({ pos: { x: 4, z: 1 }, moving: true }), walker({ pos: { x: -4, z: 1 }, moving: true })],
      entity: { pos: { x: 6, z: 6 }, state: 3, moving: true, hunting: true },
    })
    run(600, busy)
    for (const kind of SHOTS) audio.oneShot(kind, { x: 5, z: 5 })
    run(600, { ...busy, entity: { ...busy.entity!, state: 5, moving: false } })
    expect(ctx.nodes.length).toBe(built)
  })

  it('leaves the parameters of a steady scene alone', async () => {
    const { ctx, run } = await engine()
    const still = scene()
    run(5, still)
    const count = () => ctx.nodes.concat(ctx.listener).flatMap((n) => Object.values(n)).reduce((sum, p) => sum + (p?.events?.length ?? 0), 0)
    const before = count()
    run(300, still)
    expect(count()).toBe(before)
  })

  it('gives each state of the entity its own sounds, and none while it is dormant', async () => {
    const sounds = async (state: number, moving: boolean) => {
      const { run, played, audio } = await engine()
      run(240, scene({ entity: { pos: { x: 3, z: 3 }, state, moving, hunting: state === 3 } }))
      return { tread: played(S.TREAD), wet: played(S.WET) + played(S.GULP), all: audio.played.size }
    }
    expect((await sounds(0, true)).all).toBe(0)
    const [wander, hunt, feed] = [await sounds(1, true), await sounds(3, true), await sounds(5, false)]
    expect(wander.tread).toBeGreaterThan(2)
    expect(hunt.tread).toBeGreaterThan(1.8 * wander.tread)
    expect(feed.tread).toBe(0)
    expect(feed.wet).toBeGreaterThan(5)
    expect(entityStepMs(99)).toBe(0)
  })

  it('says once when a charge begins and once when it runs out of breath, and wheezes until it has that back', async () => {
    const { run, played } = await engine()
    const it_ = (state: number) => scene({ entity: { pos: { x: 8, z: 3 }, state, moving: true, hunting: true } })
    const heard = () => [S.CHARGE, S.SPENT, S.WHEEZE].map(played)
    run(60, it_(1))
    expect(heard()).toEqual([0, 0, 0])
    run(240, it_(3))
    expect(heard()).toEqual([1, 0, 0])
    run(300, it_(6))
    expect(heard().slice(0, 2)).toEqual([1, 1])
    expect(played(S.WHEEZE)).toBeGreaterThanOrEqual(2)
    run(60, it_(3))
    expect(heard().slice(0, 2)).toEqual([2, 1])
    // Come upon in the middle of it, it is a warning too.
    run(10, scene())
    run(10, it_(3))
    expect(played(S.CHARGE)).toBe(3)
  })

  it('has no heartbeat for someone who is only watching', async () => {
    const { run, played } = await engine()
    run(120, scene({ me: null, entity: { pos: { x: 3, z: 3 }, state: 3, moving: true, hunting: true } }))
    expect(played(S.HEART)).toBe(0)
  })

  it('fades to nothing, and only then back', async () => {
    const { ctx, audio, run } = await engine()
    const master = ctx.nodes.find((n) => n.kind === 'gain' && n.outputs[0]?.kind === 'shaper' && n.outputs[0] === (audio.output as unknown as FakeNode))!
    run(2, scene())
    expect(master.gain.target).toBe(0.8)
    audio.setSilent(true, 0.1)
    run(10, scene())
    expect(master.gain.target).toBe(0)
    audio.setSilent(false, 1)
    expect(master.gain.target).toBe(0.8)
  })
})

describe('the sting', () => {
  /** When the first gain of all is told to open. */
  const opened = (ctx: FakeContext) => {
    const events = ctx.nodes.filter((n) => n.kind === 'gain').flatMap((n) => n.gain.events as { value: number; at: number }[])
    return Math.min(...events.filter((e) => e.value > 0.5).map((e) => e.at))
  }

  it('starts within 80 ms of being asked for', async () => {
    const { ctx, audio, run } = await engine()
    run(5, scene())
    for (const n of ctx.nodes) for (const p of Object.values(n)) if (p?.events) p.events = []
    const t0 = ctx.currentTime
    audio.oneShot('catchSting')
    const first = opened(ctx)
    expect(first).toBeGreaterThanOrEqual(t0)
    expect(first - t0).toBeLessThan(0.08)
    expect([S.CATCH_HIT, S.CATCH_CRACK, S.CATCH_HEART].map((r) => audio.played.get(r))).toEqual([1, undefined, undefined])
  })

  it.each([0, 0.016, 0.35, 1.2])('has the rest fall on the times of a scene that is %d s old, on the audio clock', async (into) => {
    const { ctx, audio, run } = await engine()
    run(5, scene())
    audio.oneShot('catchSting')
    const built = ctx.nodes.length
    for (const n of ctx.nodes) for (const p of Object.values(n)) if (p?.events) p.events = []
    const began = ctx.currentTime - into
    audio.oneShot('catchRest', undefined, into)
    const opens = ctx.nodes.filter((n) => n.kind === 'gain').flatMap((n) => n.gain.events as { value: number; at: number }[])
      .filter((e) => e.value > 0.3 && e.value < 20).map((e) => e.at - began)
    const beats = [...S.CATCH_CRACK.beats, ...S.CATCH_HEART.beats].map((b) => b[0]).filter((at) => at > into)
    expect(Math.min(...beats)).toBe(into < 0.8 ? CATCH_MS.kill / 1000 : 1.5)
    for (const beat of beats) expect(Math.min(...opens.map((at) => Math.abs(at - beat)))).toBeLessThan(0.08)
    // None of what is over already.
    expect(Math.min(...opens)).toBeGreaterThan(Math.min(...beats) - 0.08)
    expect(ctx.nodes.length).toBe(built)
    expect(S.CATCH_HEART.beats[0]![0] * 1000).toBeGreaterThanOrEqual(CATCH_MS.floor)
  })

  it.each([
    ['catchSting', CATCH_MS.floor, SOFT_DOWN],
    ['catchStingSoft', SOFT_DOWN, CATCH_MS.floor],
  ] as const)('has the body fall when the camera is down (%s)', async (sting, down, other) => {
    const { ctx, audio, run } = await engine()
    run(5, scene())
    audio.oneShot(sting)
    for (const n of ctx.nodes) for (const p of Object.values(n)) if (p?.events) p.events = []
    const began = ctx.currentTime
    audio.oneShot('catchRest', undefined, 0)
    // Its hiss, which nothing else has so late: the heart is all but tone, and far lower.
    const hiss = ctx.nodes.filter((n) => n.kind === 'filter').flatMap((n) => n.frequency.events as { value: number; at: number }[])
      .filter((e) => Math.abs(e.value - 2100 * 0.35) < 1).map((e) => 1000 * (e.at - began))
    expect(hiss.length).toBeGreaterThan(0)
    for (const at of hiss) {
      expect(Math.abs(at - down)).toBeLessThan(50)
      expect(Math.abs(at - other)).toBeGreaterThan(500)
    }
  })

  it('turns everything else down by 12 dB and more for as long as it takes, and an early end turns it up again', async () => {
    const { ctx, audio, run } = await engine()
    run(5, scene())
    const world = (audio.buses.own as unknown as FakeNode).outputs[0]!
    expect(world).not.toBe((audio.buses.sting as unknown as FakeNode).outputs[0])
    expect(world.gain.target).toBe(1)
    audio.oneShot('catchSting')
    expect(20 * Math.log10(world.gain.target)).toBeLessThan(-12)
    run(Math.ceil(1200 / FRAME), scene())
    expect(20 * Math.log10(world.gain.target)).toBeLessThan(-12)
    audio.oneShot('catchOver')
    run(1, scene())
    expect(world.gain.target).toBe(1)
    audio.oneShot('catchSting')
    run(Math.ceil((CATCH_MS.end + 100) / FRAME), scene())
    expect(world.gain.target).toBe(1)
    expect(ctx.state).toBe('running')
  })

  it('plays into silence when muted, and not at all while the sound sleeps', async () => {
    const { ctx, audio } = await engine()
    audio.setSilent(true, 0.1)
    expect(() => audio.oneShot('catchSting')).not.toThrow()
    await ctx.asContext().suspend()
    audio.played.clear()
    expect(() => (audio.oneShot('catchSting'), audio.oneShot('catchOver'))).not.toThrow()
    expect(audio.played.size).toBe(0)
  })
})

describe('VoicePool', () => {
  const voice = (loudness: number) => ({ loudness: () => loudness, play: vi.fn(), stop: vi.fn() })
  const pool = (...loud: number[]) => {
    const voices = loud.map(voice)
    return { voices, pool: new VoicePool<Pick<Voice, 'loudness' | 'play' | 'stop'>>(voices) }
  }

  it('uses an idle voice if there is one', () => {
    const { voices, pool: p } = pool(0.4, 0, 0.1)
    expect(p.play(S.STEP, 0, 0.2, 1000)).toBe(true)
    expect(voices.map((v) => v.play.mock.calls.length)).toEqual([0, 1, 0])
  })

  it('steals the quietest, and only for something louder', () => {
    const { voices, pool: p } = pool(0.4, 0.3, 0.1)
    expect(p.play(S.STEP, 0, 0.05, 1000)).toBe(false)
    expect(p.play(S.STEP, 0, 0.2, 1000)).toBe(true)
    expect(voices.map((v) => v.play.mock.calls.length)).toEqual([0, 0, 1])
  })
})

describe('buffers', () => {
  it('never lets a peak through', () => {
    const curve = limitCurve()
    expect(Math.max(...curve)).toBeLessThan(1)
    expect(Math.min(...curve)).toBeGreaterThan(-1)
    expect(curve[(curve.length - 1) / 2]).toBe(0)
    for (let i = 1; i < curve.length; i++) expect(curve[i]!).toBeGreaterThanOrEqual(curve[i - 1]!)
  })

  it('makes noise that stays in range', () => {
    let seed = 1
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    for (const colour of ['pink', 'brown'] as const) {
      const data = noiseBuffer(new FakeContext().asContext(), colour, 3, random).getChannelData(0)
      expect(data.every((v) => Number.isFinite(v) && Math.abs(v) <= 1.5)).toBe(true)
    }
  })
})

describe('AudioScene', () => {
  const snap = (id: number, x: number): PlayerSnap => ({ id, flags: PF_ALIVE, floor: 0, x, z: 0, yaw: 0, pitch: 0, grabs: 0, struggle: 0, struggleLeft: 0 })

  it('knows who walks from where they are, and leaves out the player', () => {
    const s = new AudioScene()
    for (let i = 0; i < 30; i++) s.setOthers([snap(0, i * 0.04), snap(2, i * 0.04), snap(3, 1)], PHASE_ROUND, 0, FRAME)
    expect(s.setPlace(0).others.map((w) => w.moving)).toEqual([false, false, true, false])
  })

  it('calls it a hunt for you only near by', () => {
    const s = new AudioScene()
    const hunt = (x: number, state = 3, feeding = false) => {
      s.setEntity({ x, z: 0, state, feeding }, { x: 0, z: 0 }, FRAME)
      return s.setPlace(0).entity!
    }
    expect(hunt(14).hunting).toBe(true)
    expect(hunt(16).hunting).toBe(false)
    expect(hunt(5, 1).hunting).toBe(false)
    expect(hunt(5, 3, true)).toMatchObject({ hunting: false, state: 5 })
  })
})

describe('playCues', () => {
  const gate = { x: 15, z: 20 }
  const exit = { x: 30, z: 2 }
  const at = { gate, exit, breakers: [{ pos: { x: 1, z: 2 }, thrown: false }, { pos: { x: 3, z: 4 }, thrown: true }] }
  const was: Stage = { ...OPENING, epoch: 1 }
  const seen = (over: Partial<Seen> = {}): Seen => ({ now: 5, epoch: 1, live: true, me: 0, phase: PHASE_ROUND, outcome: 'inside', events: [], ...over })
  const cues = (a: Stage, b: Stage, s: Seen) => {
    const play = vi.fn()
    playCues(a, b, s, at, play)
    return play.mock.calls
  }

  it('plays what begins, once', () => {
    const next: Stage = { ...was, scene: { kind: 'escaped', since: 5, secondsLeft: null }, shutterFrom: 5, failing: { since: 5, stage: 0 } }
    expect(cues(was, next, seen())).toEqual([['escaped'], ['shutter', gate], ['lightsFail']])
    expect(cues(next, next, seen())).toEqual([])
    // The server's word on the time arrives during the scene.
    expect(cues(next, { ...next, scene: { ...next.scene!, secondsLeft: 3 } }, seen())).toEqual([])
  })

  it('leaves the catch to its scene, which starts its own sound', () => {
    expect(cues(was, { ...was, scene: { kind: 'caught', since: 5, secondsLeft: null } }, seen())).toEqual([])
  })

  it('has a breaker clang where it is, and the exit open where that is', () => {
    expect(cues(was, was, seen({ events: [{ kind: 'breakerThrown', breaker: 1, player: 2 }, { kind: 'exitOpen' }] })))
      .toEqual([['breaker', { x: 3, z: 4 }], ['shutter', exit]])
  })

  it('does not replay what happened while nobody was looking', () => {
    const events: Seen['events'] = [{ kind: 'countdown', seconds: 3 }, { kind: 'exitOpen' }]
    expect(cues(was, was, seen({ live: false, events }))).toEqual([])
    expect(cues(was, { ...OPENING, epoch: 2 }, seen({ epoch: 2, events }))).toEqual([])
  })
})
