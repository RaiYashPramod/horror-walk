// What everybody else sees and hears when somebody is caught.
import maze9 from '@shared/map/maze-9.json'
import { Object3D, Scene, Vector3 } from 'three/webgpu'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/engine'
import { playCues } from '../src/audio/scene'
import * as S from '../src/audio/sounds'
import { type Catch, direct, OPENING, type Seen, type Stage } from '../src/game/director'
import { ghostClip, ghostTime, ONLOOK_MS, TORCH_MS, torchLevel, victimPose } from '../src/game/onlookScene'
import { settings } from '../src/game/settings'
import { PHASE_RESULTS, PHASE_ROUND } from '../src/game/state'
import { type EntitySnap, type GameEvent, PF_CAUGHT, type PlayerSnap } from '../src/net/codec'
import { Actors } from '../src/render/actors'
import { AssetLibrary } from '../src/render/assets'
import { Fallen } from '../src/render/fallen'
import { MallLights } from '../src/render/lights'
import { boneOf, wrap } from '../src/render/rig'
import { TIERS, type Tier } from '../src/render/tiers'
import { MallMap } from '../src/sim/map'
import { FakeContext, type FakeNode } from './fakeAudio'
import { playerSnap } from './fakeNet'
import { loadCommittedPack } from './glb'

const map = MallMap.parse(maze9)
const ME = 0
// In the lobby: the entity at (20, 20), player 1 a metre to its +x, player 2 a metre to its +z. Me in the corridor beside it.
const GHOST = { x: 20, z: 20 }
const standing = (): PlayerSnap[] => [playerSnap(ME, 24, 20), playerSnap(1, 21, 20), playerSnap(2, 20, 21)]
const caughtFlags = (...ids: number[]) => standing().map((p) => (ids.includes(p.id) ? { ...p, flags: PF_CAUGHT } : p))

const seen = (now: number, over: Partial<Seen> = {}): Seen => {
  const players = over.players ?? standing()
  const out = players.reduce((bits, p) => (p.flags & PF_CAUGHT ? bits | (1 << p.id) : bits), 0)
  return { now, epoch: 1, live: true, me: ME, phase: PHASE_ROUND, outcome: 'inside', events: [], out, players, timeLeftS: 100, ghost: GHOST, watched: null, ...over }
}
const run = (...frames: Seen[]): Stage => frames.reduce(direct, direct(direct(OPENING, seen(0)), seen(1)))
const caught = (player: number): GameEvent => ({ kind: 'caught', player })
const who = (stage: Stage) => stage.catches.map((c) => [c.player, c.since, c.own])

