import type { Input } from '../sim/types'

/** Whatever turns the player's hands into `Input`s. */
export interface InputSource {
  /** Reports each press of the interact control at least once, then forgets it. `viewTick` is the server tick being rendered; 0 offline. */
  sample(seq: number, viewTick?: number): Input
  /** Where the player is looking right now. */
  readonly look: Readonly<Look>
  /** Whether the player is in the game: pointer locked, or entered by a tap. */
  readonly active: boolean
  /** What to show while not active. */
  readonly enterPrompt: string
  /** What the player has to know to use these controls while active, if anything. */
  readonly hint?: string | null
  onActiveChange(cb: (active: boolean) => void): void
  /** The player asks for the pause menu. */
  onPause(cb: () => void): void
  /** The player wants the mini-map large, or small again. */
  onMap(cb: (large: boolean) => void): void
  /** While the pause menu is open nothing moves the player or the view. */
  setPaused(paused: boolean): void
  /** The player clicked the game beside the open pause menu, to go on. */
  onUnpause(cb: () => void): void
  /** Whether there is a mini-map to enlarge. Without one it is no longer large either. */
  setMapShown(shown: boolean): void
  /**
   * While the player is held nothing moves them or the view, and `sample` reports each press of what they are to hammer
   * on, even while they have not come back from the menu.
   */
  setStruggling(on: boolean): void
  /** Each such press, as it happens. */
  onStruggle(cb: () => void): void
  /** Lets the player back in, as part of the click or key press that closed the pause menu. */
  resume(): void
  /** Undoes the player's entering, for when it came too early. They have to do it once more, and no menu opens. */
  standBack(): void
  /** Turns the view to `yaw`, `pitch` in protocol units. */
  face(yaw: number, pitch?: number): void
  dispose(): void
}

const PITCH_LIMIT = (85 * Math.PI) / 180
const TURN = 2 * Math.PI

/** Where the player is looking: yaw 0..2π, pitch ±85°, in radians. */
export class Look {
  yaw = 0
  pitch = 0

  turn(yaw: number, pitch: number): void {
    this.set(this.yaw + yaw, this.pitch + pitch)
  }

  /** Protocol units. */
  face(yaw: number, pitch: number): void {
    this.set((yaw * TURN) / 65536, (pitch * (Math.PI / 2)) / 16384)
  }

  input(seq: number, viewTick: number, mx: number, mz: number, buttons: number): Input {
    return {
      seq,
      viewTick,
      mx,
      mz,
      yaw: Math.round((this.yaw / TURN) * 65536) & 0xffff,
      pitch: Math.round((this.pitch / (Math.PI / 2)) * 16384),
      buttons,
    }
  }

  private set(yaw: number, pitch: number): void {
    this.yaw = ((yaw % TURN) + TURN) % TURN
    this.pitch = Math.min(Math.max(pitch, -PITCH_LIMIT), PITCH_LIMIT)
  }
}

/** Presses waiting to be sampled. More than this are not worth the delay. */
const MASH_MAX = 3

/** Turns quick presses into a button that is down for one sample and up for the next, so that each is seen as one. */
export class Mash {
  private owed = 0
  private down = false

  press(): void {
    this.owed = Math.min(this.owed + 1, MASH_MAX)
  }

  clear(): void {
    this.owed = 0
    this.down = false
  }

  /** Whether the button is down in this sample. */
  take(): boolean {
    this.down = !this.down && this.owed > 0
    if (this.down) this.owed--
    return this.down
  }
}

/** A press nobody asked about for this long was not meant for whatever the player is doing now. */
const STALE_MS = 500

/** Remembers a press until it has been sampled, since a quick one begins and ends between two samples. */
export class Press {
  private at = -Infinity

  down(): void {
    this.at = performance.now()
  }

  clear(): void {
    this.at = -Infinity
  }

  /** Whether there was a press since the last call. */
  take(): boolean {
    const fresh = performance.now() - this.at < STALE_MS
    this.at = -Infinity
    return fresh
  }
}
