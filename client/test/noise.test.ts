import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BREAKER_NOISE, CROUCH_NOISE, NoiseLevel, noiseRadius, SPRINT_NOISE, WAKE_RADIUS, WALK_NOISE } from '../src/sim/noise'
import { ESCAPES, STRUGGLE_TICKS } from '../src/net/codec'
import { BTN_STRUGGLE } from '../src/sim/types'
import { standing } from './fakeNet'

/** The server's own source. Not a literal import: it is not this project's to type-check. */
const server = (name: string): Promise<Record<string, any>> => import(/* @vite-ignore */ join(import.meta.dirname, `../../server/src/${name}.ts`))

describe('how far one is heard', () => {
  it('is what the server says, in every stance, moving or not', async () => {
    const { noise_of } = await server('senses')
    for (const crouched of [false, true]) {
      for (const sprinting of [false, true]) {
        for (const moved of [false, true]) {
          const p = { ...standing(1, 2), crouched, sprinting }
          expect(noiseRadius(p, moved), JSON.stringify({ crouched, sprinting, moved })).toBe(noise_of(p, moved)?.radius ?? 0)
        }
      }
    }
  })

  it('has the server\'s numbers', async () => {
    const [senses, entity, round, struggle, codec] = await Promise.all(['senses', 'entity', 'round', 'struggle', 'codec'].map(server))
    expect([CROUCH_NOISE, WALK_NOISE, SPRINT_NOISE]).toEqual([senses!.SENSES_CROUCH_NOISE, senses!.SENSES_WALK_NOISE, senses!.SENSES_SPRINT_NOISE])
    expect([WAKE_RADIUS, BREAKER_NOISE]).toEqual([entity!.ENTITY_WAKE_RADIUS, round!.BREAKER_NOISE])
    expect([STRUGGLE_TICKS, ESCAPES]).toEqual([struggle!.STRUGGLE_TICKS, struggle!.STRUGGLE_PRESSES.length])
    expect(BTN_STRUGGLE).toBe(codec!.BTN_STRUGGLE)
  })
})

describe('NoiseLevel', () => {
  it('does not flicker while a key is tapped, and is silent soon after', () => {
    const level = new NoiseLevel()
    const seen = new Set<number>()
    for (let ms = 0; ms < 2000; ms += 10) {
      if (Math.floor(ms / 100) % 3 === 0) level.add(WALK_NOISE, ms)
      const shown = level.update(ms)
      if (ms > 100) seen.add(shown)
    }
    expect([...seen]).toEqual([WALK_NOISE])
    expect(level.update(2600)).toBe(0)
  })

  it('goes up at once and down in steps, but changes no more than ten times a second', () => {
    const level = new NoiseLevel()
    level.add(SPRINT_NOISE, 0)
    expect(level.update(0)).toBe(SPRINT_NOISE)
    let changes = 0
    let was = SPRINT_NOISE
    for (let ms = 0; ms < 3000; ms += 5) {
      level.add([CROUCH_NOISE, WALK_NOISE, SPRINT_NOISE][ms % 3]!, ms, 5)
      const shown = level.update(ms)
      if (shown !== was) changes++
      was = shown
    }
    expect(changes).toBeLessThanOrEqual(30)
  })

  it('shows a bang for a second over whatever else there is, and then that again', () => {
    const level = new NoiseLevel()
    level.bang(BREAKER_NOISE, 0)
    const shown = [0, 500, 990, 1000, 1300].map((ms) => {
      level.add(WALK_NOISE, ms)
      return level.update(ms)
    })
    expect(shown).toEqual([30, 30, 30, 6, 6])
    level.reset()
    expect(level.update(1400)).toBe(0)
  })
})
