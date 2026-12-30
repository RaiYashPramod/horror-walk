/** One player's HUD, mini-map and pause menu, tied to their controls. The game fills in `view` and calls `update`, once per frame. */
import type { InputSource } from '../input/source'
import { TouchInput } from '../input/touch'
import { PF_ALIVE, PF_CAUGHT, PF_ESCAPED, type PlayerSnap } from '../net/codec'
import { MallMap } from '../sim/map'
import { Hud, type HudView, type MateState } from '../ui/hud'
import { Minimap, type MinimapView } from '../ui/minimap'
import { PauseMenu } from '../ui/pause'
import { StrugglePrompt, type StruggleView } from '../ui/struggle'
import { Explored } from './explored'

const LOOK_MS = 200
/** Until there is a maze. */
const NOWHERE = MallMap.parse({ cell: 1, w: 1, h: 1, rows: ['#'] })

/** `thrown`, `exitOpen`, `exitSeen` and each breaker's `seen` are worked out here; the rest is for the game to fill in. */
type View = Omit<HudView, 'mates'> & MinimapView

export class PlayerHud {
  readonly hud: Hud
  readonly pause = new PauseMenu()
  readonly view: View
  private readonly minimap: Minimap
  private readonly prompt: StrugglePrompt
  /** Reused from frame to frame. */
  private readonly mates: View['mates'] = []
  private lookedAt = -Infinity
  /** The breaker that the ring is for, or −1. */
  private holding = -1
  private mapShown = false
  private struggling = false

  constructor(private readonly input: InputSource) {
    this.hud = new Hud({ touch: input instanceof TouchInput })
    this.minimap = new Minimap(document.body)
    this.prompt = new StrugglePrompt(input instanceof TouchInput)
    input.onStruggle(() => this.prompt.press(this.view.now))
    this.minimap.show(false)
    input.setMapShown(false)
    this.view = {
      now: 0, timeLeftS: null, stamina: null, winded: false, sprinting: false, hold: null, needed: 0, thrown: 0, exitOpen: false,
      mates: [], breakers: [], voice: null, noise: null, escapes: 0, held: null,
      map: NOWHERE, explored: new Explored(NOWHERE), me: { pos: { x: 0, z: 0 }, yaw: 0 }, exitSeen: false, doors: { gate: false, exit: false },
    }
    // A panicked Esc is no wish for the menu.
    input.onPause(() => this.struggling || this.pause.open())
    input.onMap((large) => this.minimap.setLarge(large))
    input.onUnpause(() => this.pause.finish())
    this.pause.onToggle = (open) => {
      input.setPaused(open)
      this.hud.setPaused(open)
    }
    this.pause.onResume = () => input.resume()
  }

  setLarge(large: boolean): void {
    this.minimap.setLarge(large)
  }

  /**
   * Nobody has seen anything of `map` yet, and nothing in it is known to be thrown. But if it is the maze that was here
   * already, sent once more after a reconnect, what was seen of it stays seen.
   */
  newMaze(map: MallMap): void {
    const { view } = this
    const { map: was, breakers } = view
    const same = map.seed !== 0 && map.seed === was.seed && map.w === was.w && map.h === was.h
    view.map = map
    if (!same) view.explored.reset(map)
    view.exitSeen = view.explored.exitSeen
    view.breakers = map.breakers.map((pos, i) => ({ pos, thrown: false, seen: same && breakers[i]!.seen }))
    this.holding = -1
    view.hold = null
    this.showMap(false)
    this.minimap.setLarge(false)
    this.lookedAt = -Infinity
  }

  /** Takes the others from a snapshot; whoever only watches is none of them. Bit i of `speaking`: player i is heard to speak. */
  setMates(players: readonly PlayerSnap[], me: number | null, speaking = 0): void {
    const { mates } = this.view
    let n = 0
    for (let i = 0; i < players.length; i++) {
      const p = players[i]!
      const state: MateState | null = p.flags & PF_ALIVE ? 'alive' : p.flags & PF_ESCAPED ? 'escaped' : p.flags & PF_CAUGHT ? 'out' : null
      if (p.id === me || !state) continue
      const mate = (this.mates[n] ??= { pos: { x: 0, z: 0 }, state, speaking: false })
      mate.pos.x = p.x
      mate.pos.z = p.z
      mate.state = state
      mate.speaking = (speaking & (1 << p.id)) !== 0
      mates[n++] = mate
    }
    if (mates.length > n) mates.length = n
  }

  /** `breaker` is the one in reach that is still to be thrown, or −1; `progress` 0..1; `lastThrown` the one thrown last. */
  setHold(breaker: number, progress: number, lastThrown: number | undefined): void {
    const { view } = this
    if (this.holding >= 0 && this.holding === lastThrown) this.hud.completeHold(view.now)
    this.holding = breaker
    view.hold = breaker < 0 ? null : progress
  }

  /** While the player is held; null when they are not. */
  setStruggle(view: StruggleView | null): void {
    this.struggling = view !== null
    this.prompt.update(view, this.view.now)
  }

  /** Puts everything away, the menu too. For when no more frames will come. */
  off(): void {
    const { view } = this
    this.pause.close()
    this.hud.setHint(false)
    view.timeLeftS = view.stamina = view.hold = view.voice = view.noise = view.held = null
    this.setStruggle(null)
    view.mates.length = 0
    this.update(false)
  }

  /**
   * `playing` is whether the player is in the maze, in their own skin: the map is theirs only then. `cut` takes that
   * away without a fade, for a scene that is to have the whole screen from its first frame. `steering`: whether their
   * controls do anything, as they also do in the lobby.
   */
  update(playing: boolean, cut = false, steering = playing): void {
    const { view } = this
    if (playing && view.now - this.lookedAt >= LOOK_MS) {
      this.lookedAt = view.now
      this.look()
    }
    view.thrown = 0
    for (let i = 0; i < view.breakers.length; i++) if (view.breakers[i]!.thrown) view.thrown++
    view.exitOpen = view.doors.exit
    this.hud.update(view)
    this.hud.setControls(steering && !cut ? (this.input.hint ?? null) : null)
    this.pause.showTime(view.timeLeftS)
    const mapped = playing && !this.pause.isOpen
    this.showMap(mapped, cut)
    if (mapped) this.minimap.draw(view)
  }

  dispose(): void {
    this.hud.dispose()
    this.minimap.dispose()
    this.prompt.dispose()
    this.pause.dispose()
  }

  /** A map that goes away comes back small. */
  private showMap(on: boolean, cut = false): void {
    if (on === this.mapShown) return
    this.mapShown = on
    this.minimap.show(on, cut)
    this.input.setMapShown(on)
  }

  private look(): void {
    const { view } = this
    const { explored, map } = view
    explored.see(view.me.pos, view.doors)
    for (let i = 0; i < view.mates.length; i++) if (view.mates[i]!.state === 'alive') explored.see(view.mates[i]!.pos, view.doors)
    view.exitSeen = explored.exitSeen
    for (let i = 0; i < view.breakers.length; i++) {
      const breaker = view.breakers[i]!
      if (breaker.seen) continue
      const { c, r } = map.cellOf(breaker.pos)
      breaker.seen = explored.has(c, r)
    }
  }
}
