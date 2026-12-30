/** The maze as far as anybody has seen it. Ahead is up; enlarged, the map stands still instead and the arrow turns. */
import type { Explored } from '../game/explored'
import type { MallMap } from '../sim/map'
import type { Doors, Vec2 } from '../sim/types'
import type { MateState } from './hud'
import { MAP_LARGE, mapSize, rule } from './layout'
import { EASE, EXIT_SIGN, fade, INK, LINE, NIGHT, Z } from './theme'

export interface MinimapView {
  map: MallMap
  explored: Explored
  /** `yaw` in radians. */
  me: { pos: Vec2; yaw: number }
  mates: { pos: Vec2; state: MateState; speaking?: boolean }[]
  breakers: { pos: Vec2; thrown: boolean; seen: boolean }[]
  exitSeen: boolean
  doors: Doors
}

/** Metres to a CSS pixel. */
const METRES = 0.25
/** Smaller changes than these are not worth drawing. */
const STEP_M = 0.25
const STEP_YAW = Math.PI / 90
const MAX_PIXEL_RATIO = 2
/** Closer to the player's arrow than this, a breaker's mark would be hidden by it. In the unit of the marks. */
const COVERED = 8
/** Enlarged: the most CSS pixels a cell gets, and the space kept free around what was seen. */
const LARGE_CELL = 12
const LARGE_MARGIN = 16
/** From this size on the marks grow with the map. */
const BIG = 400
const BIG_MARKS = 1.5
/** No side of the painted plan is longer, in device pixels. */
const MAX_PLAN = 2560

const LINES = 0.7
/** About a fifth, once the plan is drawn at `LINES`. */
const FLOOR = fade(LINE, 0.3)

const CSS = `
#minimap { position: fixed; z-index: ${Z.hud}; pointer-events: none; border-radius: 50%; background: ${fade(NIGHT, 0.6)};
  box-shadow: 0 0 0 1px ${fade(LINE, 0.2)}; transition: opacity 150ms ease-out; }
#minimap.gone { opacity: 0; visibility: hidden; transition: opacity 150ms ease-out, visibility 0s 150ms; }
#minimap.cut { transition: none; }
${rule('#minimap', 'map')}
#minimap.large { z-index: ${Z.mapLarge}; inset: 0; margin: auto; width: ${MAP_LARGE * 100}vmin; height: ${MAP_LARGE * 100}vmin;
  border-radius: 4px; background: ${fade(NIGHT, 0.88)}; animation: minimap-in 150ms ${EASE}; }
@keyframes minimap-in { from { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { #minimap.large { animation: none; } #minimap, #minimap.gone { transition: none; } }
`

/** The floor plan by itself, unturned. Each cell is painted once, when it is first seen. */
class Plan {
  readonly canvas = document.createElement('canvas')
  private readonly ctx = this.canvas.getContext('2d')
  private source: readonly number[] | null = null
  private painted = 0
  /** Device pixels to a cell. */
  cell = 0

  update(map: MallMap, explored: Explored, cell: number, line: number): void {
    const { ctx, canvas } = this
    if (!ctx) return
    const { cells } = explored
    if (cells !== this.source || cell !== this.cell) {
      this.source = cells
      this.cell = cell
      this.painted = 0
      // Which also clears it.
      canvas.width = map.w * cell
      canvas.height = map.h * cell
    }
    for (; this.painted < cells.length; this.painted++) {
      const i = cells[this.painted]!
      this.paint(ctx, map, i % map.w, Math.floor(i / map.w), line)
    }
  }

  private paint(ctx: CanvasRenderingContext2D, map: MallMap, c: number, r: number, line: number): void {
    const { cell } = this
    const x = c * cell
    const y = r * cell
    ctx.fillStyle = FLOOR
    ctx.fillRect(x, y, cell, cell)
    // A line where the floor ends for good. Where it was merely not seen any further there is none.
    ctx.fillStyle = LINE
    if (isWall(map, c - 1, r)) ctx.fillRect(x, y, line, cell)
    if (isWall(map, c + 1, r)) ctx.fillRect(x + cell - line, y, line, cell)
    if (isWall(map, c, r - 1)) ctx.fillRect(x, y, cell, line)
    if (isWall(map, c, r + 1)) ctx.fillRect(x, y + cell - line, cell, line)
  }
}

function isWall(map: MallMap, c: number, r: number): boolean {
  const kind = map.kindAt(c, r)
  return kind === '#' || kind === ' '
}

/** The middle of the exit, or null if the map has none. */
function exitOf(map: MallMap): Vec2 | null {
  let [n, x, z] = [0, 0, 0]
  for (let r = 0; r < map.h; r++) {
    for (let c = 0; c < map.w; c++) {
      if (!map.isExit(c, r)) continue
      n++
      x += (c + 0.5) * map.cell
      z += (r + 0.5) * map.cell
    }
  }
  return n ? { x: x / n, z: z / n } : null
}

