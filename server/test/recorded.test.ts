// Whole games recorded from the original server, played again here. Every message to every client
// has to be the same to the byte, and after every tick every position the same to the bit.
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { expect, test } from 'vitest'
import { replay } from './recorded.ts'

const recording = (name: string): Uint8Array =>
  gunzipSync(readFileSync(new URL(`fixtures/${name}.bin.gz`, import.meta.url)))

const PHASES = ['Countdown', 'Lobby', 'Results', 'Round']

test.each([
  {
    name: 'solo-escaped', ticks: 1116, messages: 574, bytes: 22859, most_thrown: 2, most_light_stage: 0,
    outcomes: ['Escaped', 'InLobby', 'Inside'],
  },
  {
    name: 'solo-caught', ticks: 1151, messages: 611, bytes: 27461, most_thrown: 1, most_light_stage: 0,
    outcomes: ['Caught', 'InLobby', 'Inside'],
  },
  {
    name: 'solo-out-of-time', ticks: 1026, messages: 562, bytes: 30053, most_thrown: 1, most_light_stage: 0,
    outcomes: ['Caught', 'InLobby', 'Inside'],
  },
  {
    name: 'four-lights-fail', ticks: 1591, messages: 3352, bytes: 275362, most_thrown: 3, most_light_stage: 1,
    outcomes: ['Caught', 'Escaped', 'InLobby', 'Inside'],
  },
])('recorded: $name goes as it was recorded', ({ name, outcomes, ...counts }) => {
  const { phases, outcomes: had, ...rest } = replay(recording(name))
  expect(rest).toEqual(counts)
  expect([...phases].sort()).toEqual(PHASES)
  expect([...had].sort()).toEqual(outcomes)
})

test('recorded: a single changed bit is noticed', () => {
  const changed = recording('solo-escaped')
  // In the state after the last tick: the player's x.
  const i = changed.length - 10
  changed[i] = changed[i]! ^ 1
  expect(() => replay(changed)).toThrow(/ of 0: /)
})
