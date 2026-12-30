// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Explored } from '../src/game/explored'
import { moveStep } from '../src/sim/move'
import { Minimap, type MinimapView } from '../src/ui/minimap'
import { at, grid } from './grid'

type Call = [name: string, ...args: any[]]

/** What was drawn on each canvas. */
const drawn = new Map<HTMLCanvasElement, Call[]>()
function recorder(canvas: HTMLCanvasElement) {
  if (!drawn.has(canvas)) drawn.set(canvas, [])
  const calls = drawn.get(canvas)!
  return new Proxy({ canvas } as Record<string, unknown>, {
    get: (own, name: string) => (name in own ? own[name] : (...args: unknown[]) => void calls.push([name, ...args])),
  })
}

const map = grid(
  '##############',
  '#....#.......#',
  '#....#.......#',
  '#....#......EE',
  '#...........EE',
  '#....#......EE',
  '##############',
)
const DOORS = { gate: false, exit: false }

let minimap: Minimap
let view: MinimapView
const shown = () => document.querySelector<HTMLCanvasElement>('#minimap')!
const calls = (name?: string) => (drawn.get(shown()) ?? []).filter((c) => !name || c[0] === name)
/** The floor plan is painted on a canvas of its own. */
const plan = () => [...drawn].filter(([c]) => c !== shown()).flatMap(([, list]) => list).filter((c) => c[0] === 'fillRect')
const forget = () => drawn.forEach((list) => (list.length = 0))
const total = () => [...drawn.values()].reduce((n, list) => n + list.length, 0)

beforeEach(() => {
  drawn.clear()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return recorder(this) as never
  })
  window.innerWidth = 1440
  window.innerHeight = 900
  minimap = new Minimap(document.body)
  const explored = new Explored(map)
  explored.see(at(2, 1), DOORS)
  view = { map, explored, me: { pos: at(2, 1), yaw: 0 }, mates: [], breakers: [], exitSeen: false, doors: DOORS }
})
afterEach(() => {
  minimap.dispose()
  vi.restoreAllMocks()
})

