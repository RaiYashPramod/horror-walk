import maze from '@shared/map/maze-13.json'
import maze11 from '@shared/map/maze-11.json'
import maze9 from '@shared/map/maze-9.json'
import { type InstancedMesh, Light, PerspectiveCamera, Quaternion, Scene, SpotLight, Vector3 } from 'three/webgpu'
import { beforeEach, describe, expect, it } from 'vitest'
import { settings } from '../src/game/settings'
import { warmUp } from '../src/render/renderer'
import { isLit, planLights } from '../src/render/lightPlan'
import { MallLights } from '../src/render/lights'
import { TIERS } from '../src/render/tiers'
import { MallMap } from '../src/sim/map'
import { flashes } from './flashes'

const SEED = 312
const map = MallMap.parse(maze)
const working = planLights(map, SEED).filter((f) => isLit(f, 0, 0)).map((f) => f.at)
function lightsOf(scene: Scene, tier: keyof typeof TIERS, seed = SEED): MallLights {
  const lights = new MallLights(scene, TIERS[tier])
  lights.setMap(map, seed)
  return lights
}

describe.each(['high', 'mid', 'low'] as const)('MallLights on %s', (tier) => {
  let scene: Scene
  let lights: MallLights
  const pool = () => scene.children.filter((o): o is SpotLight => o instanceof SpotLight && o.name.startsWith('tube'))

  beforeEach(() => {
    scene = new Scene()
    lights = lightsOf(scene, tier)
  })

  it('puts its real lights on the nearest working fixtures, in scene space', () => {
    const eye = { x: 26, z: 26 }
    lights.update(0, eye, null, 0)
    // What is in the same room counts as nearer.
    const far = (p: { x: number; z: number }) => Math.hypot(p.x - eye.x, p.z - eye.z) * (map.roomAt(p) === map.roomAt(eye) ? 0.55 : 1)
    const nearest = [...working].sort((a, b) => far(a) - far(b)).slice(0, TIERS[tier].maxActiveLights)
    const key = (x: number, z: number) => `${x},${z}`
    expect(pool()).toHaveLength(TIERS[tier].maxActiveLights)
    expect(pool().map((l) => key(l.position.x, -l.position.z)).sort()).toEqual(nearest.map((p) => key(p.x, p.z)).sort())
  })

  it('lights both tubes of a powered room for whoever stands in it, though others are nearer', () => {
    map.breakers.forEach((at, id) => {
      const room = map.roomAt(at)!
      const own = map.lights.filter((p) => map.roomAt(p) === room)
      lights.setPowered(1 << id)
      for (const [c, r] of [[0, 0], [room.w - 1, 0], [0, room.h - 1], [room.w - 1, room.h - 1]] as const) {
        const eye = { x: (room.c + c + 0.5) * map.cell, z: (room.r + r + 0.5) * map.cell }
        lights.update(0, eye, null, 0)
        lights.update(10_000, eye, null, 0)
        for (const p of own) expect(pool().some((l) => l.position.x === p.x && l.position.z === -p.z), `${id} ${c},${r}`).toBe(true)
      }
    })
  })

  it('gives a corridor its own tubes before those of a room behind walls', () => {
    const other = MallMap.parse(maze11)
    lights.setMap(other, SEED)
    // Down a long corridor with two lit tubes ahead, at 8 m and 16 m; the lobby's are over 22 m away.
    lights.update(0, { x: 6, z: 37.5 }, null, 0)
    for (const p of [{ x: 5.75, z: 29.75 }, { x: 5.75, z: 21.75 }]) {
      const light = pool().find((l) => l.position.x === p.x && l.position.z === -p.z)
      expect(light?.intensity ?? 0, `${p.x},${p.z}`).toBeGreaterThan(20)
    }
  })

  it('never jumps in brightness when a light changes fixture', () => {
    // Crosses the maze in 5 cm steps at a frozen moment, so only distance changes the light.
    let before: Map<string, number> | undefined
    for (let x = 5; x < 47; x += 0.05) {
      lights.update(0, { x, z: 26 }, null, 0)
      const now = new Map(pool().map((l) => [`${l.position.x},${l.position.z}`, l.intensity]))
      for (const at of before ? new Set([...before.keys(), ...now.keys()]) : []) {
        expect(Math.abs((now.get(at) ?? 0) - (before!.get(at) ?? 0)), `${at} at x=${x}`).toBeLessThan(3)
      }
      before = now
    }
  })

  it('adds and removes no objects as it runs', () => {
    const count = scene.children.length
    lights.update(0, { x: 20, z: 20 }, null, 0)
    lights.update(5000, { x: 70, z: 30 }, { x: 70, z: 30 }, 2)
    expect(scene.children).toHaveLength(count)
  })

  it('only casts the shadows the tier allows', () => {
    expect(lights.flashlight.castShadow).toBe(tier !== 'low')
    expect(pool().every((l) => l.castShadow === (tier === 'high'))).toBe(true)
  })
})

