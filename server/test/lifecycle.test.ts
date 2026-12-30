// The maze from one lobby to the next: when a new one is made, for how many players, and who is sent it.
import { expect, test } from 'vitest'
import { Bytes } from '../src/bytes.ts'
import { BTN_INTERACT, encode_map_data } from '../src/codec.ts'
import { entity_enter, entity_head_for, entity_step } from '../src/entity.ts'
import { PLAYER, cell_of, dist, kind_of, line_clear } from '../src/map.ts'
import { maze_ascii } from '../src/maze.ts'
import { maze_valid } from '../src/maze_check.ts'
import { find_path, path_centre } from '../src/path.ts'
import { ROUND_TICKS, round_doors } from '../src/round.ts'
import { World } from '../src/world.ts'
import {
  lifecycle_test_sizes, world_test_closed, world_test_entity, world_test_input, world_test_join, world_test_kinds,
  world_test_knock, world_test_look, world_test_send, world_test_step, world_test_steps, world_test_welcomes,
} from './world_helpers.ts'

test('lifecycle: the server starts in a valid maze of 11 blocks, which every newcomer is sent', () => {
  const w = World.new(7n, 0n)
  expect(maze_valid(w.map)).toBe(true)
  expect(w.map.w).toBe(88)
  const out = world_test_knock(w, 1, 1)
  expect(world_test_kinds(out, 1)).toBe('WRM')
  expect(lifecycle_test_sizes(out, 1)).toEqual([88])
  expect(w.players[0]!.st.pos.x).toBe(w.map.spawns[0]!.x)
  // Another start gives another maze.
  expect(maze_ascii(World.new(8n, 0n).map)).not.toBe(maze_ascii(w.map))
})

test('lifecycle: the maze and the breakers needed fit the number of players at the start', () => {
  const sizes = [72, 88, 88, 104]
  for (let n = 1; n <= 4; n++) {
    const w = World.new(7n, 0n)
    for (let i = 0; i < n; i++) world_test_join(w, i + 1, i + 1)
    // Something is waiting, and someone is not where they started.
    w.players[0]!.st.pos = w.map.spawns[3]!
    for (let seq = 1; seq <= 5; seq++) world_test_send(w, 1, world_test_input(seq, 0, 0, 127, 0, 0, 0))
    const out = world_test_send(w, 1, [4])
    const size = sizes[n - 1]!
    const changed = size !== 88
    for (let conn = 1; conn <= n; conn++) {
      // The new maze comes before the countdown's first event.
      expect(world_test_kinds(out, conn)).toBe(changed ? 'ME' : 'E')
      if (changed) expect(lifecycle_test_sizes(out, conn)).toEqual([size])
    }
    expect(w.map.w).toBe(size)
    expect(maze_valid(w.map)).toBe(true)
    expect(w.round.phase).toBe('Countdown')
    for (let i = 0; i < n; i++) expect(dist(w.players[i]!.st.pos, w.map.spawns[i]!)).toBeLessThan(0.001)
    expect(w.players[0]!.queue.length).toBe(changed ? 0 : 5)
    if (changed) expect(world_test_look(w, 1).ack_seq).toBe(5)
    expect(world_test_look(w, 1).needed).toBe(n === 1 ? 2 : 3)
    // Nobody can get out of the lobby before the gate opens.
    expect(line_clear(w.map, w.map.spawns[0]!, w.map.breakers[0]!, round_doors(w.round))).toBe(false)
  }
})

test('lifecycle: someone who joins during the countdown changes neither the maze nor what is needed', () => {
  const w = World.new(7n, 0n)
  world_test_join(w, 1, 1)
  world_test_send(w, 1, [4])
  world_test_steps(w, 20)
  const maze = maze_ascii(w.map)
  const out = world_test_knock(w, 2, 2)
  expect(lifecycle_test_sizes(out, 2)).toEqual([72])
  world_test_steps(w, 130)
  expect(w.round.phase).toBe('Round')
  expect(maze_ascii(w.map)).toBe(maze)
  expect(w.round.needed).toBe(2)
  expect(w.players[1]!.outcome).toBe('Inside')
})

