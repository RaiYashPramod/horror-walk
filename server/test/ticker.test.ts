// The ticker, its statistics and the settings.
import { describe, expect, test } from 'vitest'
import { chosen_admission, chosen_port, DEFAULT_ADMISSION, io_reason } from '../src/config.ts'
import { TICK_NS, TickStats, Ticker } from '../src/ticker.ts'

const ms = (n: number): bigint => BigInt(n) * 1_000_000n

describe('ticker', () => {
  test('ticker owes 30 steps after 1 s of Clock.Test', () => {
    let now = 0n
    const t = new Ticker(now, TICK_NS)
    let steps = 0
    for (let i = 0; i < 100; i++) {
      now += ms(10)
      steps += t.due(now)
    }
    expect(steps).toBe(30)
  })

  test('ticker caps a 10 s stall at 5 steps and resynchronises', () => {
    let now = 0n
    const t = new Ticker(now, TICK_NS)
    now += ms(10000)
    expect(t.due(now)).toBe(5)
    expect(t.due(now)).toBe(0)
    now += ms(34)
    expect(t.due(now)).toBe(1)
  })

  test('a stall of up to five ticks is caught up on in full, and keeps the schedule', () => {
    const t = new Ticker(0n, TICK_NS)
    expect(t.due(TICK_NS * 5n + 1n)).toBe(5)
    expect(t.next_ns).toBe(TICK_NS * 6n)
  })
})

describe('main', () => {
  test("main: a taken port is named as such, by either system's error number", () => {
    // Node names the error alike on both.
    expect(io_reason(Object.assign(new Error('x'), { code: 'EADDRINUSE' }))).toBe('address already in use')
    expect(io_reason(Object.assign(new Error('odd'), { code: 'EWHAT' }))).toBe('odd')
    expect(io_reason(Object.assign(new Error('x'), { code: 'EACCES' }))).toBe('permission denied')
  })

  test('main: the cost of ticks is reported once a minute, and counted anew after that', () => {
    const s = new TickStats()
    for (let i = 0; i < 1799; i++) expect(s.note(2_000n)).toBeNull()
    expect(s.note(1_802_000n)).toBe('stats: 1800 ticks, mean 3 us, worst 1802 us')
    for (let i = 0; i < 1799; i++) expect(s.note(5_000n)).toBeNull()
    expect(s.note(5_000n)).toBe('stats: 1800 ticks, mean 5 us, worst 5 us')
  })

  test('who may connect: defaults, lists of origins, and what is no such thing', () => {
    expect(chosen_admission({})).toEqual(DEFAULT_ADMISSION)
    expect(chosen_admission({ MALL_ORIGINS: '', MALL_MAX_PER_ADDR: '', MALL_TRUST_PROXY: '0' })).toEqual(DEFAULT_ADMISSION)
    expect(chosen_admission({ MALL_ORIGINS: ' https://A.com/ ,http://b.com:81,', MALL_MAX_PER_ADDR: '3', MALL_TRUST_PROXY: '1' }))
      .toEqual({ origins: new Set(['https://a.com', 'http://b.com:81']), max_per_addr: 3, trust_proxy: true })
    for (const bad of ['0', '-1', '8x', '1e2', '100000']) expect(chosen_admission({ MALL_MAX_PER_ADDR: bad })).toContain('MAX_PER_ADDR')
    for (const bad of ['a.com', '*', 'null', 'https://a.com/x', 'ftp://a.com']) expect(chosen_admission({ MALL_ORIGINS: bad })).toContain(`'${bad}'`)
  })

  test('PORT goes before MALL_PORT, and neither may be anything but a port', () => {
    expect(chosen_port({})).toBe(8787)
    expect(chosen_port({ MALL_PORT: '9000' })).toBe(9000)
    expect(chosen_port({ MALL_PORT: '9000', PORT: '80' })).toBe(80)
    for (const bad of ['', '0', '65536', '-1', '80x', '8e2']) expect(chosen_port({ PORT: bad })).toBeNull()
  })
})