describe('Minimap', () => {
  it('frames the arrow with the breaker the player stands at, and outlines the arrow in the dark colour', () => {
    const pos = at(2, 3)
    const half = (me: typeof pos, thrown = false) => {
      forget()
      Object.assign(view, { me: { pos: me, yaw: 0 }, breakers: [{ pos, thrown, seen: true }] })
      minimap.draw(view)
      return calls('strokeRect').at(-1)![3] / 2
    }
    // 4 px to a metre: the arrow is 11 px high.
    expect(half({ x: pos.x + 0.8, z: pos.z })).toBeGreaterThan(5.5)
    expect(half({ x: pos.x, z: pos.z }, true)).toBeGreaterThan(5.5)
    expect(half({ x: pos.x + 3, z: pos.z })).toBe(3.5)
    // The outline goes under the fill.
    expect(calls().slice(-2).map((c) => c[0])).toEqual(['stroke', 'fill'])
  })

  it('paints every cell that was seen and no other', () => {
    minimap.draw(view)
    const px = 2
    const painted = new Set<string>()
    for (const [, x, y, w, h] of plan()) {
      const [c, r] = [Math.floor(x / px), Math.floor(y / px)]
      // Nothing spills over into the next cell.
      expect([Math.ceil((x + w) / px) - 1, Math.ceil((y + h) / px) - 1]).toEqual([c, r])
      expect(view.explored.has(c, r), `${c},${r}`).toBe(true)
      painted.add(`${c},${r}`)
    }
    expect(painted.size).toBe(view.explored.cells.length)
  })

  it('adds only what is new', () => {
    minimap.draw(view)
    const before = view.explored.cells.length
    forget()
    view.explored.see(at(8, 4), DOORS)
    minimap.draw(view)
    const cells = new Set(plan().map(([, x, y]) => `${Math.floor(x / 2)},${Math.floor(y / 2)}`))
    expect(cells.size).toBe(view.explored.cells.length - before)
  })

  it('starts afresh with a new maze', () => {
    minimap.draw(view)
    view.explored.reset(map)
    view.explored.see(at(2, 1), DOORS)
    forget()
    minimap.draw(view)
    expect(plan().length).toBeGreaterThanOrEqual(view.explored.cells.length)
  })

  it('does nothing at all while nothing changes', () => {
    minimap.draw(view)
    expect(total()).toBeGreaterThan(0)
    forget()
    for (let i = 0; i < 600; i++) minimap.draw(view)
    expect(total()).toBe(0)
  })

  it('follows steps of 0.25 m and 2°, and ignores smaller ones', () => {
    minimap.draw(view)
    forget()
    view.me.pos = { x: view.me.pos.x + 0.1, z: view.me.pos.z }
    view.me.yaw = (0.9 * Math.PI) / 180
    minimap.draw(view)
    expect(total()).toBe(0)
    view.me.yaw = (3 * Math.PI) / 180
    minimap.draw(view)
    expect(total()).toBeGreaterThan(0)
    forget()
    view.me.pos = { x: view.me.pos.x + 0.25, z: view.me.pos.z }
    minimap.draw(view)
    expect(total()).toBeGreaterThan(0)
  })

  /** Which way a player who faces `yaw` really goes, by the simulation, as a unit vector. */
  const goes = (yaw: number, keys: { mx: number; mz: number }) => {
    const open = grid(...Array.from({ length: 21 }, () => '.'.repeat(21)))
    const start = { pos: at(10, 10), yaw: 0, pitch: 0, stamina: 1, winded: false, crouched: false, sprinting: false, flashlight: false }
    const units = Math.round((yaw / (2 * Math.PI)) * 65536) & 0xffff
    const { pos } = moveStep(start, { seq: 1, viewTick: 0, yaw: units, pitch: 0, buttons: 0, ...keys }, open, { gate: true, exit: true })
    const [dx, dz] = [pos.x - start.pos.x, pos.z - start.pos.z]
    const length = Math.hypot(dx, dz)
    expect(length).toBeGreaterThan(0)
    return { x: dx / length, z: dz / length }
  }
  const lastTransform = (before: string) => {
    const i = calls().findIndex((c) => c[0] === before)
    return calls().slice(0, i).findLast((k) => k[0] === 'setTransform')!.slice(1) as number[]
  }

  it.each([0, 1, 2.5, 5])('keeps ahead up and right right at yaw %s', (yaw) => {
    view.me.yaw = yaw
    minimap.draw(view)
    const [a, b, c, d, e, f] = lastTransform('drawImage') as [number, number, number, number, number, number]
    const place = (x: number, z: number) => [a * x * 4 + c * z * 4 + e, b * x * 4 + d * z * 4 + f]
    const { x, z } = view.me.pos
    const near = (got: number[], want: number[]) => want.forEach((v, k) => expect(got[k]).toBeCloseTo(v, 1))
    const [ahead, right] = [goes(yaw, { mx: 0, mz: 127 }), goes(yaw, { mx: 127, mz: 0 })]
    near(place(x, z), [66, 66])
    near(place(x + 5 * ahead.x, z + 5 * ahead.z), [66, 46])
    near(place(x + 5 * right.x, z + 5 * right.z), [86, 66])
  })

  it.each([0, 1, 2.5, 5])('points the arrow on the large map where the player goes at yaw %s', (yaw) => {
    minimap.setLarge(true)
    view.me.yaw = yaw
    minimap.draw(view)
    const [a, b, c, d] = lastTransform('drawImage') as [number, number, number, number]
    const ahead = goes(yaw, { mx: 0, mz: 127 })
    const onMap = [a * ahead.x + c * ahead.z, b * ahead.x + d * ahead.z]
    const [, turned] = calls('rotate').at(-1)!
    const [, tipX, tipY] = calls('moveTo').at(-1)!
    expect([tipX, Math.sign(tipY)]).toEqual([0, -1])
    const tip = [Math.sin(turned), -Math.cos(turned)]
    const scale = Math.hypot(onMap[0]!, onMap[1]!)
    expect(tip[0]).toBeCloseTo(onMap[0]! / scale, 2)
    expect(tip[1]).toBeCloseTo(onMap[1]! / scale, 2)
  })

  it('draws smaller marks on the smaller map', () => {
    const marks = () => {
      const [, , tip] = calls('moveTo').at(-1)!
      const lines = calls('lineTo').slice(-3)
      return [2 * lines[0]![1], lines[0]![2] - tip, 2 * calls('arc').at(-1)![3]]
    }
    view.mates = [{ pos: at(3, 2), state: 'alive' }]
    minimap.draw(view)
    expect(marks()).toEqual([9, 11, 6])
    window.innerHeight = 360
    window.dispatchEvent(new Event('resize'))
    minimap.draw(view)
    expect(marks()).toEqual([7, 9, 4])
  })

  it('draws a breaker only once it was seen, and fills it once thrown', () => {
    const breaker = { pos: at(4, 1), thrown: false, seen: false }
    view.breakers = [breaker]
    minimap.draw(view)
    const marks = () => [calls('strokeRect').length, calls('fillRect').length]
    expect(marks()).toEqual([0, 0])
    breaker.seen = true
    forget()
    minimap.draw(view)
    expect(marks()).toEqual([1, 0])
    breaker.thrown = true
    forget()
    minimap.draw(view)
    expect(marks()).toEqual([1, 1])
  })

  it('draws the exit only once it was seen', () => {
    minimap.draw(view)
    const before = calls('stroke').length
    view.exitSeen = true
    forget()
    minimap.draw(view)
    expect(calls('stroke').length).toBe(before + 1)
  })

  it('shows a living mate as a dot, a lost one as a ring, and not one who is out of the maze', () => {
    const count = () => [calls('arc').length, calls('fill').length, calls('stroke').length]
    minimap.draw(view)
    const alone = count()
    const more = () => count().map((n, i) => n - alone[i]!)
    const mate = { pos: at(3, 2), state: 'alive' as 'alive' | 'out' | 'escaped' }
    view.mates = [mate]
    forget()
    minimap.draw(view)
    expect(more()).toEqual([1, 1, 0])
    mate.state = 'out'
    forget()
    minimap.draw(view)
    expect(more()).toEqual([1, 0, 1])
    mate.state = 'escaped'
    forget()
    minimap.draw(view)
    expect(more()).toEqual([0, 0, 0])
  })

  it('has room for nothing about the ghost', () => {
    minimap.draw(view)
    forget()
    minimap.draw({ ...view, entity: { x: 1, z: 1 } } as MinimapView)
    expect(total()).toBe(0)
  })

  it('fits everything seen when large, with the map standing still', () => {
    minimap.draw(view)
    minimap.setLarge(true)
    forget()
    view.me.yaw = 2
    minimap.draw(view)
    expect(shown().classList).toContain('large')
    expect(shown().width).toBe(540)
    const [, a, b, c, d, e, f] = calls('setTransform').find((k) => k[4] < 0)!
    expect([b, c]).toEqual([0, 0])
    const { c0, r0, c1, r1 } = view.explored.bounds
    const cell = Math.max(...plan().map(([, , , w]) => w))
    for (const [col, row] of [[c0, r0], [c1 + 1, r1 + 1]] as const) {
      for (const v of [a * col * cell + e, d * row * cell + f]) {
        expect(v).toBeGreaterThanOrEqual(0)
        expect(v).toBeLessThanOrEqual(540)
      }
    }
  })

  it('is 104 px on a phone, and sharp up to twice the pixels', () => {
    minimap.draw(view)
    expect(shown().width).toBe(132)
    vi.stubGlobal('devicePixelRatio', 3)
    window.innerHeight = 360
    window.dispatchEvent(new Event('resize'))
    minimap.draw(view)
    expect(shown().width).toBe(208)
    vi.unstubAllGlobals()
  })
})
