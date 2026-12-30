import { expect, test } from 'vitest'
import {
  history_clamp_view, history_entity_at, history_new, history_player_at, history_record, type History,
} from '../src/history.ts'
import type { Vec2 } from '../src/map.ts'
import { at as spot } from './helpers.ts'

const U32_MAX = 0xffffffff

/** Where the entity stands at `tick` in these tests. */
const entity_on = (tick: number): Vec2 => spot(tick, tick + 0.5)

/** Records ticks `from..=to`: the entity at `entity_on`, player 7 at (tick, 2), player 9 at (3, tick). */
function record_span(h: History, from: number, to: number): void {
  for (let t = from; t <= to; t++) history_record(h, t, entity_on(t), [[7, spot(t, 2)], [9, spot(3, t)]])
}

function expect_entity(h: History, tick: number, now: number, want: Vec2): void {
  expect(history_entity_at(h, tick, now)).toEqual(want)
}

function expect_player(h: History, id: number, tick: number, now: number, want: Vec2): void {
  expect(history_player_at(h, id, tick, now)).toEqual(want)
}

function expect_no_player(h: History, id: number, tick: number, now: number): void {
  expect(history_player_at(h, id, tick, now)).toBeNull()
}

test('each of the last 30 ticks returns what was recorded', () => {
  const h = history_new()
  record_span(h, 1, 100)
  for (let t = 70; t <= 100; t++) {
    expect_entity(h, t, 100, entity_on(t))
    expect_player(h, 7, t, 100, spot(t, 2))
    expect_player(h, 9, t, 100, spot(3, t))
  }
})

test('clamp_view keeps the tick within 30 of now', () => {
  expect(history_clamp_view(100, 100)).toBe(100)
  expect(history_clamp_view(101, 100)).toBe(100)
  expect(history_clamp_view(U32_MAX, 100)).toBe(100)
  expect(history_clamp_view(70, 100)).toBe(70)
  expect(history_clamp_view(69, 100)).toBe(70)
  expect(history_clamp_view(0, 100)).toBe(70)
})

test('clamp_view does not underflow early in a match', () => {
  expect(history_clamp_view(0, 0)).toBe(0)
  expect(history_clamp_view(0, 5)).toBe(0)
  expect(history_clamp_view(3, 5)).toBe(3)
  expect(history_clamp_view(9, 5)).toBe(5)
  expect(history_clamp_view(0, 30)).toBe(0)
  expect(history_clamp_view(0, 31)).toBe(1)
  expect(history_clamp_view(0, U32_MAX)).toBe(U32_MAX - 30)
})

test('a view tick in the future reads now', () => {
  const h = history_new()
  record_span(h, 1, 100)
  expect_entity(h, U32_MAX, 100, entity_on(100))
  expect_player(h, 7, 101, 100, spot(100, 2))
})

test('a view tick older than 30 reads now - 30', () => {
  const h = history_new()
  record_span(h, 1, 100)
  expect_entity(h, 0, 100, entity_on(70))
  expect_player(h, 7, 69, 100, spot(70, 2))
})

test('view tick 0 at tick 5', () => {
  const h = history_new()
  record_span(h, 0, 5)
  expect_entity(h, 0, 5, entity_on(0))
  expect_player(h, 7, 0, 5, spot(0, 2))
})

test('the ring stays correct after 1000 records', () => {
  const h = history_new()
  record_span(h, 0, 999)
  for (let t = 969; t <= 999; t++) {
    expect_entity(h, t, 999, entity_on(t))
    expect_player(h, 9, t, 999, spot(3, t))
  }
  expect_entity(h, 0, 999, entity_on(969))
})

test('nothing recorded gives the origin and no player', () => {
  const h = history_new()
  expect_entity(h, 0, 0, spot(0, 0))
  expect_entity(h, 500, 900, spot(0, 0))
  // Tick 0 must not match an empty slot.
  expect_no_player(h, 0, 0, 0)
})

test('an unrecorded tick gives the latest entity and no player', () => {
  const h = history_new()
  record_span(h, 10, 12)
  expect_entity(h, 0, 12, entity_on(12))
  expect_no_player(h, 7, 0, 12)
  // Ticks 13..=15 were skipped.
  record_span(h, 16, 16)
  expect_entity(h, 14, 16, entity_on(16))
  expect_no_player(h, 7, 14, 16)
  expect_entity(h, 11, 16, entity_on(11))
})

test('a slot left from an earlier lap is not returned', () => {
  const h = history_new()
  record_span(h, 8, 8)
  // Tick 40 shares tick 8's slot and was never recorded.
  record_span(h, 41, 41)
  expect_entity(h, 40, 41, entity_on(41))
  expect_no_player(h, 7, 40, 41)
})

test('unknown player id is none', () => {
  const h = history_new()
  record_span(h, 1, 10)
  expect_no_player(h, 0, 10, 10)
  expect_no_player(h, 8, 10, 10)
  expect_no_player(h, 255, 10, 10)
})

test('a player who left has no record at later ticks', () => {
  const h = history_new()
  record_span(h, 1, 1)
  history_record(h, 2, spot(0, 0), [[9, spot(4, 4)]])
  expect_no_player(h, 7, 2, 2)
  expect_player(h, 9, 2, 2, spot(4, 4))
  expect_player(h, 7, 1, 2, spot(1, 2))
})

test('players past the fourth are ignored', () => {
  const h = history_new()
  history_record(h, 1, spot(0, 0), [
    [200, spot(1, 0)], [201, spot(2, 0)], [202, spot(3, 0)], [203, spot(4, 0)], [204, spot(5, 0)], [205, spot(6, 0)],
  ])
  expect_player(h, 200, 1, 1, spot(1, 0))
  expect_player(h, 203, 1, 1, spot(4, 0))
  expect_no_player(h, 204, 1, 1)
  expect_no_player(h, 205, 1, 1)
})

// Allocation cannot be counted here; what can be seen is that the ring's slots are reused.
test('recording and reading do not allocate', () => {
  const h = history_new()
  const slots = [...h.frames]
  const lists = slots.map(({ ids, spots }) => ({ ids, spots }))
  for (let t = 0; t < 100; t++) {
    history_record(h, t, entity_on(t), [[1, spot(1, 1)]])
    history_entity_at(h, t, t)
    history_player_at(h, 1, t, t)
  }
  expect_player(h, 1, 99, 99, spot(1, 1))
  for (const [i, frame] of h.frames.entries()) {
    expect(frame).toBe(slots[i])
    expect(frame.ids).toBe(lists[i]!.ids)
    expect(frame.spots).toBe(lists[i]!.spots)
  }
})
