/**
 * The scene in which it catches the player, as a function of time: snap, grab, kill, floor. No drawing, no clock.
 * Everything is in scene space (`render/coords.ts`), but a yaw turns as in the simulation: 0 looks along −z, a quarter
 * turn along +x.
 */
import { Matrix4, Quaternion, Vector3 } from 'three/webgpu'

/** Milliseconds from the start. */
export const CATCH_MS = { snap: 0, grab: 300, kill: 800, floor: 1500, end: 2500 } as const
/** Its hands open, and the camera falls: headlong, or in the softer form taking its time. */
const LET_GO = 1050
const SOFT_LET_GO = 880
/** The camera is on the floor, in the softer form. */
export const SOFT_DOWN = 2200
const FADE_MS = 250

export interface CatchStart {
  eye: Vector3
  /** Where it stands, or where to look for want of it. */
  yaw: number
  /** Which way there is room for the shot along the floor. */
  floorYaw: number
  /** Where the torch comes to lie there: 1 to the left, −1 to the right, and less than that where a wall is close. */
  side: number
  floorY: number
  seed: number
}

export interface CatchPose {
  camPos: Vector3
  camQuat: Quaternion
  fov: number
  /** Where its face should be, and how much the camera is to follow where it really is instead. */
  look: Vector3
  follow: number
  /** Radians the view is rolled by, and wrenched to the side by. */
  roll: number
  wrench: number
  ghost: { clip: 'scream' | 'kill' | 'glide'; time: number; pos: Vector3; yaw: number; closeUp: number }
  blood: { splat: number; run: number; pool: number; poolPos: Vector3; poolYaw: number }
  /** 0..1: how far everything but the ghost sinks into the dark. */
  dark: number
  vignette: number
  black: number
  torch: { pos: Vector3; yaw: number; pitch: number; lit: number }
  done: boolean
}

export const newPose = (): CatchPose => ({
  camPos: new Vector3(), camQuat: new Quaternion(), fov: 75, look: new Vector3(), follow: 0, roll: 0, wrench: 0,
  ghost: { clip: 'scream', time: 0, pos: new Vector3(), yaw: 0, closeUp: 0 },
  blood: { splat: 0, run: 0, pool: 0, poolPos: new Vector3(), poolYaw: 0 },
  dark: 0, vignette: 0, black: 0, torch: { pos: new Vector3(), yaw: 0, pitch: 0, lit: 1 }, done: false,
})

/** The jaw is wide and the head thrust out from here on. */
const SCREAM_AT = 2 / 30
/** Nearer and the chin is cut off, further and its hair is in the picture. */
const FACE_AWAY = 0.2
const SOFT_SCALE = 0.7

// Points as [ms, to its left, up, ahead of it]: where its clips put things, in metres from where it stands.
type Key = readonly [at: number, x: number, y: number, ahead: number]
/** Half-way between its eyes and its mouth. */
const FACE: readonly Key[] = [
  [0, 0.043, 2.093, 0.672], [430, 0.043, 2.093, 0.673], [500, 0.036, 2.1, 0.64], [600, 0.026, 2.11, 0.584], [800, 0.026, 2.11, 0.584],
]
/** The eye that it has hold of, from where it was at the end of the scream. */
const HELD: readonly Key[] = [
  [300, 0.043, 2.073, 0.872], [430, 0.043, 2.08, 0.875], [600, 0.02, 2.11, 0.94], [800, 0, 2.14, 0.955], [870, 0.03, 2.12, 0.96],
  [LET_GO, 0.03, 2.06, 0.95],
]

const JOLTS = 6
const JOLT_MS = CATCH_MS.grab / JOLTS
const JOLT_M = 0.028
const radians = (degrees: number) => (degrees * Math.PI) / 180
const WRENCH = radians(54)
const WRENCH_MS = 70
const SOFT_WRENCH = radians(18)
const SOFT_WRENCH_MS = 320
const FLOOR_EYE = 0.12
/** The head hits the floor sideways, and then rolls back until one can tell what one sees. */
const HIT_ROLL = radians(80)
const REST_ROLL = radians(24)
const LOLL_MS = 330

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1)
const ease = (t: number) => t * t * (3 - 2 * t)
const SETTLE = 0.12
/** Like `ease`, but at one speed for most of the way, and so never much faster than it has to be. */
const glide = (t: number) => {
  const v = 1 / (1 - SETTLE)
  if (t < SETTLE) return (v * t * t) / (2 * SETTLE)
  return t > 1 - SETTLE ? 1 - (v * (1 - t) ** 2) / (2 * SETTLE) : v * (t - SETTLE / 2)
}
/** 0..1 over the time from `a` to `b`. */
const along = (t: number, a: number, b: number) => clamp01((t - a) / (b - a))
const mix = (a: number, b: number, k: number) => a + (b - a) * k

