// The pictures of old blood that `stains.ts` puts on walls and floors, painted once when they are first needed. Each
// texel says only how thick the blood is there; the material makes colour, cover and gloss of that.
import { hash } from './lightPlan'

/** A picture's place in the atlas, in eighths of its side, and how large it is in the world, in metres. */
export interface Tile { x: number; y: number; w: number; h: number; wide: number; tall: number }

export const TILES = {
  /** One hand that slid down, and two. */
  hand: { x: 0, y: 0, w: 2, h: 4, wide: 0.4, tall: 0.8 },
  hands: { x: 2, y: 0, w: 2, h: 4, wide: 0.5, tall: 0.95 },
  splatter: { x: 4, y: 0, w: 4, h: 4, wide: 1.4, tall: 1.4 },
  drips: { x: 0, y: 4, w: 2, h: 4, wide: 0.7, tall: 1.4 },
  runs: { x: 2, y: 5, w: 2, h: 3, wide: 0.6, tall: 0.9 },
  /** Fingers along a wall, and a shoulder. Both begin on the left. */
  fingers: { x: 4, y: 4, w: 4, h: 1, wide: 1.8, tall: 0.45 },
  shoulder: { x: 4, y: 5, w: 4, h: 1, wide: 1.8, tall: 0.45 },
  /** The foot of a wall, down to the floor, and the floor from that wall on. */
  soaked: { x: 2, y: 4, w: 2, h: 1, wide: 1.2, tall: 0.6 },
  pool: { x: 6, y: 6, w: 2, h: 2, wide: 1.2, tall: 0.9 },
  drops: { x: 4, y: 6, w: 2, h: 2, wide: 1, tall: 0.8 },
} as const satisfies Record<string, Tile>
export type TileName = keyof typeof TILES

const EIGHTHS = 8
/** The pictures are the same for every maze. */
const SEED = 41

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1)
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const ease = (t: number) => t * t * (3 - 2 * t)

/** Smooth noise 0..1 with one bump per unit. */
function noise(x: number, y: number, seed: number): number {
  const [i, j] = [Math.floor(x), Math.floor(y)]
  const [u, v] = [ease(x - i), ease(y - j)]
  const at = (a: number, b: number) => hash(a + 512, b + 512, seed)
  return mix(mix(at(i, j), at(i + 1, j), u), mix(at(i, j + 1), at(i + 1, j + 1), u), v)
}

/** Texels that are painted at a go. */
const AT_ONCE = 6000

/**
 * Paints one tile, in metres from its top left corner. Whatever overlaps gets thicker. Nothing is painted until its
 * `strokes` are run, in order, so that they can be spread over frames.
 */
class Painter {
  readonly strokes: (() => void)[] = []
  readonly wide: number
  readonly tall: number
  private readonly x0: number
  private readonly y0: number
  private readonly w: number
  private readonly h: number
  private n = 0

  constructor(private readonly data: Uint8Array, private readonly side: number, tile: Tile, private readonly seed: number) {
    const unit = side / EIGHTHS
    this.wide = tile.wide
    this.tall = tile.tall
    this.x0 = tile.x * unit
    this.y0 = tile.y * unit
    this.w = tile.w * unit
    this.h = tile.h * unit
  }

  dice(from = 0, to = 1): number {
    return mix(from, to, hash(this.seed, this.n++, 91))
  }

  private each(x0: number, y0: number, x1: number, y1: number, thick: (x: number, y: number) => number): void {
    const { data, side, w, h, wide, tall } = this
    const [i0, i1] = [Math.max(Math.floor((x0 / wide) * w), 0), Math.min(Math.ceil((x1 / wide) * w), w)]
    const [j0, j1] = [Math.max(Math.floor((y0 / tall) * h), 0), Math.min(Math.ceil((y1 / tall) * h), h)]
    this.rows(j0, j1, i1 - i0, (j) => {
      const y = ((j + 0.5) / h) * tall
      for (let i = i0; i < i1; i++) {
        const v = thick(((i + 0.5) / w) * wide, y)
        if (!(v > 0)) continue
        const k = (this.y0 + j) * side + this.x0 + i
        data[k] = 255 - (255 - data[k]!) * (1 - Math.min(v, 1))
      }
    })
  }

  private rows(from: number, to: number, across: number, row: (j: number) => void): void {
    if (across <= 0) return
    const some = Math.ceil(AT_ONCE / across)
    for (let start = from; start < to; start += some) {
      this.strokes.push(() => {
        for (let j = start; j < Math.min(start + some, to); j++) row(j)
      })
    }
  }