describe('MallLights from the server', () => {
  const eye = { x: 26, z: 26 }
  const tubes = (scene: Scene) => scene.children.filter((o): o is SpotLight => o instanceof SpotLight && o.name.startsWith('tube'))
  const lit = (scene: Scene) => tubes(scene).map((l) => `${l.position.x},${l.position.z},${l.intensity}`).sort()

  it('takes a new seed as if built with it', () => {
    const [a, b] = [new Scene(), new Scene()]
    const changed = lightsOf(a, 'high')
    changed.update(0, eye, null, 0)
    const before = lit(a)
    changed.setSeed(99)
    changed.update(0, eye, null, 0)
    lightsOf(b, 'high', 99).update(0, eye, null, 0)
    expect(lit(a)).toEqual(lit(b))
    expect(lit(a)).not.toEqual(before)
  })

  it('makes every tube that may go out stutter while failing', () => {
    // Beside a run of two, out of the lobby's reach.
    const eye = working.filter((p) => !map.roomAt(p)).sort((a, b) => a.x - b.x)[0]!
    const scene = new Scene()
    const lights = lightsOf(scene, 'high')
    const dimmest = () => {
      const least = new Map<string, number>()
      for (let t = 0; t < 1000; t += 50) {
        lights.update(t, eye, null, 0, true)
        const steady = (l: SpotLight) => map.roomAt({ x: l.position.x, z: -l.position.z }) !== null
        for (const l of tubes(scene)) if (!steady(l)) least.set(l.uuid, Math.min(least.get(l.uuid) ?? 99, l.intensity))
      }
      return [...least.values()]
    }
    expect(Math.max(...dimmest())).toBeLessThan(10)
  })
})

