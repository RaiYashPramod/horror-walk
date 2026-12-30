// Whole games recorded from this server by `record.ts`, played again. Every message to every client has to be the same to
// the byte, and after every tick every position the same to the bit: the same inputs give the same game, and no change to
// the rules goes unnoticed.
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { expect, test } from 'vitest'
import { replay } from './recorded.ts'

const recording = (name: string): Uint8Array =>
  gunzipSync(readFileSync(new URL(`fixtures/${name}.bin.gz`, import.meta.url)))

const PHASES = ['Countdown', 'Lobby', 'Results', 'Round']

test.each([
  {
    name: 'solo-escaped', ticks: 1417, messages: 723, bytes: 30884, most_thrown: 2, most_light_stage: 0,
    most_grabs: 0, freed: 0, joined: 0, taken_over: 0, dropped: 0,
    outcomes: ['Escaped', 'InLobby', 'Inside'],
  },
  {
    name: 'solo-caught', ticks: 1455, messages: 710, bytes: 35468, most_thrown: 1, most_light_stage: 0,
    most_grabs: 3, freed: 2, joined: 0, taken_over: 0, dropped: 0,
    outcomes: ['Caught', 'InLobby', 'Inside'],
  },
  {
    name: 'solo-out-of-time', ticks: 1020, messages: 510, bytes: 24394, most_thrown: 1, most_light_stage: 0,
    most_grabs: 0, freed: 0, joined: 0, taken_over: 0, dropped: 0,
    outcomes: ['Caught', 'InLobby', 'Inside'],
  },
  {
    name: 'four-lights-fail', ticks: 2139, messages: 4362, bytes: 373740, most_thrown: 3, most_light_stage: 1,
    most_grabs: 3, freed: 3, joined: 0, taken_over: 0, dropped: 0,
    outcomes: ['Caught', 'Escaped', 'InLobby', 'Inside'],
  },
  {
    name: 'late-and-dropped', ticks: 1564, messages: 2171, bytes: 147281, most_thrown: 3, most_light_stage: 0,
    most_grabs: 1, freed: 1, joined: 1, taken_over: 1, dropped: 1,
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
