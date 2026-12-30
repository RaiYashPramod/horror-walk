// Makes `shared/vectors/move.json`, byte for byte. Start states, inputs and the state `move_step` ends in. Floats are written as the shortest decimal that reads
// back as the same f32; read them with `Math.fround`.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BTN_CROUCH, BTN_FLASH, BTN_INTERACT, BTN_SPRINT, type Input } from '../src/codec.ts'
import type { Doors, MallMap } from '../src/map.ts'
import { DT, move_step, type PlayerState } from '../src/move.ts'
import { at, f, f32_show } from '../src/num.ts'
import { fixture, fresh as standing } from './helpers.ts'

export interface MoveCase {
  name: string
  doors: Doors
  start: PlayerState
  /** Applied in order, one tick each. */
  inputs: Input[]
  end: PlayerState
}

export interface MoveVectors {
  /** Basename of the map in `shared/map/` the cases run on. */
  map: string
  dt: number
  cases: MoveCase[]
}

export const VECTORS_GATE_SHUT: Doors = { gate: false, exit: false }
export const VECTORS_GATE_OPEN: Doors = { gate: true, exit: false }
export const VECTORS_ALL_OPEN: Doors = { gate: true, exit: true }

/** Open floor, clear of walls for any single step. */
const open_floor = (): PlayerState => standing(2.25, 4.25)

const tired = (stamina: number, winded: boolean): PlayerState => ({ ...open_floor(), stamina: f(stamina), winded })

const stick = (mx: number, mz: number, yaw: number, buttons: number): Input =>
  ({ seq: 0, view_tick: 0, mx, mz, yaw, pitch: 0, buttons })

/** Sixty inputs, `of(i)` for each tick `i`. */
const input_run = (of: (i: number) => Input): Input[] =>
  Array.from({ length: 60 }, (_, i) => ({ ...of(i), seq: i + 1, view_tick: i }))

type Add = (name: string, doors: Doors, start: PlayerState, inputs: Input[]) => void

function single_steps(add_case: Add): void {
  const one = (name: string, start: PlayerState, inp: Input): void => add_case(name, VECTORS_GATE_SHUT, start, [inp])
  const floor = open_floor()
  const lit = { ...open_floor(), flashlight: true, crouched: true, sprinting: true }

  one('idle', floor, stick(0, 0, 0, 0))
  one('idle keeps yaw and pitch from input', floor,
    { seq: 7, view_tick: 3, mx: 0, mz: 0, yaw: 40000, pitch: -16384, buttons: 0 })
  one('pitch up', floor, { seq: 1, view_tick: 0, mx: 0, mz: 127, yaw: 0, pitch: 16384, buttons: 0 })
  one('flashlight on', floor, stick(0, 0, 0, BTN_FLASH))
  one('flags follow the input, not the old state', lit, stick(0, 0, 0, 0))
  one('interact changes nothing', floor, stick(0, 127, 0, BTN_INTERACT))

  one('forward', floor, stick(0, 127, 0, 0))
  one('backward', floor, stick(0, -127, 0, 0))
  one('strafe right', floor, stick(127, 0, 0, 0))
  one('strafe left', floor, stick(-127, 0, 0, 0))
  one('diagonal is normalised', floor, stick(127, 127, 0, 0))
  one('diagonal back left', floor, stick(-127, -127, 0, 0))
  one('uneven deflection over length one', floor, stick(100, 120, 0, 0))
  one('half stick', floor, stick(0, 64, 0, 0))
  one('small diagonal stays unnormalised', floor, stick(40, 40, 0, 0))
  one('below the moving threshold', floor, stick(0, 1, 0, BTN_SPRINT))
  one('above the moving threshold', floor, stick(0, 2, 0, BTN_SPRINT))

  one('yaw 45 degrees', floor, stick(0, 127, 8192, 0))
  one('yaw 90 degrees', floor, stick(0, 127, 16384, 0))
  one('yaw 180 degrees', floor, stick(0, 127, 32768, 0))
  one('yaw 270 degrees strafing', floor, stick(127, 0, 49152, 0))
  one('yaw at its maximum', floor, stick(0, 127, 65535, 0))
  one('odd yaw diagonal', floor, stick(-90, 77, 12345, 0))

  one('crouch', floor, stick(0, 127, 0, BTN_CROUCH))
  one('crouch beats sprint', floor, stick(0, 127, 0, BTN_CROUCH | BTN_SPRINT))
  one('sprint', floor, stick(0, 127, 0, BTN_SPRINT))
  one('sprint at an odd yaw', floor, stick(64, 127, 23456, BTN_SPRINT))
  one('sprint held standing still', tired(0.5, false), stick(0, 0, 0, BTN_SPRINT))
  one('stamina fills walking', tired(0.5, false), stick(0, 127, 0, 0))
  one('stamina is capped at one', tired(0.999, false), stick(0, 127, 0, 0))
  one('sprint spends the last stamina and winds', tired(0.004, false), stick(0, 127, 0, BTN_SPRINT))
  one('sprint leaves a little stamina', tired(0.01, false), stick(0, 127, 0, BTN_SPRINT))
  one('empty but not winded cannot sprint', tired(0, false), stick(0, 127, 0, BTN_SPRINT))
  one('winded refuses sprint', tired(0.1, true), stick(0, 127, 0, BTN_SPRINT))
  one('winded clears on reaching the mark', tired(0.199, true), stick(0, 127, 0, BTN_SPRINT))
  one('winded stays short of the mark', tired(0.19, true), stick(0, 127, 0, BTN_SPRINT))
  one('winded above the mark walks one more step', tired(0.5, true), stick(0, 127, 0, BTN_SPRINT))
  one('winded can crouch', tired(0.1, true), stick(0, 127, 0, BTN_CROUCH))

  // The left wall's face is x = 0.5, the top wall's z = 0.5.
  one('wall blocks x', standing(0.81, 4.25), stick(-127, 0, 0, 0))
  one('wall blocks z', standing(2.25, 0.81), stick(0, -127, 0, 0))
  one('slide along a wall in z', standing(0.81, 4.25), stick(-127, 127, 0, 0))
  one('slide along a wall in x', standing(2.25, 0.81), stick(127, -127, 0, 0))
  one('inner corner blocks both', standing(0.81, 0.81), stick(-127, -127, 0, 0))
  one('outer corner takes x first', standing(3.75, 1.74), stick(127, 127, 0, 0))
  one('sprint into a wall still costs stamina', standing(0.81, 4.25), stick(-127, 0, 0, BTN_SPRINT))
  // The gate's near face is z = 5.
  add_case('closed gate blocks', VECTORS_GATE_SHUT, standing(6, 4.69), [stick(0, 127, 0, 0)])
  add_case('open gate lets through', VECTORS_GATE_OPEN, standing(6, 4.69), [stick(0, 127, 0, 0)])
  // The exit's near face is x = 11.
  add_case('closed exit blocks', VECTORS_GATE_OPEN, standing(10.69, 6.5), [stick(127, 0, 0, 0)])
  add_case('open exit lets through', VECTORS_ALL_OPEN, standing(10.69, 6.5), [stick(127, 0, 0, 0)])
  add_case('closed exit is slid along', VECTORS_GATE_OPEN, standing(10.69, 6.5), [stick(127, 127, 0, 0)])
}