describe('whom to present', () => {
  it('presents another’s catch once, whether the event or the snapshot comes first', () => {
    const eventFirst = run(seen(10, { events: [caught(1)] }), seen(20, { players: caughtFlags(1) }), seen(30, { players: caughtFlags(1), events: [caught(1)] }))
    expect(who(eventFirst)).toEqual([[1, 10, false]])
    expect(eventFirst.catches[0]).toMatchObject({ x: 21, z: 20, ghost: GHOST })
    const snapshotFirst = run(seen(10, { players: caughtFlags(1) }), seen(20, { players: caughtFlags(1), events: [caught(1), caught(1)] }))
    expect(who(snapshotFirst)).toEqual([[1, 10, false]])
    expect(snapshotFirst.scene).toBeNull()
  })

  it('does not present late what happened while the tab was hidden', () => {
    const before = run(seen(10))
    const hidden = direct(before, seen(5000, { epoch: 2, live: false, events: [caught(1)] }))
    expect(hidden.catches).toEqual([])
    const back = [
      seen(5010, { epoch: 2, players: caughtFlags(1) }),
      seen(5020, { epoch: 2, players: caughtFlags(1), events: [caught(1)] }),
    ].reduce(direct, hidden)
    expect(back.catches).toEqual([])
  })

  it('does not present again after a reconnect, even before a snapshot is there', () => {
    const before = run(seen(10, { events: [caught(1)] }))
    const again = [
      seen(3000, { epoch: 2 }),
      seen(3010, { epoch: 2, players: [], out: null, events: [caught(1)] }),
      seen(3020, { epoch: 2, players: caughtFlags(1) }),
      seen(3030, { epoch: 2, players: caughtFlags(1), events: [caught(1)] }),
    ].reduce(direct, before)
    expect(again.catches).toEqual([])
  })

  it('takes a catch for time running out unless the entity is by them', () => {
    const everyone = [caught(0), caught(1), caught(2)]
    const far = { x: 60, z: 12 }
    for (const over of [{ ghost: far }, { phase: PHASE_RESULTS, ghost: null }, { ghost: null, timeLeftS: 1 }]) {
      expect(run(seen(10, { events: everyone, ...over })).catches.filter((c) => !c.own)).toEqual([])
    }
    // Too far off to be seen, in the middle of a round: it took them.
    expect(who(run(seen(10, { events: [caught(1)], ghost: null })))).toEqual([[1, 10, false]])
    // The last one standing ends the round.
    expect(who(run(seen(10, { events: [caught(1)], phase: PHASE_RESULTS })))).toEqual([[1, 10, false]])
  })

  it('gives whoever watches the victim the victim’s own scene, and anybody else the view from outside', () => {
    const spectator = { outcome: 'spectating' as const, events: [caught(1)] }
    const through = run(seen(10, { ...spectator, watched: 1 }))
    expect(through.scene).toEqual({ kind: 'caught', since: 10, secondsLeft: null })
    expect(who(through)).toEqual([[1, 10, true]])
    const outside = run(seen(10, { ...spectator, watched: 2 }))
    expect(outside.scene).toBeNull()
    expect(who(outside)).toEqual([[1, 10, false]])
    // The snapshot first, then the word of it: still one scene.
    const late = run(seen(10, { outcome: 'spectating', watched: 1, players: caughtFlags(1) }), seen(20, { ...spectator, players: caughtFlags(1), watched: 2 }))
    expect(late.scene).toEqual({ kind: 'caught', since: 10, secondsLeft: null })
    expect(who(late)).toEqual([[1, 10, true]])
  })

  it('keeps one’s own catch to the scene, and starts it as before', () => {
    const stage = run(seen(10, { events: [caught(ME)], outcome: 'inside' }))
    expect(stage.scene).toMatchObject({ kind: 'caught', since: 10 })
    expect(who(stage)).toEqual([[ME, 10, true]])
  })

  it('presents two catches within 2 s, each its own, and forgets them with the round', () => {
    const both = run(seen(10, { events: [caught(1)] }), seen(1500, { players: caughtFlags(1), events: [caught(2)] }))
    expect(who(both)).toEqual([[1, 10, false], [2, 1500, false]])
    expect(direct(both, seen(1600, { phase: 0, outcome: 'lobby' })).catches).toEqual([])
  })
})

describe('the timeline', () => {
  const pose = (t: number) => ({ ...victimPose(t, { pull: 0, tip: 0, kicked: 0, fight: 0 }) })

  it('screams with its mouth already open, then kills as the victim’s scene does', () => {
    expect([ghostClip(0), ghostClip(299), ghostClip(300), ghostClip(1199), ghostClip(1200)]).toEqual(['scream', 'scream', 'kill', 'kill', null])
    expect(ghostTime(0)).toBeCloseTo(2 / 30, 6)
    expect(ghostTime(800)).toBeCloseTo(0.5, 6)
  })

  it('has them in its hands until those open, and on the floor by 1.5 s, for good', () => {
    expect(pose(0)).toMatchObject({ pull: 0, tip: 0, kicked: 0, fight: 0 })
    expect(pose(ONLOOK_MS.release)).toMatchObject({ pull: 1, tip: 0, fight: 0 })
    for (const t of [1500, 4000, Infinity]) expect(pose(t)).toEqual({ pull: 1, tip: 1, kicked: 1.05, fight: 0 })
  })

  it('has them kick while it has them, by the time alone, and stop when it is done with them', () => {
    expect(pose(500).fight).toBe(1)
    expect(pose(500).kicked).toBeCloseTo(0.5, 6)
    expect(pose(900).fight).toBeLessThan(0.8)
  })

  it('lets the torch flicker out over 8 s', () => {
    expect(torchLevel(0, 1)).toBe(0)
    expect(torchLevel(400, 1)).toBeGreaterThan(0.1)
    expect(torchLevel(TORCH_MS, 1)).toBe(0)
    const mean = (from: number) => Array.from({ length: 30 }, (_, i) => torchLevel(from + i * 40, 1)).reduce((a, b) => a + b) / 30
    expect(mean(6600)).toBeLessThan(0.6 * mean(600))
  })
})

