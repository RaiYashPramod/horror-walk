import maze9 from '@shared/map/maze-9.json'
import maze11 from '@shared/map/maze-11.json'
import maze13 from '@shared/map/maze-13.json'
import { describe, expect, it } from 'vitest'
import { Cutscene, wordsShown, type CameraPose } from '../src/game/cutscene'
import { exitView, keepSpectateTarget, lobbyCentre, orbit, pickSpectateTarget } from '../src/game/spectator'
import { PF_CAUGHT, PF_CONNECTED, PF_ESCAPED } from '../src/net/codec'
import { MallMap } from '../src/sim/map'
import { FACINGS, openings } from '../src/sim/openings'
import { playerSnap } from './fakeNet'

// Player 1 is the spectator, 4 has escaped. Out of id order, as the server may send them.
const players = [
  playerSnap(5, 0, 0), playerSnap(0, 0, 0), playerSnap(1, 0, 0, { flags: PF_CAUGHT | PF_CONNECTED }), playerSnap(3, 0, 0),
  playerSnap(4, 0, 0, { flags: PF_ESCAPED | PF_CONNECTED }),
]
const walk = (from: number | null, dir: 1 | -1, n: number) => {
  const seen: (number | null)[] = []
  for (let i = 0, at = from; i < n; i++) seen.push((at = pickSpectateTarget(players, at, dir)))
  return seen
}

describe('pickSpectateTarget', () => {
  it('cycles through the living both ways', () => {
    expect(walk(0, 1, 4)).toEqual([3, 5, 0, 3])
    expect(walk(0, -1, 4)).toEqual([5, 3, 0, 5])
  })

  it('starts somewhere, and moves on from someone who is out', () => {
    expect(walk(null, 1, 1)).toEqual([0])
    expect(walk(4, 1, 1)).toEqual([5])
    expect(walk(4, -1, 1)).toEqual([3])
  })

  it('stays on the only one left and is null without any', () => {
    expect(pickSpectateTarget([playerSnap(3, 0, 0)], 3, 1)).toBe(3)
    expect(pickSpectateTarget(players.slice(2, 3), 3, 1)).toBeNull()
    expect(pickSpectateTarget([], null, -1)).toBeNull()
  })
})

describe('keepSpectateTarget', () => {
  it('stays while the target is in the mall', () => {
    expect(keepSpectateTarget(players, 3)).toBe(3)
    expect(keepSpectateTarget(players, 1)).toBe(3)
    expect(keepSpectateTarget(players, null)).toBe(0)
  })
})

const pose = (): CameraPose => ({ x: 0, z: 0, height: 0, yaw: 0, pitch: 0 })

describe('orbit', () => {
  it.each([maze9, maze11, maze13])('faces the middle of the lobby and stays clear of its walls', (json) => {
    const map = MallMap.parse(json)
    const centre = lobbyCentre(map)
    const cam = pose()
    for (let t = 0; t < 120_000; t += 1000) {
      orbit(centre, t, cam)
      expect(Math.hypot(cam.x + Math.sin(cam.yaw) * 2.3 - centre.x, cam.z + Math.cos(cam.yaw) * 2.3 - centre.z)).toBeLessThan(1e-9)
      expect(map.circleBlocked(cam, 0.3, { gate: false, exit: false })).toBe(false)
    }
  })
})

describe('exitView', () => {
  it.each([maze9, maze11, maze13])('stands in the maze and looks at the exit', (json) => {
    const map = MallMap.parse(json)
    const [exit, ...more] = openings(map, 'E')
    expect(more).toEqual([])
    expect(exit!.length).toBe(4)
    const at = exitView(map, exit!, 1.65)
    expect(map.circleBlocked(at, 0.3, { gate: false, exit: false })).toBe(false)
    const d = Math.hypot(at.x - exit!.centre.x, at.z - exit!.centre.z)
    expect(d).toBeGreaterThan(1)
    expect(at.x + Math.sin(at.yaw) * d).toBeCloseTo(exit!.centre.x, 6)
    expect(at.z + Math.cos(at.yaw) * d).toBeCloseTo(exit!.centre.z, 6)
    expect(map.blocked(exit!.c + FACINGS[exit!.facing]![0], exit!.r + FACINGS[exit!.facing]![1], { gate: false, exit: false })).toBe(false)
  })
})

describe('Cutscene', () => {
  const at = (ms: number) => {
    const c = new Cutscene(1000)
    c.update(1000 + ms)
    return c
  }

  it('fades out, and in again on the exit', () => {
    expect(at(350)).toMatchObject({ atExit: false })
    expect(at(350).black).toBeCloseTo(0.5, 6)
    expect(at(700)).toMatchObject({ atExit: true, black: 1 })
    expect(at(1500)).toMatchObject({ black: 0, atExit: true })
    expect([1300, 1400].map((ms) => wordsShown(ms))).toEqual([false, true])
  })
})