function sequences(add_case: Add): void {
  add_case('turning while walking', VECTORS_GATE_SHUT, standing(2.5, 4),
    input_run((i) => stick(0, 127, (i * 1100) & 0xffff, 0)))
  // Sprint held throughout: refused, then allowed at the mark, then winded a second time.
  const spent = { ...standing(1.25, 1.25), stamina: f(0.17), winded: true }
  add_case('winded, recover, sprint until winded again', VECTORS_GATE_SHUT, spent,
    input_run((i) => stick(i < 30 ? 127 : -127, 0, 0, BTN_SPRINT)))
  const held = [BTN_CROUCH, 0, BTN_SPRINT, BTN_CROUCH | BTN_SPRINT | BTN_FLASH]
  add_case('changing between crouch, walk and sprint', VECTORS_GATE_SHUT, standing(1.25, 4.25),
    input_run((i) => stick(127, 0, 0, at(held, Math.floor(i / 8) % 4))))
  add_case('sliding round the pillar', VECTORS_GATE_SHUT, standing(3, 1.5),
    input_run((i) => stick(127, 127, i * 150, 0)))
  add_case('sprinting through the open gate', VECTORS_GATE_OPEN, standing(6, 4),
    input_run((i) => stick(0, 127, i % 20 < 10 ? 600 : 64900, BTN_SPRINT)))
  add_case('pushing along the closed gate', VECTORS_GATE_SHUT, standing(5.25, 4),
    input_run((i) => stick(60, 127, i * 97, 0)))
  add_case('sprinting out of the open exit', VECTORS_ALL_OPEN, standing(9, 6.4),
    input_run((i) => stick(0, 127, i % 20 < 10 ? 16500 : 16000, BTN_SPRINT)))
  add_case('pushing along the closed exit', VECTORS_GATE_OPEN, standing(10, 6),
    input_run((i) => stick(-60, 127, 16384 - i * 97, 0)))
}

const state_json = (p: PlayerState): string =>
  `{"pos":{"x":${f32_show(p.pos.x)},"z":${f32_show(p.pos.z)}},"yaw":${p.yaw},"pitch":${p.pitch},`
  + `"stamina":${f32_show(p.stamina)},"winded":${p.winded},"crouched":${p.crouched},"sprinting":${p.sprinting},`
  + `"flashlight":${p.flashlight}}`

const input_json = ({ seq, view_tick, mx, mz, yaw, pitch, buttons }: Input): string =>
  JSON.stringify({ seq, view_tick, mx, mz, yaw, pitch, buttons })

const case_json = ({ name, doors: { gate, exit }, start, inputs, end }: MoveCase): string =>
  `{"name":${JSON.stringify(name)},"doors":${JSON.stringify({ gate, exit })},"start":${state_json(start)},`
  + `"inputs":[${inputs.map(input_json).join(',')}],"end":${state_json(end)}}`

/** The vectors file for the fixture map `m`. */
export function move_vectors(m: MallMap): string {
  const cases: MoveCase[] = []
  const add_case: Add = (name, doors, start, inputs) => {
    let end = start
    for (const inp of inputs) end = move_step(end, inp, m, doors)
    cases.push({ name, doors, start, inputs, end })
  }
  single_steps(add_case)
  sequences(add_case)
  return `{"map":"fixture","dt":${f32_show(DT)},"cases":[${cases.map(case_json).join(',')}]}`
}

/** Writes `dir/move.json`, creating `dir` if need be. */
export function write_move_vectors(dir: string): void {
  const text = move_vectors(fixture())
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'move.json'), text)
}

/** Reads a vectors file, with every float as the f32 it stands for. */
export function read_move_vectors(text: string): MoveVectors {
  const file = JSON.parse(text) as MoveVectors
  const state = (p: PlayerState): PlayerState => ({ ...p, pos: { x: f(p.pos.x), z: f(p.pos.z) }, stamina: f(p.stamina) })
  return { ...file, dt: f(file.dt), cases: file.cases.map((c) => ({ ...c, start: state(c.start), end: state(c.end) })) }
}