  /** A drop with a ragged rim, `long` times as long as wide along `angle`. */
  blob(x: number, y: number, r: number, thick: number, long = 1, angle = 0): void {
    const reach = r * long * 1.25
    const [ca, sa] = [Math.cos(angle), Math.sin(angle)]
    const lobes = 2 + Math.floor(this.dice(0, 3))
    const [bend, phase] = [r > 0.02 ? this.dice(0.12, 0.3) : this.dice(0, 0.12), this.dice(0, 6.3)]
    this.each(x - reach, y - reach, x + reach, y + reach, (px, py) => {
      const [dx, dy] = [px - x, py - y]
      const [u, v] = [(dx * ca + dy * sa) / (r * long), (dy * ca - dx * sa) / r]
      const a = Math.atan2(v, u)
      const q = (u * u + v * v) * (1 + bend * Math.sin(lobes * a + phase) + 0.5 * bend * Math.sin((2 * lobes + 1) * a + 2 * phase))
      return thick * clamp01(2.2 * (1 - q))
    })
  }

  /** What a finger leaves: a rounded bar, patchy, as skin does not touch everywhere. */
  bar(x0: number, y0: number, x1: number, y1: number, r: number, thick: number): void {
    const [dx, dy] = [x1 - x0, y1 - y0]
    const long = dx * dx + dy * dy
    this.each(Math.min(x0, x1) - r, Math.min(y0, y1) - r, Math.max(x0, x1) + r, Math.max(y0, y1) + r, (x, y) => {
      const t = clamp01(((x - x0) * dx + (y - y0) * dy) / long)
      const d = Math.hypot(x - x0 - t * dx, y - y0 - t * dy) / r
      return thick * clamp01(2.5 * (1 - d)) * (0.45 + 0.75 * noise(x * 130, y * 130, this.seed))
    })
  }

  /**
   * Something wet dragged over a dry wall for `length` metres along `angle`: solid at first, then only along the grain of
   * what drags, and at last not at all.
   */
  drag(x: number, y: number, angle: number, length: number, width: number, thick: number): void {
    const [ca, sa] = [Math.cos(angle), Math.sin(angle)]
    const [bow, phase, grain] = [this.dice(-0.02, 0.02), this.dice(0, 6.3), Math.floor(this.dice(0, 1000))]
    const [x1, y1] = [x + ca * length, y + sa * length]
    const side = width / 2 + 0.03
    this.each(Math.min(x, x1) - side, Math.min(y, y1) - side, Math.max(x, x1) + side, Math.max(y, y1) + side, (px, py) => {
      const along = (px - x) * ca + (py - y) * sa
      const t = along / length
      if (t < 0 || t > 1) return 0
      const across = (py - y) * ca - (px - x) * sa - bow * Math.sin(3 * t) - 0.004 * Math.sin(9 * t + phase)
      const half = (width / 2) * (1 - 0.25 * t)
      const edge = clamp01(2.5 * (1 - Math.abs(across) / half)) * clamp01(along / 0.012)
      if (!edge) return 0
      const bristle = 0.65 * noise(across * 320, along * 9, grain) + 0.35 * noise(across * 110, along * 22, grain + 1)
      return thick * edge * clamp01((1.25 - 1.15 * t) - 1.3 * t * bristle - 0.25 * bristle) * (1 - t ** 6)
    })
  }

  /** Blood that ran down from (`x`, `y`): it thins out, and dries with a bead at its end. */
  run(x: number, y: number, width: number, length: number, thick: number): void {
    // What it ran from.
    this.blob(x, y, width * this.dice(0.5, 1.1), thick, 1.3, this.dice(-0.6, 0.6))
    const [p1, p2, sway] = [this.dice(0, 6.3), this.dice(0, 6.3), this.dice(0.001, 0.006)]
    const middle = (t: number) => x + sway * (Math.sin(5 * t + p1) - Math.sin(p1))
    this.each(x - 0.04, y, x + 0.04, y + length, (px, py) => {
      const t = (py - y) / length
      const half = (width / 2) * (1 - 0.4 * t + 0.15 * Math.sin(17 * t + p2))
      return thick * (0.8 - 0.25 * t) * clamp01(2 * (1 - Math.abs(px - middle(t)) / half))
    })
    this.blob(middle(1), y + length - width * 0.4, width * 0.55, thick, 1.7, Math.PI / 2)
  }

