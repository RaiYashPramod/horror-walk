// Replays the movement cases the server emits, so the two simulations cannot drift apart.
import { describe, expect, it } from 'vitest'
import { MallMap } from '../src/sim/map'
import { moveStep } from '../src/sim/move'
import type { Doors, Input, PlayerState } from '../src/sim/types'

interface WireState {
  pos: { x: number; z: number }
  yaw: number; pitch: number; stamina: number
  winded: boolean; crouched: boolean; sprinting: boolean; flashlight: boolean
}
interface WireInput { seq: number; view_tick: number; mx: number; mz: number; yaw: number; pitch: number; buttons: number }
interface VectorFile {
  map: string
  dt: number
  /** `gate_open` is from before the exit had a door. */
  cases: { name: string; gate_open?: boolean; doors?: Doors; start: WireState; inputs: WireInput[]; end: WireState }[]
}

// The only place that knows the server's field names.
const toState = (s: WireState): PlayerState => ({ ...s, pos: { ...s.pos } })
const toInput = ({ view_tick, ...rest }: WireInput): Input => ({ ...rest, viewTick: view_tick })

const found = import.meta.glob<VectorFile>('../../shared/vectors/move.json', { eager: true, import: 'default' })
const vectors = Object.values(found)[0]
const maps = import.meta.glob<unknown>('../../shared/map/*.json', { eager: true, import: 'default' })

describe('server movement vectors', () => {
  // Nothing else holds the two together, so without the file this fails rather than skips.
  if (!vectors) throw new Error('shared/vectors/move.json is missing: it belongs in the repository')
  const map = MallMap.parse(maps[`../../shared/map/${vectors.map}.json`])

  it('has cases', () => {
    expect(vectors.cases.length).toBeGreaterThan(0)
  })

  it.each(vectors.cases)('$name', ({ gate_open, doors = { gate: gate_open!, exit: true }, start, inputs, end }) => {
    let p = toState(start)
    for (const inp of inputs) p = moveStep(p, toInput(inp), map, doors)
    const want = toState(end)
    const tolerance = inputs.length === 1 ? 0.001 : 0.01
    expect(Math.hypot(p.pos.x - want.pos.x, p.pos.z - want.pos.z)).toBeLessThanOrEqual(tolerance)
    expect(p.stamina).toBeCloseTo(want.stamina, 3)
    expect({ ...p, pos: null, stamina: 0 }).toEqual({ ...want, pos: null, stamina: 0 })
  })
})