describe('MallLights and the catch scene', () => {
  const EXIT = 11
  const exitLight = (scene: Scene) => scene.getObjectByName('exit light') as Light
  const tubes = (scene: Scene) => scene.children.filter((o): o is SpotLight => o instanceof SpotLight && o.name.startsWith('tube'))
  const eye = map.spawns[0]!
  const glow = (scene: Scene) => Array.from((scene.getObjectByName('light tubes') as InstancedMesh).instanceColor!.array)

  it('turns down everything but the torch, and back up to just what it was', () => {
    const scene = new Scene()
    const lights = lightsOf(scene, 'mid')
    lights.setExitLit(true)
    lights.update(0, eye, null, 0)
    const [full, glowed] = [tubes(scene).map((l) => l.intensity), glow(scene)]
    expect(Math.max(...full)).toBeGreaterThan(40)
    lights.setPower(0)
    lights.update(0, eye, null, 0)
    expect([...tubes(scene).map((l) => l.intensity), exitLight(scene).intensity, Math.max(...glow(scene))].every((v) => v === 0)).toBe(true)
    lights.setPower(1)
    lights.update(0, eye, null, 0)
    expect(tubes(scene).map((l) => l.intensity)).toEqual(full)
    expect(glow(scene)).toEqual(glowed)
    expect(exitLight(scene).intensity).toBe(EXIT)
  })

  it('does not light the exit before its time, nor while it is turned down', () => {
    const scene = new Scene()
    const lights = lightsOf(scene, 'mid')
    lights.setPower(0)
    lights.setPower(1)
    expect(exitLight(scene).intensity).toBe(0)
    // The last breaker may be thrown while the scene plays.
    lights.setPower(0)
    lights.setExitLit(true)
    expect(exitLight(scene).intensity).toBe(0)
    lights.setPower(1)
    expect(exitLight(scene).intensity).toBe(EXIT)
  })

  it('holds the lamps with nothing near them, but lights the same ones', () => {
    const scene = new Scene()
    const lights = lightsOf(scene, 'high')
    lights.setPowered(0b001)
    lights.update(0, eye, null, 0)
    const lit = () => {
      const out = new Set<number>()
      const colours = glow(scene)
      for (let i = 0; i < colours.length; i += 3) if (colours[i]! > 0) out.add(i / 3)
      return out
    }
    for (const stage of [0, 1, 2] as const) {
      lights.update(5000, eye, eye, stage)
      const hunted = lit()
      lights.update(5000, eye, null, stage)
      expect(lit()).toEqual(hunted)
      expect(hunted).toEqual(new Set(planLights(map, SEED).flatMap((f, i) => (isLit(f, stage, 0b001) ? [i] : []))))
    }
  })

  it('lends a tube with no fixture as a torch, one at most, and hangs it up again as it was', () => {
    const scene = new Scene()
    const lights = lightsOf(scene, 'mid')
    const count = scene.children.length
    // Nothing to hold it: a maze whose tubes are all burnt out but for one.
    const only = working.find((p) => !map.roomAt(p))!
    const find = lights as unknown as { findNearest: (at: unknown, lit: boolean[]) => void }
    const real = find.findNearest
    find.findNearest = function (this: { fixtures: { at: { x: number; z: number } }[] }, at, lit) {
      real.call(this, at, lit.map((on, i) => on && this.fixtures[i]!.at === only))
    }
    lights.update(0, only, null, 0)
    expect(lights.lend(new Vector3(3, 0, -4), 0, 1)).toBe(true)
    const [torch, ...more] = tubes(scene).filter((l) => l.color.getHex() === 0xfff1dc)
    expect(more).toEqual([])
    expect(torch!.intensity).toBeGreaterThan(0)
    expect([torch!.position.x, torch!.position.z]).toEqual([3, -4])
    // Along a corridor it is out before the next one, which begins 3 m to the side: on `mid` no wall stops it.
    expect(torch!.distance * Math.sin(torch!.angle)).toBeLessThan(3)
    find.findNearest = real
    lights.update(0, only, null, 0)
    const fresh = new Scene()
    lightsOf(fresh, 'mid').update(0, only, null, 0)
    const shape = (s: Scene) => tubes(s).map((l) => `${l.position.x},${l.position.z},${l.angle},${l.distance}`).sort()
    expect(shape(scene)).toEqual(shape(fresh))
    expect(tubes(scene).filter((l) => l.color.getHex() === 0xfff1dc)).toEqual([])
    expect(tubes(scene)).toHaveLength(TIERS.mid.maxActiveLights)
    expect(scene.children).toHaveLength(count)
  })

  describe('with a tube for every light', () => {
    const eye = { x: 26, z: 26 }
    const torchAt = new Vector3(24, 0, -26)
    const torches = (scene: Scene) => tubes(scene).filter((l) => l.color.getHex() === 0xfff1dc && l.intensity > 0)
    const places = (scene: Scene) => tubes(scene).filter((l) => l.color.getHex() !== 0xfff1dc && l.intensity > 0).map((l) => `${l.position.x},${l.position.z}`).sort()
    let scene: Scene
    let lights: MallLights
    let now = 0
    /** As the loop does it: the lights first, then whoever wants one. */
    const frame = (lying: boolean, at = eye) => {
      lights.update((now += 16), at, null, 0)
      lights.spare(lying)
      if (lying) lights.lend(torchAt, 0, 1)
    }
    const run = (n: number, lying: boolean) => {
      for (let i = 0; i < n; i++) frame(lying)
    }
    const make = (tier: 'high' | 'mid' | 'low') => {
      scene = new Scene()
      lights = lightsOf(scene, tier)
      run(3, false)
    }

    it.each(['high', 'mid'] as const)('has the farthest give way for as long as a torch lies there, on %s', (tier) => {
      make(tier)
      const before = places(scene)
      expect(before).toHaveLength(TIERS[tier].maxActiveLights)
      // What is in the same room counts as nearer.
      const far = (p: { x: number; z: number }) => Math.hypot(p.x - eye.x, p.z - eye.z) * (map.roomAt(p) === map.roomAt(eye) ? 0.55 : 1)
      const farthest = [...working].sort((a, b) => far(a) - far(b))[TIERS[tier].maxActiveLights - 1]!
      const last = `${farthest.x},${-farthest.z}`
      expect(before).toContain(last)
      run(30, true)
      expect(torches(scene)).toHaveLength(1)
      expect(places(scene)).not.toContain(last)
      expect(places(scene).every((p) => before.includes(p))).toBe(true)
      run(30, false)
      expect(torches(scene)).toEqual([])
      expect(places(scene)).toEqual(before)
      expect(tubes(scene)).toHaveLength(TIERS[tier].maxActiveLights)
    })

    it('lets no tube jump, neither when it gives way nor when it comes back', () => {
      /** Of each tube, how much of its light is let through, whatever that flickers like. */
      const shares = () => {
        const colours = glow(scene)
        return new Map(tubes(scene).filter((l) => l.color.getHex() !== 0xfff1dc).map((l) => {
          const i = map.lights.findIndex((p) => p.x === l.position.x && p.z === -l.position.z)
          return [i, l.intensity / colours[3 * i]!]
        }))
      }
      // Somewhere the farthest is as bright as the others, and not about to hand its light over anyway.
      const at = map.lights.find((p) => {
        make('mid')
        frame(false, p)
        return shares().size === TIERS.mid.maxActiveLights && Math.min(...shares().values()) > 0.99 * Math.max(...shares().values())
      })!
      let was = shares()
      const full = Math.max(...was.values())
      let moved = 0
      for (let i = 0; i < 80; i++) {
        frame(i >= 5 && i < 45, at)
        const now = shares()
        for (const at of new Set([...was.keys(), ...now.keys()])) {
          const step = Math.abs((now.get(at) ?? 0) - (was.get(at) ?? 0)) / full
          expect(step, `${at} in frame ${i}`).toBeLessThan(0.3)
          moved += step
        }
        was = now
      }
      expect(moved).toBeGreaterThan(1)
    })

    it('draws the shadows of the torch once, though the tubes around change lights', () => {
      let changes = 0
      for (const z of [10, 26, 42]) {
        for (const way of [1, -1]) {
          make('high')
          const from = { x: 26 - 16 * way, z }
          for (let i = 0; i < 30; i++) frame(true, from)
          const mine = torches(scene)[0]!
          mine.shadow.needsUpdate = false
          let before = places(scene).join()
          for (let d = 0; d < 32; d += 0.1) {
            frame(true, { x: from.x + way * d, z })
            expect(torches(scene)).toEqual([mine])
            if (places(scene).join() !== before) changes++
            before = places(scene).join()
          }
          expect(mine.shadow.needsUpdate).toBe(false)
        }
      }
      expect(changes).toBeGreaterThan(10)
    })

    it('never takes one of the few on low, where nothing casts shadows', () => {
      make('low')
      const before = places(scene)
      run(30, true)
      expect(torches(scene)).toEqual([])
      expect(places(scene)).toEqual(before)
    })
  })

  it('takes a lent one back with the maze', () => {
    const scene = new Scene()
    const lights = new MallLights(scene, TIERS.mid)
    lights.setMap(map, SEED)
    expect(lights.lend(new Vector3(), 0, 1)).toBe(true)
    lights.setMap(MallMap.parse(maze9), SEED)
    expect(tubes(scene).every((l) => l.intensity === 0)).toBe(true)
  })
})