  /** A right hand 18 cm long from the heel to the tip of the middle finger, which points up. `flip` makes it a left one. */
  hand(x: number, y: number, tilt: number, thick: number, flip: boolean): { x: number; y: number; r: number }[] {
    const [ca, sa] = [Math.cos(tilt), Math.sin(tilt)]
    const at = (u: number, v: number) => {
      const across = flip ? -u : u
      return [x + across * ca - v * sa, y + across * sa + v * ca] as const
    }
    // The hollow of the palm hardly touches.
    for (const [u, v, r, much] of [[-0.02, 0.035, 0.026, 1], [0.024, 0.04, 0.023, 0.9], [0, -0.012, 0.03, 0.75], [-0.018, 0.005, 0.02, 0.6], [0.026, 0.005, 0.018, 0.55]] as const) {
      this.blob(...at(u, v), r, thick * much, 1.25, tilt)
    }
    const fingers = [[-0.035, 0.066, -0.17, 0.0085], [-0.012, 0.075, -0.05, 0.009], [0.012, 0.07, 0.05, 0.0085], [0.034, 0.052, 0.2, 0.0075]] as const
    const tips = fingers.map(([u, long, lean, r]) => {
      const foot = -0.04
      const [tu, tv] = [u + Math.sin(lean) * long, foot - Math.cos(lean) * long]
      this.bar(...at(u, foot), ...at(tu, tv), r, thick * 0.8)
      const [tx, ty] = at(tu, tv)
      this.blob(tx, ty, r * 1.1, thick, 1.2, tilt + Math.PI / 2)
      return { x: tx, y: ty, r }
    })
    this.bar(...at(-0.04, 0.025), ...at(-0.077, -0.03), 0.0105, thick * 0.85)
    return tips
  }

  /**
   * Uneven, as it dried, and nothing at the tile's own rim but where `open`: a picture must never end in a straight line,
   * nor run into the next one when it is drawn small.
   */
  finish(open: 'top' | 'bottom' | null = null): void {
    const { data, side, w, h, wide, tall, seed } = this
    const rim = side / 128
    const near = (i: number, n: number) => clamp01((i - 1) / rim) * clamp01((n - 2 - i) / rim)
    this.rows(0, h, w, (j) => {
      const down = open === 'top' ? clamp01((h - 2 - j) / rim) : open === 'bottom' ? clamp01((j - 1) / rim) : near(j, h)
      for (let i = 0; i < w; i++) {
        const k = (this.y0 + j) * side + this.x0 + i
        if (!data[k]) continue
        const [x, y] = [((i + 0.5) / w) * wide, ((j + 0.5) / h) * tall]
        const dried = 0.72 + 0.4 * noise(x * 26, y * 26, seed + 5) - 0.12 * noise(x * 150, y * 150, seed + 6)
        data[k] = Math.min(data[k]! * down * near(i, w) * dried, 255)
      }
    })
  }
}

function slidHand(p: Painter, x: number, y: number, tilt: number, slide: number, flip: boolean): void {
  for (const tip of p.hand(x, y, tilt, 0.85, flip)) {
    p.drag(tip.x, tip.y, Math.PI / 2 + p.dice(-0.05, 0.05), slide * p.dice(0.65, 1.1), tip.r * 2.1, 0.75)
  }
  p.drag(x, y + 0.03, Math.PI / 2 + p.dice(-0.05, 0.05), slide * p.dice(0.5, 0.75), 0.07, 0.6)
}

/** Drops thrown from a point, the far ones small, and drawn out along their way. */
function burst(p: Painter, x: number, y: number, near: number, far: number, reach: number, squash = 1): void {
  for (let i = 0; i < near + far; i++) {
    const close = i < near
    const a = p.dice(0, 6.3)
    const d = reach * (close ? p.dice(0, 0.32) : 0.15 + 0.85 * p.dice() ** 0.7)
    const r = close ? 0.012 + 0.045 * p.dice() ** 2 : 0.0025 + 0.012 * p.dice() ** 4
    p.blob(x + d * Math.cos(a), y + d * Math.sin(a) * squash, r, close ? p.dice(0.5, 0.9) : p.dice(0.6, 0.95), 1 + (close ? 0.6 : (2.2 * d) / reach) * p.dice(), a)
  }
}