test('lifecycle: every lobby after a round is in a new maze, with everyone back on a spawn', () => {
  const w = World.new(7n, 0n)
  world_test_join(w, 1, 1)
  world_test_join(w, 2, 2)
  const seen = [maze_ascii(w.map)]
  const seeds = [w.map.seed]
  let seq = 0
  for (let round = 0; round < 4; round++) {
    world_test_send(w, 1, [4])
    world_test_steps(w, 150)
    expect(w.round.phase).toBe('Round')
    w.round.thrown = 7
    w.round.exit_open = true
    w.round.phase_ticks = ROUND_TICKS - 1
    world_test_step(w)
    expect(w.round.phase).toBe('Results')
    // Said while the results are up; not applied, but not left for the next maze either.
    for (let k = 0; k < 3; k++) {
      seq += 1
      world_test_send(w, 1, world_test_input(seq, w.tick, 0, 127, 0, 0, BTN_INTERACT))
    }
    const out = world_test_steps(w, 450)
    expect(w.round.phase).toBe('Lobby')
    expect(lifecycle_test_sizes(out, 1)).toEqual([88])
    expect(lifecycle_test_sizes(out, 2)).toEqual([88])
    expect(maze_valid(w.map)).toBe(true)
    expect(seen).not.toContain(maze_ascii(w.map))
    expect(seeds).not.toContain(w.map.seed)
    seen.push(maze_ascii(w.map))
    seeds.push(w.map.seed)
    for (let i = 0; i < 2; i++) {
      const p = w.players[i]!
      expect(dist(p.st.pos, w.map.spawns[i]!)).toBeLessThan(0.001)
      expect(p.queue).toEqual([])
      expect(p.outcome).toBe('InLobby')
    }
    expect(world_test_look(w, 1)).toMatchObject({ ack_seq: seq, breakers: 0, needed: 3, doors: 0, light_stage: 0 })
  }
})

test('lifecycle: a teammate who has just dropped off is not counted at the start', () => {
  const w = World.new(7n, 0n)
  world_test_join(w, 1, 1)
  world_test_join(w, 2, 2)
  w.on_close(2)
  world_test_steps(w, 30)
  expect(w.players.length).toBe(2)
  const out = world_test_send(w, 1, [4])
  expect(lifecycle_test_sizes(out, 1)).toEqual([72])
  expect(w.round.needed).toBe(2)
  // Back during the round, they play on what was chosen.
  world_test_steps(w, 160)
  expect(w.round.phase).toBe('Round')
  const back = world_test_knock(w, 3, 2)
  expect(lifecycle_test_sizes(back, 3)).toEqual([72])
  expect(w.players[1]!.outcome).toBe('Inside')
  expect(w.round.needed).toBe(2)
})

test('lifecycle: a player who was away as the maze changed comes back onto a spawn of the new one', () => {
  const w = World.new(7n, 0n)
  world_test_join(w, 1, 1)
  world_test_join(w, 2, 2)
  world_test_send(w, 1, [4])
  world_test_steps(w, 150)
  w.players[1]!.st.pos = w.map.breakers[0]!
  w.round.phase_ticks = ROUND_TICKS - 1
  world_test_steps(w, 1 + 350)
  expect(w.round.phase).toBe('Results')
  const old = w.map.seed
  w.on_close(2)
  world_test_steps(w, 150)
  expect(w.round.phase).toBe('Lobby')
  expect(w.map.seed).not.toBe(old)
  const out = world_test_knock(w, 3, 2)
  expect(world_test_kinds(out, 3)).toBe('WRM')
  expect(world_test_closed(out, 3)).toBeNull()
  expect(world_test_welcomes(out, 3)[0])
    .toMatchObject({ player_id: 1, phase: 0, seed_lo: Number(w.map.seed & 0xffff_ffffn) })
  // The map it is sent is the present one, to the byte.
  const want: Bytes[] = []
  encode_map_data(w.map, want)
  expect(want.length).toBe(1)
  const bytes = Buffer.from(want[0]!.view_of())
  expect(out.some((o) => o.conn === 3 && bytes.equals(o.bytes.view_of()))).toBe(true)
  const p = w.players[1]!
  expect(p.outcome).toBe('InLobby')
  expect(kind_of(w.map, cell_of(w.map, p.st.pos))).toBe(PLAYER)
  expect(dist(p.st.pos, w.map.spawns[1]!)).toBeLessThan(0.001)
})

test('lifecycle: the entity walks into the lobby once the gate is open', () => {
  const w = World.new(7n, 0n)
  world_test_join(w, 1, 1)
  world_test_join(w, 2, 2)
  world_test_send(w, 1, [4])
  const lobby = w.map.rooms[0]!
  const middle = path_centre(w.map, { c: lobby.c + Math.trunc(lobby.w / 2), r: lobby.r + Math.trunc(lobby.h / 2) })
  expect(find_path(w.map, w.map.entity_spawns[0]!, middle, round_doors(w.round), [])).toBe(false)
  world_test_steps(w, 150)
  expect(w.round.phase).toBe('Round')
  // One of the places it wanders to, chosen for it here so as not to wait for it to come up.
  expect(w.map.wander.some((p) => dist(p, middle) < 0.001)).toBe(true)
  const e = structuredClone(world_test_entity(w))
  entity_enter(e, 'Wander')
  entity_head_for(e, middle)
  let ticks = 0
  let inside = false
  while (!inside) {
    entity_step(e, w.map, [], [], 200, 0, round_doors(w.round))
    const c = cell_of(w.map, e.pos)
    inside = c.c >= lobby.c && c.r >= lobby.r && c.c < lobby.c + lobby.w && c.r < lobby.r + lobby.h
    ticks += 1
    // 100 m at a wandering pace.
    expect(ticks).toBeLessThan(1900)
  }
  expect(ticks).toBeGreaterThan(100)
})