describe('MallLights and the breakers', () => {
  const plan = planLights(map, SEED)
  const inRoom = (breaker: number) => plan.filter((f) => f.breaker === breaker)
  /** The brightness of the real light at a fixture, seen from under it. */
  const at = (scene: Scene, lights: MallLights, p: { x: number; z: number }, timeMs: number, stage: 0 | 1 | 2 = 0, threat: { x: number; z: number } | null = null, failing = false) => {
    lights.update(timeMs, p, threat, stage, failing)
    const light = scene.children.find((o) => o instanceof SpotLight && o.name.startsWith('tube') && o.position.x === p.x && o.position.z === -p.z)
    return (light as SpotLight | undefined)?.intensity ?? 0
  }

  it('keeps a room dark until its breaker is thrown, then stutters, then stays lit through both failures', () => {
    const scene = new Scene()
    const lights = lightsOf(scene, 'mid')
    const [mine, other] = [inRoom(1)[0]!.at, inRoom(2)[0]!.at]
    expect(at(scene, lights, mine, 0)).toBe(0)
    lights.setPowered(0b010)
    const start = Array.from({ length: 8 }, (_, i) => at(scene, lights, mine, 1000 + i * 50))
    expect(Math.min(...start)).toBeLessThan(10)
    for (const stage of [0, 1, 2] as const) {
      const steady = Array.from({ length: 40 }, (_, i) => at(scene, lights, mine, 2000 + i * 50, stage, null, true))
      expect(steady.filter((v) => v > 50).length).toBeGreaterThan(35)
    }
    expect(at(scene, lights, other, 9000)).toBe(0)
    const hunted = Array.from({ length: 40 }, (_, i) => at(scene, lights, mine, 20_000 + i * 50, 0, mine))
    expect(hunted.filter((v) => v < 30).length).toBeGreaterThan(20)
  })

  it('looks the same to who saw it thrown and to who came later', () => {
    const [a, b] = [new Scene(), new Scene()]
    const [early, late] = [lightsOf(a, 'mid'), lightsOf(b, 'mid')]
    early.setPowered(0b001)
    early.update(1000, map.lights[0]!, null, 0)
    early.setPowered(0b101)
    early.update(3000, map.lights[0]!, null, 0)
    late.setPowered(0b101)
    late.update(3100, map.lights[0]!, null, 0)
    for (const f of plan) for (const t of [9000, 9050, 9100]) expect(at(a, early, f.at, t)).toBe(at(b, late, f.at, t))
  })
})