/** Moves `p` by metres along the way a yaw looks, and to the right of that. */
export function shift(p: Vector3, yaw: number, ahead: number, right: number): Vector3 {
  p.x += Math.sin(yaw) * ahead + Math.cos(yaw) * right
  p.z += -Math.cos(yaw) * ahead + Math.sin(yaw) * right
  return p
}

/** Same number for the same seed and place, −1..1. */
function noise(seed: number, i: number): number {
  const v = Math.sin((seed % 997) * 12.9898 + i * 78.233) * 43758.5453
  return 2 * (v - Math.floor(v)) - 1
}

function track(keys: readonly Key[], t: number, ghost: Vector3, yaw: number, out: Vector3): Vector3 {
  let i = 1
  while (i < keys.length - 1 && t > keys[i]![0]) i++
  const a = keys[i - 1]!
  const b = keys[i]!
  const k = ease(along(t, a[0], b[0]))
  out.set(ghost.x, ghost.y + mix(a[2], b[2], k), ghost.z)
  return shift(out, yaw, mix(a[3], b[3], k), mix(a[1], b[1], k))
}

const UP = new Vector3(0, 1, 0)
const Z = new Vector3(0, 0, 1)
const turned = new Matrix4()
const extra = new Quaternion()

/** The turn of a camera at `eye` that looks at `at`, wrenched to its right and then rolled. */
export function aim(eye: Vector3, at: Vector3, wrench: number, roll: number, out: Quaternion): Quaternion {
  out.setFromRotationMatrix(turned.lookAt(eye, at, UP))
  if (wrench) out.premultiply(extra.setFromAxisAngle(UP, -wrench))
  return roll ? out.multiply(extra.setFromAxisAngle(Z, roll)) : out
}

const landing = new Vector3()
const ahead = new Vector3()
const lying = new Quaternion()

/** The scene `tMs` after its start, written to `out`. The same for the same arguments, however it got there. */
export function catchPose(tMs: number, start: CatchStart, soft: boolean, out: CatchPose): CatchPose {
  const t = Math.min(Math.max(tMs, 0), CATCH_MS.end)
  const { ghost, blood, camPos, look } = out
  const { eye, yaw, floorYaw, floorY, side } = start
  const facing = yaw + Math.PI
  out.done = tMs >= CATCH_MS.end

  // It is put where its face comes to stand right before the player's eyes.
  ghost.pos.set(eye.x, floorY, eye.z)
  shift(ghost.pos, yaw, FACE[0]![3] + FACE_AWAY, FACE[0]![1])
  ghost.yaw = facing
  ghost.closeUp = 1
  track(FACE, t, ghost.pos, facing, look)
  out.wrench = out.roll = 0

  if (t < CATCH_MS.grab) {
    ghost.clip = 'scream'
    ghost.time = SCREAM_AT + t / 1000
    // Not moved with the face: the camera only turns after it, so that it shakes in the picture.
    track(FACE, 0, ghost.pos, facing, camPos)
    camPos.y -= 0.02
    shift(camPos, facing, soft ? FACE_AWAY / SOFT_SCALE : FACE_AWAY, 0)
    if (!soft) jolt(t, start, out)
  } else {
    ghost.clip = 'kill'
    ghost.time = (t - CATCH_MS.grab) / 1000
    track(HELD, t, ghost.pos, facing, camPos)
    // The softer form starts further off, and stays there until its hands come.
    if (soft) shift(camPos, facing, FACE_AWAY * (1 / SOFT_SCALE - 1) * (1 - ease(along(t, 430, 600))), 0)
    const twist = ease(along(t, CATCH_MS.kill, CATCH_MS.kill + (soft ? SOFT_WRENCH_MS : WRENCH_MS)))
    out.wrench = -(soft ? SOFT_WRENCH : WRENCH) * twist
    out.roll = 0.07 * ease(along(t, 430, 730)) + (soft ? 0.08 : 0.3) * twist
  }
  out.follow = 1 - along(t, CATCH_MS.kill, CATCH_MS.kill + WRENCH_MS)
  aim(camPos, look, out.wrench, out.roll, out.camQuat)
  out.fov = t < CATCH_MS.kill ? 75 : mix(75, 68, ease(along(t, LET_GO, CATCH_MS.floor)))

  landing.set(eye.x, floorY + FLOOR_EYE, eye.z)
  const letGo = soft ? SOFT_LET_GO : LET_GO
  if (t > letGo) {
    const fall = along(t, letGo, soft ? SOFT_DOWN : CATCH_MS.floor)
    ahead.copy(landing)
    shift(ahead, floorYaw, 1, 0).y -= 0.13
    const since = t - CATCH_MS.floor
    const loll = ease(along(since, 40, LOLL_MS))
    const knock = since > 0 && !soft ? Math.exp(-since / 90) * Math.abs(Math.sin(since / 35)) : 0
    aim(landing, ahead, 0, soft ? REST_ROLL : mix(HIT_ROLL, REST_ROLL, loll), lying)
    camPos.lerp(landing, soft ? glide(fall) : fall * fall)
    camPos.y += 0.02 * knock
    out.camQuat.slerp(lying, ease(fall))
  }
  if (soft && t >= SOFT_TURNS) leave(t, start, ghost)
  else if (t >= CATCH_MS.floor) {
    // Past the player, close enough to touch, and off through the light of the torch.
    const gone = (t - CATCH_MS.floor) / 1000
    ghost.clip = 'glide'
    ghost.time = gone
    ghost.yaw = floorYaw - GOES_ASIDE * side
    ghost.pos.set(eye.x, floorY, eye.z)
    shift(ghost.pos, floorYaw, 0.3 + (GOES_TO - 0.3) * gone, side * (0.4 - 0.5 * gone))
  }
  throwTorch(t, start, soft, out)

  const lens = soft || t < CATCH_MS.kill ? 0 : 1
  blood.splat = lens
  blood.run = lens * along(t, CATCH_MS.kill, CATCH_MS.floor)
  blood.pool = soft ? 0 : along(t, CATCH_MS.floor, CATCH_MS.end) ** 0.6
  blood.poolPos.set(eye.x, floorY, eye.z)
  shift(blood.poolPos, floorYaw, 0.86, 0.06 * side)
  blood.poolYaw = floorYaw

  out.dark = 1 - 0.3 * ease(along(t, CATCH_MS.kill, LET_GO)) - 0.2 * ease(along(t, LET_GO, CATCH_MS.floor + 200))
  out.vignette = mix(0.25, 1, along(t, CATCH_MS.kill, CATCH_MS.end))
  out.black = soft ? 1 - along(t, 0, FADE_MS) : 0
  return out
}

