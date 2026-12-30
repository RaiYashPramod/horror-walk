/** The short scenes that end a player's round: how long they last, and the picture of the one in which they get out. */
/** A camera in simulation space: metres, and yaw and pitch in radians. */
export interface CameraPose { x: number; z: number; height: number; yaw: number; pitch: number }

const FADE_MS = 700

/** How long each scene lasts. The one with the catch says itself when it is over, unless something is very wrong. */
export const SCENE_MS = { caught: 4000, escaped: 5000 }

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1)

/** Whether an escape has got to its words. */
export function wordsShown(elapsedMs: number): boolean {
  return elapsedMs >= 2 * FADE_MS
}

/** The picture of an escape that began at `since`: a cut to the open exit, through black. */
export class Cutscene {
  /** 0..1: how black the screen is. */
  black = 0
  /** It cuts away to the open exit, seen from the maze. */
  atExit = false

  constructor(readonly since: number) {}

  update(nowMs: number): void {
    const t = nowMs - this.since
    this.atExit = t >= FADE_MS
    this.black = this.atExit ? 1 - clamp01((t - FADE_MS) / FADE_MS) : t / FADE_MS
  }
}