describe('MallLights and whoever is sensitive to flashes', () => {
  const STEP = 1000 / 60
  const RANGE = 60
  type At = { x: number; z: number }
  /** By frame, the brightness of every real light and of every tube that is lit, from where `eye` stands. */
  const watch = (eye: At, ms: number, threat: (t: number) => At | null, { from = 0, failing = (_: number): boolean => false, stage = (_: number): 0 | 1 | 2 => 0, powered = (_: number): number => 0 } = {}) => {
    const scene = new Scene()
    const lights = lightsOf(scene, 'high')
    const pool = scene.children.filter((o): o is SpotLight => o instanceof SpotLight && o.name.startsWith('tube'))
    const frames: { real: number[]; tubes: number[] }[] = []
    for (let t = from; t < from + ms; t += STEP) {
      lights.setPowered(powered(t - from))
      lights.update(t, eye, threat(t - from), stage(t - from), failing(t - from))
      const { array } = (scene.getObjectByName('light tubes') as InstancedMesh).instanceColor!
      const tubes: number[] = []
      for (let i = 0; i < array.length; i += 3) tubes.push(array[i]!)
      frames.push({ real: pool.map((l) => l.intensity), tubes })
    }
    return frames
  }
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
  const brightest = (frames: { tubes: number[] }[]) => frames.reduce((most, f) => Math.max(most, ...f.tubes), 1)
  const count = (frames: { real: number[]; tubes: number[] }[], what: string) => {
    const full = brightest(frames)
    const lamps = frames[0]!.real.map((_, i) => frames.map((f) => f.real[i]!))
    const tubes = frames[0]!.tubes.map((_, i) => frames.map((f) => f.tubes[i]!))
    for (const lamp of lamps) expect(flashes(lamp, STEP, RANGE), what).toBeLessThanOrEqual(3)
    for (const tube of tubes) expect(flashes(tube, STEP, full), what).toBeLessThanOrEqual(3)
    // The nearest two, three and so on, against the range of one of them and of all.
    for (let n = 2; n <= lamps.length; n++) {
      const together = frames.map((f) => sum(f.real.slice(0, n)))
      for (const range of [RANGE, n * RANGE]) expect(flashes(together, STEP, range), `${n} lamps, ${what}`).toBeLessThanOrEqual(3)
    }
    expect(flashes(frames.map((f) => sum(f.tubes)), STEP, full), `all tubes, ${what}`).toBeLessThanOrEqual(3)
  }
  const eyes = working.filter((p) => !map.roomAt(p)).slice(0, 3)

  it('shows them no more than three in any second, however far off it is', () => {
    for (const eye of eyes) for (let d = 0; d <= 25; d += 2.5) count(watch(eye, 20_000, () => ({ x: eye.x + d, z: eye.z })), `at ${d} m`)
  })

  it('nor while it comes and goes, is lost from sight, or runs about', () => {
    const ways: [string, (eye: At) => (t: number) => At | null][] = [
      ['coming from 25 m', (eye) => (t) => ({ x: eye.x + Math.max(25 - t / 800, 0), z: eye.z })],
      ['running to and fro', (eye) => (t) => ({ x: eye.x + 8 + 7 * Math.sin(t / 230), z: eye.z })],
      ['now there, now not', (eye) => (t) => (Math.floor(t / 130) % 2 ? null : { x: eye.x + 1, z: eye.z })],
    ]
    for (const eye of eyes) for (const [what, way] of ways) count(watch(eye, 25_000, way(eye)), what)
  })

  it('nor as the lights fail, whenever in a slot that is', () => {
    for (const eye of eyes) for (let from = 0; from < 2000; from += 90) {
      count(watch(eye, 4000, () => ({ x: eye.x + 6, z: eye.z }), {
        from, failing: (t) => t >= 1500 && t < 2500, stage: (t) => (t < 2500 ? 0 : 1),
      }), `failing, from ${from}`)
    }
  })

  it('nor as a room gets its power', () => {
    map.breakers.forEach((eye, id) => {
      for (let from = 0; from < 2000; from += 90) {
        count(watch(eye, 3000, () => ({ x: eye.x + 6, z: eye.z }), { from, powered: (t) => (t < 1000 ? 0 : 1 << id) }), `room ${id}, from ${from}`)
      }
    })
  })

  it('and lets none jump or stutter for whoever asked for less, whatever the threat, the power or the lights do', () => {
    settings.reduceIntensity = true
    try {
      const eye = map.breakers[1]!
      const frames = watch(eye, 40_000, (t) => (Math.floor(t / 900) % 3 === 2 ? null : { x: eye.x + 12 + 12 * Math.sin(t / 700), z: eye.z }), {
        failing: (t) => t >= 20_000 && t < 21_000, stage: (t) => (t < 21_000 ? 0 : 1), powered: (t) => (t < 10_000 ? 0 : 0b010),
      })
      const full = brightest(frames)
      const tubes = frames[0]!.tubes.map((_, i) => frames.map((f) => f.tubes[i]! / full))
      expect(tubes.filter((xs) => Math.max(...xs) > 0.5).length).toBeGreaterThan(5)
      for (const xs of tubes) {
        for (let i = 1; i < xs.length; i++) expect(Math.abs(xs[i]! - xs[i - 1]!)).toBeLessThanOrEqual(0.05)
        expect(flashes(xs, STEP)).toBeLessThanOrEqual(1)
      }
    } finally {
      settings.reduceIntensity = false
    }
  })
})

