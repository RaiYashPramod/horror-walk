// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlayerHud } from '../src/game/playerHud'
import { DesktopInput } from '../src/input/desktop'
import { TouchInput } from '../src/input/touch'
import { PF_ALIVE, PF_CAUGHT, PF_ESCAPED, type PlayerSnap } from '../src/net/codec'
import { MallMap } from '../src/sim/map'
import { at, grid } from './grid'

const map = grid('#########', '#...#...#', '#...#..EE', '#...#...#', '#########')
const player = (id: number, flags: number, c: number, r: number) => ({ id, flags, ...at(c, r), yaw: 0, pitch: 0 }) as PlayerSnap

let hud: PlayerHud
let canvas: HTMLElement
const minimap = () => document.querySelector<HTMLElement>('#minimap')!
const shown = () => !minimap().classList.contains('gone')
const large = () => minimap().classList.contains('large')
const lockTo = (target: Element | null) => {
  Object.defineProperty(document, 'pointerLockElement', { value: target, configurable: true })
  document.dispatchEvent(new Event('pointerlockchange'))
}
const press = (code: string, type = 'keydown') => window.dispatchEvent(new KeyboardEvent(type, { code, cancelable: true }))

let input: DesktopInput | TouchInput
const start = (make: () => DesktopInput | TouchInput) => {
  input = make()
  hud = new PlayerHud(input)
  hud.newMaze(map)
  hud.view.me.pos = at(1, 1)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  canvas = document.body.appendChild(document.createElement('div'))
  canvas.requestPointerLock = vi.fn(async () => lockTo(canvas))
  document.exitPointerLock = vi.fn(() => lockTo(null))
  start(() => new DesktopInput(canvas))
})
afterEach(() => {
  hud.dispose()
  input.dispose()
  canvas.remove()
  lockTo(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('PlayerHud', () => {
  it('sees through the eyes of the living, five times a second', () => {
    const see = vi.spyOn(hud.view.explored, 'see')
    hud.setMates([player(1, PF_ALIVE, 1, 1), player(2, PF_ALIVE, 5, 1), player(3, PF_CAUGHT, 5, 3), player(4, PF_ESCAPED, 5, 3), player(5, 0, 5, 3)], 1)
    expect(hud.view.mates.map((m) => m.state)).toEqual(['alive', 'out', 'escaped'])
    for (let ms = 0; ms < 1000; ms += 10) {
      hud.view.now = ms
      hud.update(true)
    }
    expect(see).toHaveBeenCalledTimes(5 * 2)
    expect([hud.view.explored.has(5, 1), hud.view.exitSeen]).toEqual([true, true])
  })

  it('knows a breaker once its place has been seen, and forgets all in a new round', () => {
    hud.view.breakers = [{ pos: at(2, 2), thrown: false, seen: false }, { pos: at(6, 2), thrown: false, seen: false }]
    hud.update(true)
    expect(hud.view.breakers.map((b) => b.seen)).toEqual([true, false])
    hud.newMaze(map)
    expect(hud.view.explored.has(1, 1)).toBe(false)
  })

  describe('given a maze again', () => {
    const seeded = (seed: number, ...rows: string[]) => MallMap.parse({ seed, cell: 0.5, w: rows[0]!.length, h: rows.length, rows })
    const ROWS = ['##########', '#.B.#..B.#', '#........#', '#...#...EE', '#...#...EE', '##########']
    const seen = () => ({ cells: [...hud.view.explored.cells], exit: hud.view.exitSeen, breakers: hud.view.breakers.map((b) => b.seen) })
    /** Has seen the first breaker and the exit, but not the second breaker. */
    const explore = (map: MallMap) => {
      hud.newMaze(map)
      hud.view.me.pos = at(1, 2)
      hud.update(true)
      hud.view.explored.see(at(8, 2), hud.view.doors)
      hud.view.breakers[0]!.thrown = true
      hud.view.now = 1000
      hud.update(true)
      hud.view.breakers[1]!.seen = false
      hud.setHold(1, 0.5, undefined)
      hud.setLarge(true)
      return seen()
    }

    it('keeps what was seen of it after a reconnect, but not what was thrown, held or enlarged', () => {
      const before = explore(seeded(7, ...ROWS))
      expect([before.cells.length > 10, before.exit, before.breakers]).toEqual([true, true, [true, false]])
      const again = seeded(7, ...ROWS)
      hud.newMaze(again)
      expect(hud.view.map).toBe(again)
      expect(seen()).toEqual(before)
      expect([hud.view.breakers.some((b) => b.thrown), hud.view.hold, large(), shown()]).toEqual([false, null, false, false])
      // And goes on from there.
      hud.update(true)
      expect(hud.view.explored.cells.length).toBeGreaterThanOrEqual(before.cells.length)
    })

    it.each([
      ['has another seed', seeded(8, ...ROWS)],
      ['has another size', seeded(7, ...ROWS, '##########')],
    ])('forgets it all if the maze %s', (_, next) => {
      explore(seeded(7, ...ROWS))
      hud.newMaze(next)
      expect(seen()).toEqual({ cells: [], exit: false, breakers: [false, false] })
    })

    it('takes no two mazes without a seed for the same', () => {
      explore(seeded(0, ...ROWS))
      hud.newMaze(seeded(0, ...ROWS))
      expect(seen()).toEqual({ cells: [], exit: false, breakers: [false, false] })
    })
  })

  it('takes the breakers from the maze, and clears everything for the next one', () => {
    hud.newMaze(grid('#####', '#.B.#', '#####'))
    const { view } = hud
    expect(view.breakers).toEqual([{ pos: at(2, 1), thrown: false, seen: false }])
    view.needed = 3
    view.breakers[0]!.thrown = true
    view.timeLeftS = 100
    hud.setHold(0, 0.5, undefined)
    hud.setLarge(true)
    hud.update(true)
    expect([view.thrown, view.breakers[0]!.seen, view.explored.cells.length]).toEqual([1, true, 3])
    hud.newMaze(grid('#######', '#.B.B.#', '#######'))
    expect([view.breakers.length, view.breakers.some((b) => b.thrown || b.seen), view.hold, view.exitSeen, view.explored.cells.length])
      .toEqual([2, false, null, false, 0])
    expect(large()).toBe(false)
  })

  it('has the ring for the breaker in reach, full once that one is thrown and not when another is', () => {
    const ring = () => {
      const { hidden, classList } = document.getElementById('hud-hold')!
      return hidden ? 'none' : classList.contains('done') ? 'done' : 'held'
    }
    const step = (now: number, ...hold: Parameters<PlayerHud['setHold']>) => {
      hud.view.now = now
      hud.setHold(...hold)
      hud.update(true)
      return ring()
    }
    hud.view.timeLeftS = 100
    expect(step(0, -1, 0, undefined)).toBe('none')
    expect(step(10, 1, 0.5, undefined)).toBe('held')
    expect(step(20, 1, 0.5, 0)).toBe('held')
    // Walked away.
    expect(step(30, -1, 0, 0)).toBe('none')
    expect(step(40, 1, 0.98, 0)).toBe('held')
    expect(step(50, -1, 0, 1)).toBe('done')
    expect(step(1000, -1, 0, 1)).toBe('none')
  })

  it('leaves nothing on the screen once it is off', () => {
    Object.assign(hud.view, { timeLeftS: 100, stamina: 1, needed: 3, hold: 0.5 })
    hud.setMates([player(2, PF_ALIVE, 5, 1)], 1)
    hud.update(true)
    hud.hud.setHint(true)
    hud.pause.open()
    hud.off()
    expect([shown(), hud.pause.isOpen]).toEqual([false, false])
    for (const id of ['hud-top', 'hud-stamina', 'hud-hold', 'hud-hint']) expect(document.getElementById(id)!.hidden, id).toBe(true)
    expect(document.getElementById('hud-strip')!.childElementCount).toBe(0)
  })

  it('does not grow or shrink the list of mates while nobody comes or goes', () => {
    const both = [player(2, PF_ALIVE, 5, 1), player(3, PF_ALIVE, 5, 3)]
    hud.setMates(both, 1)
    const { mates } = hud.view
    const [first, second] = mates
    const lengths = vi.fn()
    hud.view.mates = new Proxy(mates, { set: (list, key, value) => (key === 'length' && lengths(value), Reflect.set(list, key, value)) })
    hud.setMates(both, 1)
    expect(lengths).not.toHaveBeenCalled()
    expect([mates[0] === first, mates[1] === second]).toEqual([true, true])
    hud.setMates(both.slice(1), 1)
    expect(mates).toHaveLength(1)
  })

  it('has a map only for whoever is playing, and never brings a large one into the next round', () => {
    lockTo(canvas)
    hud.update(false)
    press('Tab')
    expect([shown(), large()]).toEqual([false, false])
    hud.update(true)
    press('Tab')
    expect([shown(), large()]).toEqual([true, true])
    hud.update(false)
    expect([shown(), large()]).toEqual([false, false])
    hud.update(true)
    expect(large()).toBe(false)
    press('Tab')
    hud.newMaze(map)
    hud.update(true)
    expect([shown(), large()]).toEqual([true, false])
  })

  it('goes on when the player clicks the game beside the open menu, with one request for the pointer', () => {
    hud.pause.open()
    vi.advanceTimersByTime(1000)
    canvas.click()
    expect(canvas.requestPointerLock).toHaveBeenCalledOnce()
    expect([hud.pause.isOpen, input.active]).toEqual([false, true])
    press('KeyW')
    expect(input.sample(1).mz).toBe(127)
  })

  it('is never locked with the menu open', () => {
    lockTo(canvas)
    press('Escape')
    expect([hud.pause.isOpen, input.active]).toEqual([true, false])
    // A request from before the menu opened may be granted only now.
    lockTo(canvas)
    expect([hud.pause.isOpen, document.pointerLockElement]).toEqual([true, null])
  })

  it('puts the map away behind the menu, but goes on exploring', () => {
    hud.update(true)
    hud.pause.open()
    hud.view.me.pos = at(5, 1)
    hud.view.now = 1000
    hud.view.timeLeftS = 30
    hud.update(true)
    expect([shown(), hud.view.explored.has(5, 1)]).toEqual([false, true])
    expect(document.getElementById('hud')!.classList).toContain('paused')
    expect(document.getElementById('pause-time')!.textContent).toBe('00:30')
    hud.pause.close()
    hud.update(true)
    expect(shown()).toBe(true)
  })

  it('has no map button on a phone until there is a map', () => {
    hud.dispose()
    input.dispose()
    start(() => new TouchInput(canvas))
    const button = canvas.querySelector<HTMLElement>('[data-role="map"]')!
    expect(button.style.display).toBe('none')
    hud.update(true)
    expect(button.style.display).toBe('flex')
    button.click()
    expect(large()).toBe(true)
    hud.update(false)
    expect([button.style.display, large()]).toEqual(['none', false])
    hud.update(true)
    expect(large()).toBe(false)
  })
})