describe('the light of the dropped torch, which must not strobe', () => {
  const STEP = 5
  const levels = (seed: number, soft: boolean) =>
    Array.from({ length: (TORCH_MS - 300) / STEP }, (_, i) => torchLevel(300 + i * STEP, seed, soft))
  const seeds = Array.from({ length: 40 }, (_, i) => i)
  /** When it began to dim or to come back, apart from the slow fade. */
  const changes = (list: number[]) => {
    const share = list.map((v, i) => v / (1 - ((300 + i * STEP) / TORCH_MS) ** 3))
    const way = share.map((v, i) => (i && Math.abs(v - share[i - 1]!) > 1e-6 ? Math.sign(v - share[i - 1]!) : 0))
    return way.flatMap((w, i) => (w && w !== way[i - 1] ? [300 + i * STEP] : []))
  }

  it('changes three times in any second at most, and eases into each', () => {
    let all = 0
    for (const seed of seeds) {
      const list = levels(seed, false)
      const at = changes(list)
      all += at.length
      for (const t of at) expect(at.filter((u) => u >= t && u < t + 1000).length, `seed ${seed} at ${t}`).toBeLessThanOrEqual(3)
      // At its steepest a change would take 200 ms from end to end.
      for (let i = 1; i < list.length; i++) expect(Math.abs(list[i]! - list[i - 1]!)).toBeLessThan(STEP / 200)
    }
    // It does fail, and comes back.
    expect(all / seeds.length).toBeGreaterThan(3)
  })

  it('only fades when asked for less', () => {
    for (const seed of seeds) {
      const list = levels(seed, true)
      expect(changes(list)).toEqual([])
      for (let i = 1; i < list.length; i++) expect(list[i]!).toBeLessThan(list[i - 1]!)
    }
  })

  it.each([false, true])('follows the setting (%s)', (soft) => {
    settings.reduceIntensity = soft
    try {
      const fallen = new Fallen()
      const c: Catch = { player: 1, since: 0, own: false, x: 1, z: 1, yaw: 0, ghost: null }
      fallen.start(c, c, { grip: () => false }, () => false)
      for (let t = 300; t < TORCH_MS; t += 50) {
        fallen.update(t, null, { grip: () => false }, false)
        expect(fallen.level).toBe(torchLevel(t, 1, soft))
      }
    } finally {
      settings.reduceIntensity = false
    }
  })
})