/** Where in the first beat it stays while it has hold of somebody, and by how much it goes back and forth about that. */
const HOLD_AT = 235
const HOLD_SWING = 45
const HOLD_SWING_MS = 170
/** Further off than when it kills: they have to see what they are doing. */
const HOLD_BACK = FACE_AWAY * (1 / SOFT_SCALE - 1)

/**
 * It has hold of the player, who may yet break free: the first beat of the catch, held for as long as that takes. `gone`
 * is 0..1 of their time, and `kick` 1 as they press and 0 again soon after. The softer form neither shakes nor is kicked.
 */
export function holdPose(tMs: number, gone: number, kick: number, start: CatchStart, soft: boolean, out: CatchPose): CatchPose {
  const t = tMs < HOLD_AT ? tMs : HOLD_AT + HOLD_SWING * Math.sin((tMs - HOLD_AT) / (soft ? 3 * HOLD_SWING_MS : HOLD_SWING_MS))
  catchPose(t, start, soft, out)
  if (!soft) {
    shift(out.camPos, start.yaw + Math.PI, HOLD_BACK - 0.05 * kick, 0.012 * Math.sin(tMs / 310))
    out.camPos.y += 0.014 * kick
    out.roll += 0.04 * Math.sin(tMs / 420) + 0.03 * kick
  }
  out.black = soft ? 1 - along(tMs, 0, FADE_MS) : 0
  out.vignette = mix(0.25, 0.9, clamp01(gone))
  return out
}

/** How far ahead of the player on the floor it has got by the end, and at what angle to their view it goes. */
const GOES_TO = 1.7
const GOES_ASIDE = 0.34
/** In the softer form nothing hides a cut: it turns where it stands when its hands are done, and walks from there. */
const SOFT_TURNS = CATCH_MS.grab + 890
const wayOut = new Vector3()