export class Minimap {
  private readonly style = document.createElement('style')
  private readonly canvas = document.createElement('canvas')
  private readonly ctx = this.canvas.getContext('2d')
  private readonly plan = new Plan()
  private readonly abort = new AbortController()
  private large = false
  private shown = true
  /** Whether to draw even if nothing in the view changed. */
  private stale = true
  /** CSS pixels, and device pixels to each. */
  private size = 0
  private ratio = 1
  private map: MallMap | null = null
  private exit: Vec2 | null = null
  /** What the last drawing was made from. */
  private readonly was: number[] = []
  private n = 0
  // From metres to device pixels: x' = ax + cz + e, y' = bx + dz + f.
  private a = 0
  private b = 0
  private c = 0
  private d = 0
  private e = 0
  private f = 0

  constructor(parent: HTMLElement) {
    this.style.textContent = CSS
    this.canvas.id = 'minimap'
    parent.append(this.style, this.canvas)
    window.addEventListener('resize', () => this.resize(), { signal: this.abort.signal })
    this.resize()
  }

  setLarge(on: boolean): void {
    if (on === this.large) return
    this.large = on
    this.canvas.classList.toggle('large', on)
    this.resize()
  }

  /** With `cut` it is gone at once, instead of fading. */
  show(on: boolean, cut = false): void {
    if (on === this.shown) return
    this.shown = on
    this.canvas.classList.toggle('cut', !on && cut)
    this.canvas.classList.toggle('gone', !on)
  }

  draw(v: MinimapView): void {
    if (!this.changed(v)) return
    this.stale = false
    if (v.map !== this.map) {
      this.map = v.map
      this.exit = exitOf(v.map)
    }
    const { ctx } = this
    if (!ctx) return
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
    this.aim(v)
    this.drawPlan(ctx, v)
    for (let i = 0; i < v.breakers.length; i++) if (v.breakers[i]!.seen) this.drawBreaker(ctx, v.breakers[i]!, v.me.pos)
    if (v.exitSeen && this.exit) this.drawExit(ctx, this.exit)
    for (let i = 0; i < v.mates.length; i++) if (v.mates[i]!.state !== 'escaped') this.drawMate(ctx, v.mates[i]!)
    this.drawMe(ctx, v.me)
  }

  dispose(): void {
    this.abort.abort()
    this.canvas.remove()
    this.style.remove()
  }

  /** Whether the marks must be small, or they would cover the corridors. */
  private get small(): boolean {
    return !this.large && this.size <= mapSize(0)
  }

  private resize(): void {
    const { innerWidth: w, innerHeight: h, devicePixelRatio } = window
    this.size = this.large ? Math.round(MAP_LARGE * Math.min(w, h)) : mapSize(h)
    this.ratio = Math.min(devicePixelRatio || 1, MAX_PIXEL_RATIO)
    this.canvas.width = this.canvas.height = Math.round(this.size * this.ratio)
    this.stale = true
  }

  private changed(v: MinimapView): boolean {
    this.n = 0
    let changed = this.stale || v.map !== this.map
    changed = this.note(v.explored.version) || changed
    changed = this.note(Number(v.exitSeen)) || changed
    changed = this.noteAt(v.me.pos) || changed
    changed = this.note(Math.round(v.me.yaw / STEP_YAW)) || changed
    changed = this.note(v.mates.length) || changed
    for (let i = 0; i < v.mates.length; i++) {
      const { pos, state, speaking } = v.mates[i]!
      changed = this.noteAt(pos) || changed
      changed = this.note((state === 'alive' ? 0 : state === 'out' ? 1 : 2) + (speaking ? 4 : 0)) || changed
    }
    for (let i = 0; i < v.breakers.length; i++) {
      const { pos, seen, thrown } = v.breakers[i]!
      changed = this.noteAt(pos) || changed
      changed = this.note(Number(seen) + 2 * Number(thrown)) || changed
    }
    return changed
  }

  private noteAt(pos: Vec2): boolean {
    const x = this.note(Math.round(pos.x / STEP_M))
    return this.note(Math.round(pos.z / STEP_M)) || x
  }

  /** Whether the next number of the view is another than last time. */
  private note(value: number): boolean {
    const i = this.n++
    if (this.was[i] === value) return false
    this.was[i] = value
    return true
  }