describe('sound', () => {
  const at = async (metres: number, kind: 'catchFar' | 'catchFarSoft' = 'catchFar') => {
    const ctx = new FakeContext()
    const audio = new AudioEngine(ctx.asContext(), { random: () => 0.5 })
    await audio.resume()
    const built = ctx.nodes.length
    audio.setListener({ x: 0, z: 0 }, 0)
    for (const n of ctx.nodes) for (const p of Object.values(n)) if (p?.events) p.events = []
    audio.oneShot(kind, { x: metres, z: 0 })
    const events = (kind: string, name: string) => ctx.nodes.filter((n) => n.kind === kind).flatMap((n) => (n as any)[name].events as { value: number }[])
    // 170 is how deep the scream trembles, in Hz: no level.
    const loudest = Math.max(0, ...events('gain', 'gain').map((e) => e.value).filter((v) => v !== 170))
    const dull = ctx.nodes.filter((n) => n.type === 'lowpass').flatMap((n) => n.frequency.events as { value: number }[]).map((e) => e.value)
    const world = (audio.buses.own as unknown as FakeNode).outputs[0]!
    expect(ctx.nodes.length).toBe(built)
    return { loudest, dull, played: [S.CATCH_HIT, S.CATCH_CRACK, S.CATCH_HEART, S.CATCH_CRACK_SOFT].map((r) => audio.played.get(r) ?? 0), ducked: world.gain.target !== 1 }
  }

  it('falls with distance, loses its treble past 12 m and is not heard past 40 m', async () => {
    const [near, mid, far, gone] = [await at(3), await at(12), await at(30), await at(41)]
    expect(near.played).toEqual([1, 1, 0, 0])
    expect(near.ducked).toBe(false)
    expect(mid.loudest).toBeLessThan(near.loudest)
    expect(far.loudest).toBeLessThan(mid.loudest)
    expect(Math.max(...far.dull)).toBeLessThan(2000)
    expect(near.dull).toContain(18000)
    expect(gone.played).toEqual([0, 0, 0, 0])
    expect(gone.loudest).toBe(0)
  })

  it('is no louder than one’s own softened catch for whoever asked for less, however near', async () => {
    const [full, soft] = [await at(0), await at(0, 'catchFarSoft')]
    expect(soft.played).toEqual([1, 0, 0, 1])
    expect(20 * Math.log10(soft.loudest / full.loudest)).toBeLessThan(-18)
  })

  it('takes the softer form from the switch', () => {
    const cues = () => {
      const play = vi.fn()
      const was = run(seen(0))
      playCues(was, direct(was, seen(10, { events: [caught(1)] })), seen(10), { breakers: [], gate: GHOST, exit: GHOST }, play)
      return play.mock.calls.map((c) => c[0])
    }
    settings.reduceIntensity = true
    try {
      expect(cues()).toEqual(['catchFarSoft'])
    } finally {
      settings.reduceIntensity = false
    }
    expect(cues()).toEqual(['catchFar'])
  })

  it.each([
    ['right', 0, { x: 6, z: 0 }, 6, 0],
    ['left', 0, { x: -6, z: 0 }, -6, 0],
    ['ahead', 0, { x: 0, z: 6 }, 0, 6],
    ['right, having turned to +x', Math.PI / 2, { x: 0, z: -6 }, 6, 0],
  ])('comes from the side it happens on: %s', async (_, yaw, where, right, ahead) => {
    const ctx = new FakeContext()
    const audio = new AudioEngine(ctx.asContext(), { random: () => 0.5 })
    await audio.resume()
    audio.setListener({ x: 0, z: 0 }, yaw)
    const moved = () => ctx.nodes.filter((n) => n.kind === 'panner' && n.positionX.events.length)
    const before = new Set(moved())
    audio.oneShot('catchFar', where)
    const panners = moved().filter((n) => !before.has(n))
    // The hit, the crack and the scream.
    expect(panners.length).toBe(3)
    const l = ctx.listener
    const [fx, fz] = [l.forwardX.target, l.forwardZ.target]
    for (const p of panners) {
      const [dx, dz] = [p.positionX.target - l.positionX.target, p.positionZ.target - l.positionZ.target]
      // Web Audio's right is forward × up, with y up.
      expect(-fz * dx + fx * dz).toBeCloseTo(right, 5)
      expect(fx * dx + fz * dz).toBeCloseTo(ahead, 5)
    }
  })

  it('is played once from where the entity was, never for one’s own, and stops if cut short', () => {
    const play = vi.fn()
    const cues = (a: Stage, b: Stage, over: Partial<Seen> = {}) => {
      play.mockClear()
      playCues(a, b, seen(10, over), { breakers: [], gate: { x: 0, z: 0 }, exit: { x: 0, z: 0 } }, play)
      return play.mock.calls
    }
    const was = run(seen(2))
    const next = direct(was, seen(10, { events: [caught(1)] }))
    expect(cues(was, next)).toEqual([['catchFar', GHOST]])
    expect(cues(next, next)).toEqual([])
    const both = direct(next, seen(900, { events: [caught(2)], ghost: null }))
    expect(cues(next, both)).toEqual([['catchFar', both.catches[1]]])
    expect(cues(was, direct(was, seen(10, { events: [caught(ME)] })))).toEqual([])
    expect(cues(next, direct(next, seen(20, { epoch: 2 })), { epoch: 2 })).toEqual([['catchFarOver']])
  })
})