function leave(t: number, { eye, yaw, floorYaw, floorY, side }: CatchStart, ghost: CatchPose['ghost']): void {
  const gone = along(t, SOFT_TURNS, CATCH_MS.end)
  ghost.clip = 'glide'
  ghost.time = (t - CATCH_MS.floor) / 1000
  wayOut.set(eye.x, floorY, eye.z)
  ghost.pos.lerp(shift(wayOut, floorYaw, GOES_TO, -0.1 * side), ease(gone))
  const from = yaw + Math.PI
  const to = floorYaw - GOES_ASIDE * side
  ghost.yaw = to + Math.atan2(Math.sin(from - to), Math.cos(from - to)) * (1 - ease(along(t, SOFT_TURNS, SOFT_TURNS + 600)))
}

/** When it slips out of the hand, when it meets the floor and when it lies still. */
const SLIPS = 900
const LANDS = 1430
const LIES = 1720
const TORCH_HEIGHT = 0.03
/** In the end. Most corridors are dark, and then nothing else shows that this is a floor. */
const TORCH_LIT = 1.1
/** How long it takes to come up. In the softer form the camera is still on its way down meanwhile. */
const TORCH_COMES_UP = 550
const SOFT_COMES_UP = 950

/**
 * The torch turns over as it falls in front of the player's eyes, so that there is something to see on the way down.
 * Then it bounces once and rolls, until it lies there shining across the floor.
 */
function throwTorch(t: number, { eye, floorYaw, floorY, side }: CatchStart, soft: boolean, { torch }: CatchPose): void {
  const drop = along(t, SLIPS, LANDS)
  const roll = along(t, SLIPS, LIES)
  const bounce = along(t, LANDS, LIES - 130)
  torch.pos.set(eye.x, floorY + TORCH_HEIGHT + 1.95 * (1 - drop * drop) + 0.5 * bounce * (1 - bounce), eye.z)
  // First to where the player's head is being turned.
  shift(torch.pos, floorYaw, mix(0.62, 1.2, ease(roll)), mix(-0.8, -0.55 * side, ease(roll)))
  const spin = (1 - roll) ** 2
  torch.yaw = floorYaw + 2.2 * side + 9 * spin
  torch.pitch = -7 * (1 - along(t, SLIPS, LIES - 130)) ** 2
  // Falling into its light must not feel like a flash: it comes up once the camera lies there.
  torch.lit = mix(0.16, TORCH_LIT, ease(along(t, CATCH_MS.floor, CATCH_MS.floor + (soft ? SOFT_COMES_UP : TORCH_COMES_UP))))
}

/** Six knocks that die down. At the very start there is none yet. */
function jolt(t: number, { yaw, seed }: CatchStart, out: CatchPose): void {
  const n = Math.min(Math.floor(t / JOLT_MS), JOLTS - 1)
  const k = ease(t / JOLT_MS - n)
  const aside = mix(force(seed, n, 0), force(seed, n + 1, 0), k)
  const up = mix(force(seed, n, 1), force(seed, n + 1, 1), k)
  shift(out.camPos, yaw, 0.5 * JOLT_M * mix(force(seed, n, 2), force(seed, n + 1, 2), k), JOLT_M * aside)
  out.camPos.y += JOLT_M * up
  out.roll = 0.12 * aside
}

/** Where the `i`th knock throws the camera along one axis, −1..1. */
function force(seed: number, i: number, axis: number): number {
  return i ? noise(seed, 3 * i + axis) * (1 - i / JOLTS) : 0
}

const spot = { x: 0, z: 0 }
const ROOM = 2.4

/** The way with the most room to look along the floor: `wish` if that has enough, else the nearest to it that has. */
export function roomiest(eye: { x: number; z: number }, wish: number, blocked: (at: { x: number; z: number }) => boolean): number {
  let best = wish
  let most = -1
  for (let i = 0; i < 16; i++) {
    const yaw = wish + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * (Math.PI / 8)
    let room = 0
    while (room < ROOM) {
      spot.x = eye.x + Math.sin(yaw) * (room + 0.3)
      spot.z = eye.z - Math.cos(yaw) * (room + 0.3)
      if (blocked(spot)) break
      room += 0.3
    }
    if (room >= ROOM) return yaw
    if (room > most) [best, most] = [yaw, room]
  }
  return best
}

/** Which side of the floor shot has room for the torch; see `CatchStart.side`. */
export function openSide(eye: { x: number; z: number }, floorYaw: number, blocked: (at: { x: number; z: number }) => boolean): number {
  for (const side of [1, -1]) {
    spot.x = eye.x + 1.2 * Math.sin(floorYaw) - 0.4 * side * Math.cos(floorYaw)
    spot.z = eye.z - 1.2 * Math.cos(floorYaw) - 0.4 * side * Math.sin(floorYaw)
    if (!blocked(spot)) return side
  }
  return 0.4
}
