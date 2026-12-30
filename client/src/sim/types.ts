export interface Vec2 { x: number; z: number }

/** One sampled input. `mx`,`mz` −127..127; `yaw` 0..65535; `pitch` −16384..16384. */
export interface Input { seq: number; viewTick: number; mx: number; mz: number; yaw: number; pitch: number; buttons: number }

export interface PlayerState {
  pos: Vec2
  yaw: number
  pitch: number
  stamina: number
  winded: boolean
  crouched: boolean
  sprinting: boolean
  flashlight: boolean
}

/** Which of the two doors stand open. */
export interface Doors { gate: boolean; exit: boolean }

export const BTN_SPRINT = 1
export const BTN_CROUCH = 2
export const BTN_INTERACT = 4
export const BTN_FLASH = 8
export const BTN_STRUGGLE = 16

// The server computes in f32, so every constant is rounded to f32 too.
export const DT = Math.fround(1 / 30)
export const RADIUS = Math.fround(0.3)
export const WALK = Math.fround(2.2)
export const CROUCH = Math.fround(1.1)
export const SPRINT = Math.fround(4.5)
export const STAMINA_DRAIN = Math.fround(1 / 6)
export const STAMINA_FILL = Math.fround(1 / 10)
export const WINDED_UNTIL = Math.fround(0.2)