describe('in the corridors, which are 2 m wide', () => {
  const doors = { gate: true, exit: false }
  const blocked = (at: { x: number; z: number }) => map.circleBlocked({ x: at.x, z: -at.z }, 0.3, doors)
  /** Under the tubes that hang in corridors, taken by it from every side there is room on. */
  const places = map.lights.filter((p) => !map.roomAt(p)).flatMap((p) =>
    Array.from({ length: 8 }, (_, i) => (i * Math.PI) / 4)
      .map((way) => ({ x: p.x + 0.9 * Math.sin(way), z: p.z + 0.9 * Math.cos(way) }))
      .filter((ghost) => !map.circleBlocked(ghost, 0.3, doors))
      .map((ghost) => ({ at: p, ghost })))

  it('lays the victim down with their head on this side of the wall', () => {
    expect(places.length).toBeGreaterThan(40)
    const grip = { grip: (_: number, out: { ahead: number; up: number }) => (Object.assign(out, { ahead: 0.81, up: 1.6 }), true) }
    for (const { at, ghost } of places) {
      const fallen = new Fallen()
      const c: Catch = { player: 1, since: 0, own: false, x: at.x, z: at.z, yaw: 0, ghost }
      fallen.start(c, c, grip, blocked)
      for (let t = 0; t <= 1600; t += 50) fallen.update(t, ghost, grip, false)
      // They lie on their back, so their head is behind them.
      const head = { x: fallen.at.x - 1.6 * Math.sin(fallen.yaw), z: fallen.at.z - 1.6 * Math.cos(fallen.yaw) }
      expect(map.circleBlocked(head, 0.1, doors), JSON.stringify({ at, ghost, head })).toBe(false)
      expect(map.circleBlocked(fallen.at, 0.1, doors)).toBe(false)
    }
  })
})