describe('MallLights and the setting for less', () => {
  /** The largest change of any tube from one frame to the next, with the threat under it, power coming on and lights failing. */
  const roughest = (gentle: boolean) => {
    settings.reduceIntensity = gentle
    try {
      const scene = new Scene()
      const lights = lightsOf(scene, 'low')
      const eye = working[0]!
      const pool = scene.children.filter((o): o is SpotLight => o instanceof SpotLight && o.name.startsWith('tube'))
      let most = 0
      let was: number[] | null = null
      for (let t = 0; t < 8000; t += 16) {
        lights.update(t, eye, eye, 0, t > 4000 && t < 5000)
        const now = pool.map((l) => l.intensity)
        if (was) for (let i = 0; i < now.length; i++) most = Math.max(most, Math.abs(now[i]! - was[i]!))
        was = now
      }
      return most / Math.max(...was!, 1)
    } finally {
      settings.reduceIntensity = false
    }
  }

  it('lets no tube jump, and leaves the stutter to everybody else', () => {
    expect(roughest(true)).toBeLessThan(0.1)
    expect(roughest(false)).toBeGreaterThan(0.3)
  })
})

describe('MallLights from map to map', () => {
  it('keeps the same lights, and hangs only the fixtures of the last map', () => {
    const scene = new Scene()
    const lights = lightsOf(scene, 'high')
    const all = () => scene.children.filter((o) => o instanceof Light).map((o) => o.id)
    const before = all()
    lights.update(0, { x: 26, z: 26 }, null, 0)
    const other = MallMap.parse(maze9)
    lights.setMap(other, 7)
    expect(all()).toEqual(before)
    expect(scene.getObjectsByProperty('name', 'light tubes').map((o) => (o as InstancedMesh).count)).toEqual([other.lights.length])
    expect(scene.getObjectsByProperty('name', 'exit sign')).toHaveLength(1)
    lights.update(0, other.lights[0]!, null, 0)
    const at = new Set(other.lights.map((p) => `${p.x},${-p.z}`))
    for (const l of scene.children) if (l instanceof SpotLight && l.name.startsWith('tube') && l.intensity) expect(at).toContain(`${l.position.x},${l.position.z}`)
    lights.setMap(null, 0)
    lights.update(0, { x: 0, z: 0 }, null, 0)
    expect(scene.getObjectByName('fittings')).toBeUndefined()
    expect(all()).toEqual(before)
  })
})

