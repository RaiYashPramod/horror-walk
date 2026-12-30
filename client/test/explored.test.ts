import { describe, expect, it } from 'vitest'
import { Explored } from '../src/game/explored'
import { at, grid } from './grid'

const SHUT = { gate: false, exit: false }
const OPEN = { gate: true, exit: true }

describe('Explored', () => {
  const rooms = grid('##########', '#...#....#', '#...#....#', '#...#....#', '##########')

  it('marks what is in plain sight, and neither walls nor what is behind them', () => {
    const seen = new Explored(rooms)
    expect(seen.see(at(1, 1), SHUT)).toBe(true)
    for (let r = 0; r < 5; r++) for (let c = 0; c < 10; c++) expect(seen.has(c, r), `${c},${r}`).toBe(c >= 1 && c <= 3 && r >= 1 && r <= 3)
  })

  it('sees 7 m and no further', () => {
    const hall = grid('#'.repeat(30), `#${'.'.repeat(28)}#`, '#'.repeat(30))
    const seen = new Explored(hall)
    seen.see(at(1, 1), SHUT)
    expect([seen.has(15, 1), seen.has(16, 1)]).toEqual([true, false])
  })

  it('does not see round a corner', () => {
    const bend = grid('#######', '#.....#', '#.###.#', '#.###.#', '#.###.#', '#######')
    const seen = new Explored(bend)
    seen.see(at(1, 4), SHUT)
    expect([seen.has(1, 1), seen.has(5, 1), seen.has(5, 4)]).toEqual([true, false, false])
  })

  it('counts a new version only when something new was seen', () => {
    const seen = new Explored(rooms)
    seen.see(at(2, 2), SHUT)
    const { version } = seen
    expect(seen.see(at(2, 2), SHUT)).toBe(false)
    expect(seen.version).toBe(version)
    expect(seen.see(at(6, 2), SHUT)).toBe(true)
    expect(seen.version).toBeGreaterThan(version)
  })

  it('forgets everything for a new maze, and never reuses a version', () => {
    const seen = new Explored(rooms)
    seen.see(at(2, 2), SHUT)
    const { version, cells } = seen
    seen.reset(rooms)
    expect([seen.has(2, 2), seen.cells.length]).toEqual([false, 0])
    expect(seen.version).toBeGreaterThan(version)
    expect(seen.cells).not.toBe(cells)
  })

  it('looks through a door only while it is open', () => {
    const door = grid('########', '#..G...#', '########')
    const seen = new Explored(door)
    seen.see(at(1, 1), SHUT)
    expect([seen.has(3, 1), seen.has(5, 1)]).toEqual([false, false])
    seen.see(at(1, 1), OPEN)
    expect([seen.has(3, 1), seen.has(5, 1)]).toEqual([true, true])
  })

  it('knows the exit once it has been in sight, shut or open', () => {
    const way = grid('#########', '#...#..EE', '#...#..EE', '#......EE', '#########')
    const seen = new Explored(way)
    seen.see(at(1, 1), SHUT)
    expect(seen.exitSeen).toBe(false)
    seen.see(at(5, 2), SHUT)
    expect([seen.exitSeen, seen.has(7, 2)]).toEqual([true, false])
    seen.reset(way)
    expect(seen.exitSeen).toBe(false)
  })

  it('knows how far it reaches, and survives a place off the map', () => {
    const seen = new Explored(rooms)
    expect(seen.see({ x: NaN, z: 1e9 }, SHUT)).toBe(false)
    seen.see(at(6, 2), SHUT)
    expect(seen.bounds).toEqual({ c0: 5, r0: 1, c1: 8, r1: 3 })
  })
})
