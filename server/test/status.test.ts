// What the start page is told before anybody joins.
import { expect, test } from 'vitest'
import { world_status } from '../src/status.ts'
import { World } from '../src/world.ts'
import { get, NoteGame, public_dir, serve } from './net_helpers.ts'
import { world_test_join, world_test_new, world_test_round, world_test_steps } from './world_helpers.ts'

test('status: counts the lobby, and the seats left in it', () => {
  const w = world_test_new()
  expect(world_status(w)).toEqual({ phase: 'lobby', players: 0, seats: 4, free: 4, joinable: true })
  world_test_join(w, 1, 1)
  world_test_join(w, 2, 2)
  expect(world_status(w)).toEqual({ phase: 'lobby', players: 2, seats: 4, free: 2, joinable: true })
})

test('status: a place kept for somebody who is gone is neither a player nor free', () => {
  const w = world_test_new()
  world_test_join(w, 1, 1)
  w.on_close(1)
  expect(world_status(w)).toMatchObject({ players: 0, free: 3 })
  world_test_steps(w, 301)
  expect(world_status(w)).toMatchObject({ players: 0, free: 4 })
})

test('status: a round can be joined until somebody is out, and not when full', () => {
  const w = world_test_round(3)
  expect(world_status(w)).toEqual({ phase: 'round', players: 3, seats: 4, free: 1, joinable: true })
  w.players[0]!.outcome = 'Escaped'
  expect(world_status(w).joinable).toBe(false)
  w.players[0]!.outcome = 'Inside'
  world_test_join(w, 4, 4)
  expect(world_status(w)).toMatchObject({ players: 4, free: 0, joinable: false })
})

test('status: whoever comes to the results has to wait', () => {
  const w = world_test_round(1)
  w.round.phase = 'Results'
  expect(world_status(w)).toMatchObject({ phase: 'results', free: 3, joinable: false })
})

test('status: GET /status answers with JSON that nobody keeps, names nobody and changes nothing', async () => {
  const w = World.new(1n, 0n)
  world_test_join(w, 1, 1)
  const port = await serve({ make_world: () => w })
  const answer = await get(port, 'GET /status?x=1 HTTP/1.1\r\nHost: x\r\n\r\n')
  const [head, body] = answer.split('\r\n\r\n') as [string, string]
  expect(head).toContain('HTTP/1.1 200 OK')
  expect(head).toContain('Content-Type: application/json')
  expect(head).toContain('Cache-Control: no-store')
  expect(JSON.parse(body)).toEqual({ phase: 'lobby', players: 1, seats: 4, free: 3, joinable: true })
  expect(w.players).toHaveLength(1)
  expect(await get(port, 'POST /status HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n')).toContain('400 Bad Request')
})

test('status: a world that cannot tell costs that request only', async () => {
  const game = new NoteGame()
  game.status = () => { throw new Error('no') }
  const port = await serve({ make_world: () => game, root: public_dir({ 'index.html': 'hi' }) })
  expect(await get(port, 'GET /status HTTP/1.1\r\nHost: x\r\n\r\n').catch(() => '')).not.toContain('200 OK')
  expect(await get(port, 'GET / HTTP/1.1\r\nHost: x\r\n\r\n')).toContain('200 OK')
})