  /** Chooses what of the maze is where on the canvas. */
  private aim({ map, explored: { bounds }, me }: MinimapView): void {
    const middle = this.canvas.width / 2
    let { x, z } = me.pos
    let yaw = me.yaw
    let scale = this.ratio / METRES
    if (this.large) {
      yaw = 0
      const seen = bounds.c1 >= 0
      const across = seen ? Math.max(bounds.c1 - bounds.c0, bounds.r1 - bounds.r0) + 1 : 1
      scale = (Math.min((this.size - 2 * LARGE_MARGIN) / across, LARGE_CELL) * this.ratio) / map.cell
      if (seen) {
        x = ((bounds.c0 + bounds.c1 + 1) / 2) * map.cell
        z = ((bounds.r0 + bounds.r1 + 1) / 2) * map.cell
      }
    }
    // The player's right is (cos, −sin) and ahead is (sin, cos): seen from above, the simulation is mirrored.
    this.a = Math.cos(yaw) * scale
    this.b = 0 - Math.sin(yaw) * scale
    this.c = this.b
    this.d = -this.a
    this.e = middle - this.a * x - this.c * z
    this.f = middle - this.b * x - this.d * z
  }

  private drawPlan(ctx: CanvasRenderingContext2D, { map, explored }: MinimapView): void {
    const perCell = Math.hypot(this.a, this.b) * map.cell
    const cell = Math.max(1, Math.min(Math.ceil(perCell - 1e-6), Math.floor(MAX_PLAN / Math.max(map.w, map.h))))
    this.plan.update(map, explored, cell, Math.min(Math.ceil(this.ratio), cell))
    // From the plan's pixels.
    const k = map.cell / cell
    ctx.setTransform(this.a * k, this.b * k, this.c * k, this.d * k, this.e, this.f)
    ctx.globalAlpha = LINES
    ctx.drawImage(this.plan.canvas, 0, 0)
    ctx.globalAlpha = 1
  }

  /** Device pixels to the unit in which the marks are drawn. */
  private get unit(): number {
    return this.ratio * (this.large && this.size >= BIG ? BIG_MARKS : 1)
  }

  /** From here on in CSS pixels, or somewhat more on a big map, with the origin at `pos`. */
  private at(ctx: CanvasRenderingContext2D, { x, z }: Vec2): void {
    const k = this.unit
    ctx.setTransform(k, 0, 0, k, this.a * x + this.c * z + this.e, this.b * x + this.d * z + this.f)
    ctx.lineWidth = 1.25
    ctx.strokeStyle = ctx.fillStyle = INK
  }

  /** Under the player's arrow it is drawn larger, as a frame about it. */
  private drawBreaker(ctx: CanvasRenderingContext2D, { pos, thrown }: { pos: Vec2; thrown: boolean }, me: Vec2): void {
    this.at(ctx, pos)
    const covered = (Math.hypot(pos.x - me.x, pos.z - me.z) * Math.hypot(this.a, this.b)) / this.unit < COVERED
    const half = covered ? 8.5 : 3.5
    ctx.strokeRect(-half, -half, 2 * half, 2 * half)
    if (thrown) ctx.fillRect(-half, -half, 2 * half, 2 * half)
  }

  private drawExit(ctx: CanvasRenderingContext2D, pos: Vec2): void {
    this.at(ctx, pos)
    ctx.beginPath()
    for (const line of EXIT_SIGN) for (let i = 0; i < line.length; i++) {
      const [x, y] = line[i]!
      if (i) ctx.lineTo(x - 7, y - 7)
      else ctx.moveTo(x - 7, y - 7)
    }
    ctx.stroke()
  }

  private drawMate(ctx: CanvasRenderingContext2D, { pos, state, speaking }: MinimapView['mates'][number]): void {
    this.at(ctx, pos)
    ctx.beginPath()
    ctx.arc(0, 0, this.small ? 2 : 3, 0, 2 * Math.PI)
    if (state === 'alive') ctx.fill()
    else ctx.stroke()
    if (!speaking) return
    ctx.beginPath()
    ctx.arc(0, 0, this.small ? 4.5 : 6, 0, 2 * Math.PI)
    ctx.stroke()
  }

  private drawMe(ctx: CanvasRenderingContext2D, me: { pos: Vec2; yaw: number }): void {
    this.at(ctx, me.pos)
    if (this.large) ctx.rotate(me.yaw)
    ctx.beginPath()
    const [w, h] = this.small ? [7, 9] : [9, 11]
    const tail = (h - 1) / 2
    ctx.moveTo(0, tail - h)
    ctx.lineTo(w / 2, tail)
    ctx.lineTo(0, tail - 2.5)
    ctx.lineTo(-w / 2, tail)
    ctx.closePath()
    ctx.lineWidth = 3
    ctx.strokeStyle = NIGHT
    ctx.stroke()
    ctx.fill()
  }
}