describe('what is seen', () => {
  let lib: AssetLibrary
  beforeAll(async () => {
    lib = await AssetLibrary.load('/assets/', ['characters'], { createLoader: async () => ({ loadAsync: loadCommittedPack }) })
  })

  let scene: Scene
  let actors: Actors
  let lights: MallLights
  const make = (tier: Tier) => {
    scene = new Scene()
    actors = new Actors(scene, TIERS[tier])
    lights = new MallLights(scene, TIERS[tier])
    lights.setMap(map, 1)
    actors.adopt(lib)
  }
  beforeEach(() => make('low'))

  const snap: EntitySnap = { state: 5, floor: 0, x: 20, z: 20, yaw: 0, feeding: true }
  const players = caughtFlags(1)
  const catchOf = (over: Partial<Catch> = {}): Catch => ({ player: 1, since: 1000, own: false, x: 21, z: 20, yaw: 0, ghost: GHOST, ...over })
  let now = 0
  /** A frame `t` ms after a catch at 1000. */
  const frame = (catches: readonly Catch[], t: number, ghost: EntitySnap | null = snap, seeing = false) => {
    now = 1000 + t
    lights.update(now, GHOST, ghost, 0)
    actors.stageCatches(catches, now, ghost, seeing, lights, () => false)
    actors.setPlayers(players, PHASE_ROUND, ME, 16)
    actors.setEntity(ghost, players, null, now, 16)
    scene.updateMatrixWorld(true)
  }
  const entity = () => scene.getObjectByName('entity')!
  const bone = (name: string) => boneOf(entity(), name)!
  /** Player 1’s figure, which is the second. */
  const victim = (): Object3D => scene.children.filter((o) => o.type === 'Group' && !o.name)[1]!
  const body = () => victim().children.at(-1)!
  const torches = () => scene.children.filter((o) => o.name === 'dropped torch' && o.visible)
  const facing = () => new Vector3(0, 0, -1).applyQuaternion(entity().quaternion)
  const jaw = () => bone('jaw').quaternion.clone()

  it('has the entity, where it really is, turn to the victim, scream, then kill, then go back to its state', () => {
    frame([], -2000)
    frame([], -1000)
    const shut = jaw()
    const list = [catchOf()]
    frame(list, 0)
    expect(entity().position.toArray()).toEqual([20, 0, -20])
    expect(facing().x).toBeCloseTo(1, 5)
    expect((jaw().angleTo(shut) * 180) / Math.PI).toBeGreaterThan(50)
    const hand = () => bone('hand_r').getWorldPosition(new Vector3())
    frame(list, 800)
    const held = hand()
    expect(held.y).toBeGreaterThan(1.9)
    // Nothing that happens meanwhile moves it from the clip's time.
    frame(list, 800, { ...snap, state: 3, feeding: false })
    expect(hand().distanceTo(held)).toBeLessThan(0.05)
    frame(list, ONLOOK_MS.over + 50)
    expect(facing().z).toBeCloseTo(-1, 5)
  })

  it('holds the victim’s head where the committed pack has its hands, however it lifts them', () => {
    const list = [catchOf()]
    frame([], -1000)
    const world = (of: Object3D, name: string) => boneOf(of, name)!.getWorldPosition(new Vector3())
    const hands = () => world(entity(), 'hand_l').add(world(entity(), 'hand_r')).multiplyScalar(0.5)
    frame(list, ONLOOK_MS.kill)
    const taken = hands().y
    for (const t of [ONLOOK_MS.kill, 500, 700, 900]) {
      frame(list, t)
      const [held, head] = [hands(), world(victim(), 'head')]
      // Between the palms, which reach a little past the wrists, and thrown forward by the kicking.
      expect(Math.hypot(head.x - held.x, head.z - held.z)).toBeLessThan(0.27)
      expect(Math.abs(head.y - held.y)).toBeLessThan(0.2)
      // Off the floor by what the clip has raised its hands, and by nothing of our own.
      expect(victim().position.y).toBeCloseTo(Math.max(held.y - taken, 0), 1)
    }
  })

  it('says while there is a taking to watch, for the lamps to hold', () => {
    const at = (catches: Catch[], t: number) => {
      frame(catches, t)
      return actors.showing
    }
    const list = [catchOf()]
    // And a second longer, for what it leaves behind.
    expect([at(list, 0), at(list, 1600), at(list, 2499), at(list, 2500)]).toEqual([true, true, true, false])
    expect(at([catchOf({ own: true })], 100)).toBe(false)
    expect(at([catchOf({ ghost: null })], 100)).toBe(false)
  })

  it('has the victim taken into its hands, then dropped, and left lying clear of the floor', () => {
    const list = [catchOf()]
    frame(list, 0)
    expect(victim().visible).toBe(true)
    expect(victim().position.toArray()).toEqual([21, 0, -20])
    frame(list, 800)
    const grip = { ahead: 0, up: 0 }
    expect(actors.entity.grip(0.5, grip)).toBe(true)
    expect(victim().position.x).toBeCloseTo(20 + grip.ahead, 3)
    expect(Math.abs(body().rotation.x)).toBeLessThan(0.25)
    for (const t of [1500, 9000]) {
      frame(list, t)
      expect(body().rotation.x).toBeCloseTo(Math.PI / 2, 6)
      expect(victim().position.y).toBeGreaterThan(0.05)
      expect(victim().position.y).toBeLessThan(0.2)
    }
    // Head away from it.
    const head = boneOf(victim(), 'head')!.getWorldPosition(new Vector3())
    expect(head.x).toBeGreaterThan(victim().position.x + 1)
    expect(head.y).toBeLessThan(0.5)
  })

  it('turns them about and pulls them in from where they were drawn, not all at once', () => {
    // Drawn 0.4 m behind the newest snapshot, their back to it: it stands to their −x and they look along +x.
    const drawn = standing().map((p) => (p.id === 1 ? { ...p, x: 21.4, yaw: 16384 } : p))
    for (let i = 0; i < 3; i++) actors.setPlayers(drawn, PHASE_ROUND, ME, 16)
    const list = [catchOf()]
    const turned = () => Math.abs(wrap(-victim().rotation.y - Math.PI / 2))
    let [x, turn] = [21.4, 0]
    for (let t = 0; t <= 300; t += 10) {
      frame(list, t)
      expect(Math.abs(victim().position.x - x)).toBeLessThan(0.08)
      expect(Math.abs(turned() - turn)).toBeLessThan(0.3)
      ;[x, turn] = [victim().position.x, turned()]
    }
    expect(turn).toBeCloseTo(Math.PI, 2)
  })

  it.each([1, -1])('never spins them round when it passes behind them as it pulls them in (%d)', (side) => {
    // Running from it along +x: it is behind them, and crosses their back while they are pulled.
    const drawn = standing().map((p) => (p.id === 1 ? { ...p, yaw: 16384 } : p))
    for (let i = 0; i < 3; i++) actors.setPlayers(drawn, PHASE_ROUND, ME, 16)
    const across = (t: number) => ({ ...snap, z: 20 + side * 0.4 * (1 - t / 150) })
    const list = [catchOf({ ghost: across(0) })]
    let [last, way] = [-victim().rotation.y, 0]
    for (let t = 0; t <= 400; t += 10) {
      frame(list, t, across(Math.min(t, 300)))
      const yaw = -victim().rotation.y
      const step = wrap(yaw - last)
      expect(Math.abs(step), `at ${t}`).toBeLessThan(0.3)
      way += step
      last = yaw
    }
    // Half a turn and a little over, all of it one way.
    expect(Math.abs(way)).toBeGreaterThan(Math.PI)
    expect(Math.abs(way)).toBeLessThan(1.3 * Math.PI)
  })

  it('lays them where there is room from the place they are dropped at, not from where they were caught', () => {
    now = 1000
    const asked: { x: number; z: number }[] = []
    // Nothing is free: every way is tried, a step from the place in question.
    actors.stageCatches([catchOf()], now, snap, false, lights, (at) => (asked.push({ ...at }), true))
    const grip = { ahead: 0, up: 0 }
    actors.entity.grip(ghostTime(ONLOOK_MS.release), grip)
    expect(Math.abs(20 + grip.ahead - 21)).toBeGreaterThan(0.1)
    expect(asked.length).toBeGreaterThan(8)
    // In the scene, where z is turned about.
    for (const at of asked) expect(Math.hypot(at.x - (20 + grip.ahead), at.z + 20)).toBeCloseTo(0.3, 3)
  })

  it('has their legs kick while they are held, and lie still after', () => {
    const list = [catchOf()]
    const foot = () => victim().worldToLocal(boneOf(victim(), 'foot_l')!.getWorldPosition(new Vector3()))
    for (let t = 0; t <= 400; t += 16) frame(list, t)
    let way = 0
    let last = foot()
    for (let t = 416; t < 800; t += 16) {
      frame(list, t)
      const now = foot()
      way += now.distanceTo(last)
      last = now
    }
    expect(way).toBeGreaterThan(1)
    for (let t = 800; t <= 1600; t += 16) frame(list, t)
    const lying = foot()
    // Flat out, no leg left in the air.
    expect(boneOf(victim(), 'foot_l')!.getWorldPosition(new Vector3()).y).toBeLessThan(0.35)
    expect(boneOf(victim(), 'foot_r')!.getWorldPosition(new Vector3()).y).toBeLessThan(0.35)
    frame(list, 3000)
    expect(foot().distanceTo(lying)).toBeLessThan(1e-6)
  })

  it('lets the torch shine one way from the start', () => {
    const list = [catchOf()]
    const ways = [300, 800, 1040, 1060, 1500, 3000].map((t) => (frame(list, t), torches()[0]!.rotation.y))
    expect(new Set(ways).size).toBe(1)
  })

  it('shows nothing of it if the entity was not to be seen, but the body and torch are there after', () => {
    const list = [catchOf({ ghost: null })]
    frame(list, 0, null)
    expect(entity().visible).toBe(false)
    expect(victim().position.y).toBeLessThan(0.2)
    expect(body().rotation.x).toBeCloseTo(Math.PI / 2, 6)
  })

  it('lets the lying pose be set by whatever knows that somebody is down', () => {
    const down = (actors as unknown as { fallen: { lying: boolean; at: { x: number; z: number }; tip: number }[] }).fallen[1]!
    frame([], 0)
    expect(body().rotation.x).toBe(0)
    Object.assign(down, { lying: true, tip: 1, at: { x: 5, z: 6 }, kicked: 0, fight: 0 })
    frame([], 16)
    expect(victim().position.toArray()).toEqual([5, 0.14, -6])
    expect(body().rotation.x).toBeCloseTo(Math.PI / 2, 6)
  })

  it('plays the newer of two on the entity, and both on the figures', () => {
    const first = catchOf()
    const list = [first, catchOf({ player: 2, since: 1500, x: 20, z: 21 })]
    frame([first], 0)
    frame(list, 600)
    // Turned to the second, along +z of the map.
    expect(facing().z).toBeCloseTo(-1, 5)
    expect(victim().position.y).toBeGreaterThan(0.1)
    frame(list, 500 + 800)
    expect(scene.children.filter((o) => o.type === 'Group' && !o.name)[2]!.position.y).toBeGreaterThan(0.3)
  })

  it('drops their torch, out of sight while one’s own scene shows one, and puts everything back when cut short', () => {
    const list = [catchOf({ own: true })]
    frame(list, 1000, snap, true)
    expect(torches()).toEqual([])
    // Nor that of somebody else who lies close by.
    frame([...list, catchOf({ player: 2, x: 20, z: 21 })], 1000, snap, true)
    expect(torches()).toEqual([])
    frame(list, 3000, snap)
    expect(torches()).toHaveLength(1)
    expect(torches()[0]!.position.toArray()).toEqual([21, 0, -20])
    frame(list, TORCH_MS + 10)
    expect(torches()).toEqual([])
    const fresh = [catchOf()]
    frame(fresh, 3000)
    frame([], 3016)
    expect(torches()).toEqual([])
    // Out, so not drawn at all; and upright again when next in the mall.
    expect(victim().visible).toBe(false)
    actors.setPlayers(standing(), PHASE_ROUND, ME, 16)
    expect(body().rotation.x).toBe(0)
    expect(victim().position.y).toBe(0)
  })

  it('cuts the entity short with the rest, and shows the rehearsed torch only until the first frame', () => {
    actors.rehearse({ x: 3, z: 3 })
    expect(torches()).toHaveLength(1)
    frame([], 0)
    expect(torches()).toEqual([])
    const shut = jaw()
    frame([catchOf()], 0)
    frame([], 16, null)
    expect(entity().visible).toBe(false)
    for (let i = 0; i < 30; i++) frame([], 100 + i * 16)
    expect((jaw().angleTo(shut) * 180) / Math.PI).toBeLessThan(5)
  })

  it('lends the torch a real light, a moment later if every one has a fixture, and never where nothing casts shadows', () => {
    const lit = () => scene.children.filter((o) => (o as any).isSpotLight && o.name.startsWith('tube') && (o as any).color.getHex() === 0xfff1dc)
    for (const [tier, free, lent] of [['low', true, 0], ['mid', true, 1], ['mid', false, 0]] as const) {
      make(tier)
      // With every fixture's slot taken, none is to be had.
      if (free) (lights as unknown as { findNearest: () => void }).findNearest = function (this: any) { this.nearest.length = 0 }
      const list = [catchOf()]
      frame(list, 2000)
      expect(lit()).toHaveLength(lent)
      for (let t = 2016; t < 2400; t += 16) frame(list, t)
      expect(lit()).toHaveLength(tier === 'low' ? 0 : 1)
      // Nor into one's own scene, where it would have the floor flash.
      frame(list, 2416, snap, true)
      expect(lit().filter((o) => (o as any).intensity > 0)).toEqual([])
    }
  })
})