const PAINT: Record<TileName, (p: Painter) => void> = {
  hand(p) {
    slidHand(p, 0.2, 0.17, 0.12, 0.68, false)
    p.run(0.17, 0.2, 0.007, 0.42, 0.7)
    p.finish()
  },
  hands(p) {
    slidHand(p, 0.14, 0.17, -0.15, 0.62, true)
    slidHand(p, 0.36, 0.25, 0.2, 0.78, false)
    p.finish()
  },
  splatter(p) {
    const [x, y] = [0.68, 0.55]
    burst(p, x, y, 26, 190, 0.66)
    for (let i = 0; i < 7; i++) p.run(x + p.dice(-0.2, 0.2), y + p.dice(-0.08, 0.12), p.dice(0.006, 0.012), p.dice(0.15, 0.6), 0.75)
    p.finish()
  },
  drips(p) {
    for (let i = 0; i < 16; i++) p.blob(0.35 + p.dice(-0.19, 0.19), 0.15 + p.dice(-0.06, 0.06), p.dice(0.02, 0.055), p.dice(0.5, 0.85), 1.4)
    for (let i = 0; i < 11; i++) p.run(0.35 + p.dice(-0.21, 0.21), p.dice(0.12, 0.2), p.dice(0.007, 0.018), 0.25 + 0.95 * p.dice() ** 1.6, 0.8)
    burst(p, 0.35, 0.2, 0, 26, 0.3)
    p.finish()
  },
  runs(p) {
    p.drag(0.08, 0.1, 0.06, 0.48, 0.1, 0.9)
    for (let i = 0; i < 8; i++) p.run(0.1 + 0.36 * p.dice() ** 1.3, p.dice(0.09, 0.13), p.dice(0.006, 0.013), 0.12 + 0.6 * p.dice() ** 1.8, 0.75)
    p.finish()
  },
  fingers(p) {
    p.hand(0.15, 0.2, 1.2, 0.85, false)
    ;[0.13, 0.165, 0.2, 0.235].forEach((y, i) => p.drag(0.17 + 0.01 * i, y, 0.03 + p.dice(-0.02, 0.02), p.dice(1.1, 1.55), 0.021, 0.85))
    p.drag(0.12, 0.25, 0.05, 0.7, 0.06, 0.55)
    for (let i = 0; i < 4; i++) p.run(0.16 + p.dice(0, 0.4), 0.23, 0.006, p.dice(0.06, 0.17), 0.7)
    p.finish()
  },
  shoulder(p) {
    p.blob(0.14, 0.2, 0.08, 0.8, 1.1)
    p.drag(0.1, 0.2, 0.02, 1.6, 0.24, 0.85)
    p.drag(0.1, 0.16, 0.06, 1.2, 0.09, 0.6)
    for (let i = 0; i < 5; i++) p.run(0.12 + p.dice(0, 0.7), 0.27, 0.007, p.dice(0.05, 0.14), 0.7)
    p.finish()
  },
  soaked(p) {
    // It crept up the wall a little, and more ran down into it.
    for (let i = 0; i < 26; i++) {
      const x = p.dice(-1, 1)
      p.blob(0.6 + 0.42 * x, 0.6 - 0.02 * p.dice(), 0.05 + 0.13 * (1 - x * x) * p.dice(), p.dice(0.45, 0.85))
    }
    for (let i = 0; i < 9; i++) {
      const top = p.dice(0.04, 0.35)
      p.run(0.6 + p.dice(-0.33, 0.33), top, p.dice(0.007, 0.015), 0.62 - top, 0.75)
    }
    burst(p, 0.6, 0.45, 0, 45, 0.5, 0.7)
    p.finish('bottom')
  },
  pool(p) {
    for (let i = 0; i < 34; i++) {
      const [x, y] = [p.dice(-1, 1), p.dice() ** 1.3]
      if (x * x + y * y > 1) continue
      p.blob(0.6 + 0.36 * x, 0.42 * y, p.dice(0.07, 0.14), p.dice(0.4, 0.75), 1.2, p.dice(0, 3))
    }
    p.blob(0.6, 0, 0.3, 0.8, 1.4)
    burst(p, 0.6, 0.25, 0, 40, 0.55)
    p.finish('top')
  },
  drops(p) {
    for (let i = 0; i < 16; i++) {
      const x = p.dice(0.06, 0.94)
      const y = 0.4 + p.dice(-0.16, 0.16)
      const r = 0.004 + 0.016 * p.dice() ** 2
      p.blob(x, y, r, p.dice(0.65, 0.95), p.dice(1, 1.7), p.dice(-0.3, 0.3))
      // A drop that falls from a height throws a few of its own.
      for (let k = 0; k < 4; k++) p.blob(x + p.dice(-4, 4) * r, y + p.dice(-3, 3) * r, r * 0.22, 0.8)
    }
    p.finish()
  },
}

/** Paints the atlas, `side` texels square, one byte each. Yields after every stroke, so that it can be spread over frames. */
export function* paintAtlas(side: number): Generator<void, Uint8Array<ArrayBuffer>> {
  const data = new Uint8Array(side * side)
  let n = 0
  for (const name of Object.keys(TILES) as TileName[]) {
    const painter = new Painter(data, side, TILES[name], SEED + 13 * n++)
    PAINT[name](painter)
    for (const stroke of painter.strokes) {
      stroke()
      yield
    }
  }
  return data
}
