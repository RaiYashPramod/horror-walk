import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
// @ts-expect-error The tools are plain JavaScript.
import * as mazeTools from '../../tools/lib/maze.mjs'
// @ts-expect-error
import * as tools from '../../tools/lib/occupied.mjs'
// @ts-expect-error
import * as sizeTools from '../../tools/lib/size.mjs'
// @ts-expect-error
import * as unprovenTools from '../../tools/lib/unproven.mjs'

interface At { x: number; z: number }
interface Sized { name: string; raw: number; gzip: number }
const maze = mazeTools as { passed(route: At[], me: At, wayOut: boolean): boolean }
const { measure } = sizeTools as { measure(dist: string): { counted: Sized[]; total: { raw: number; gzip: number }; wasm: Sized; others: Sized[] } }
const { throughWallUnproven } = unprovenTools as { throughWallUnproven(attempts: string[]): string }

const { refusal } = tools as { refusal(roster: DataView, me: number, where: string): string | null }

function roster(...players: [number, string][]): DataView {
  const bytes = players.flatMap(([id, name]) => {
    const text = new TextEncoder().encode(name)
    return [id, text.length, ...text]
  })
  return new DataView(Uint8Array.from([0x84, players.length, ...bytes]).buffer)
}

describe('refusal', () => {
  it('lets a tool run where it is alone', () => {
    expect(refusal(roster([0, 'bot0']), 0, 'port 1')).toBeNull()
  })

  it('names whoever else is there, in one line, even under the same name', () => {
    const text = refusal(roster([0, 'राहुल'], [1, 'bot0']), 1, 'port 8787')
    expect(text).toContain('राहुल')
    expect(text).toContain('port 8787')
    expect(text).toContain('--force')
    expect(text).not.toContain('\n')
    expect(refusal(roster([0, 'bot0'], [1, 'bot0']), 1, '')).not.toBeNull()
  })
})

describe('passed', () => {
  const route = () => [{ x: 0, z: 0 }, { x: 0.5, z: 0 }, { x: 1, z: 0 }]

  it('takes off what has been reached', () => {
    const left = route()
    expect(maze.passed(left, { x: 0.1, z: 0 }, false)).toBe(true)
    expect(left).toEqual(route().slice(1))
    expect(maze.passed(left, { x: 0.1, z: 0 }, false)).toBe(false)
    maze.passed(left, { x: 0.5, z: 0 }, false)
    maze.passed(left, { x: 0.75, z: 0 }, false)
    expect(left).toEqual([])
  })

  it('never takes off the last point of a way out, however close', () => {
    const left = route().slice(2)
    for (const x of [0.72, 0.9, 1]) expect(maze.passed(left, { x, z: 0 }, true)).toBe(false)
    expect(left).toEqual(route().slice(2))
  })
})

describe('why reaching through a wall is not proven', () => {
  it('says that there was no place only where there was none', () => {
    expect(throughWallUnproven(['no place', 'no place'])).toBe('Interact through a wall: of 2 mazes, 2 had no place for it')
    const mixed = throughWallUnproven(['no place', 'no way', 'not reached', 'not held', 'not reached'])
    expect(mixed).toBe('Interact through a wall: of 5 mazes, 1 had no place for it; 1 had a place, but no way to it; '
      + '2 had a place that was not reached; 1 had a place that was reached, but not held for long enough')
    expect(throughWallUnproven(['not reached'])).not.toContain('no place')
  })
})

describe('the size of the build', () => {
  let dist: string
  const put = (name: string, text = name) => {
    mkdirSync(dirname(join(dist, name)), { recursive: true })
    writeFileSync(join(dist, name), text)
  }
  beforeEach(() => {
    dist = mkdtempSync(join(tmpdir(), 'mall-size-'))
    put('index.html', '<link rel="modulepreload" href="/assets/shared-3.js"><script type="module" src="/assets/index-1.js"></script>')
    for (const name of ['index-1.js', 'shared-3.js', 'GLTFLoader-2.js', 'DRACOLoader-2.js', 'hudDemo-9.js', 'startDemo-8.js', 'draco/draco_wasm_wrapper.js', 'draco/draco_decoder.js', 'draco/draco_decoder.wasm']) put(`assets/${name}`)
  })
  afterEach(() => rmSync(dist, { recursive: true }))

  it('counts what a normal game asks for, gzipped, and nothing else', () => {
    const { counted, total, wasm, others } = measure(dist)
    expect(counted.map((f) => f.name).sort()).toEqual(['assets/DRACOLoader-2.js', 'assets/GLTFLoader-2.js', 'assets/draco/draco_wasm_wrapper.js', 'assets/index-1.js', 'assets/shared-3.js'])
    expect(total.gzip).toBe(counted.reduce((n, f) => n + gzipSync(f.name).length, 0))
    expect(wasm.name).toBe('assets/draco/draco_decoder.wasm')
    expect(others.map((f) => f.name).sort()).toEqual(['assets/draco/draco_decoder.js', 'assets/hudDemo-9.js', 'assets/startDemo-8.js'])
  })

  it('fails on dead copies of the decoder, and on a build it does not know', () => {
    put('assets/draco_decoder-abc.wasm')
    expect(() => measure(dist)).toThrow('draco_decoder-abc.wasm')
    rmSync(join(dist, 'assets/draco_decoder-abc.wasm'))
    rmSync(join(dist, 'assets/GLTFLoader-2.js'))
    expect(() => measure(dist)).toThrow('GLTFLoader')
  })

  it('fails on a script it has never heard of, and names it', () => {
    put('assets/voice-7.js')
    expect(() => measure(dist)).toThrow('assets/voice-7.js. Count it or list it')
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('../../tools/size.mjs', import.meta.url)), dist], { encoding: 'utf8' })
    expect([run.status, run.stderr.includes('assets/voice-7.js')]).toEqual([1, true])
  })

  it('is an error for the shell once it is over the budget', () => {
    const run = () => spawnSync(process.execPath, [fileURLToPath(new URL('../../tools/size.mjs', import.meta.url)), dist], { encoding: 'utf8' })
    expect(run().status).toBe(0)
    writeFileSync(join(dist, 'assets/index-1.js'), randomBytes(500_000))
    const over = run()
    expect([over.status, over.stdout.includes('OVER BUDGET')]).toEqual([1, true])
  })
})