describe('the flashlight', () => {
  it('turns after the camera, not with it', () => {
    const lights = lightsOf(new Scene(), 'low')
    const camera = new PerspectiveCamera()
    const aim = () => lights.flashlight.target.position.clone().sub(camera.position).normalize()
    lights.aimFlashlight(camera, true, 16)
    expect(aim().z).toBeCloseTo(-1, 6)
    camera.quaternion.copy(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2))
    lights.aimFlashlight(camera, true, 16)
    expect(aim().x).toBeGreaterThan(-0.6)
    for (let i = 0; i < 60; i++) lights.aimFlashlight(camera, true, 16)
    expect(aim().x).toBeCloseTo(-1, 3)
  })

  it('is dark when off', () => {
    const lights = lightsOf(new Scene(), 'low')
    lights.aimFlashlight(new PerspectiveCamera(), false, 16)
    expect(lights.flashlight.intensity).toBe(0)
  })
})

describe('warmUp', () => {
  it('has every static shadow map redrawn on the first real frame, whatever the trial frames baked', async () => {
    const scene = new Scene()
    const lights = lightsOf(scene, 'high')
    const still = scene.children.filter(
      (o): o is SpotLight => o instanceof SpotLight && o.castShadow && !o.shadow.autoUpdate && o !== lights.flashlight,
    )
    expect(still.map((l) => l.name)).toEqual(expect.arrayContaining(['tube 0', 'tube 1']))
    const order: string[] = []
    const prepare = async () => {
      order.push('prepare')
      // As three.js does once it has drawn a map.
      scene.traverse((o) => {
        if (o instanceof SpotLight) o.shadow.needsUpdate = false
      })
    }
    let stale: string[] | undefined
    await warmUp({ post: { prepare }, lights }, () => order.push('frame'), () => {
      order.push('loop')
      stale = still.filter((l) => !l.shadow.needsUpdate).map((l) => l.name)
    })
    expect(order).toEqual(['frame', 'prepare', 'loop'])
    expect(stale).toEqual([])
  })
})
