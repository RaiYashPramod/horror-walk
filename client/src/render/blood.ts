// Blood: on the lens, as one pass over the finished picture or as a canvas in front of it, and on the floor.
import { atan, mix, screenUV, smoothstep, texture, uniform, uv, vec2, vec3, viewportSize } from 'three/tsl'
import * as THREE from 'three/webgpu'
import { hash } from './lightPlan'

/** Texels of the mask, which covers the screen. */
export const MASK_W = 480
export const MASK_H = 270

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1)
const step01 = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/**
 * Where blood lands on a lens, and runs. RGBA rows from the top: red is how thick a spatter is, green how near the
 * middle of a run, blue when the run gets there, as `run`, and alpha how much of the spatter drains into runs.
 */
export function bloodMask(seed: number, aspect: number, out: Uint8Array = new Uint8Array(MASK_W * MASK_H * 4)): Uint8Array<ArrayBuffer> {
  out.fill(0)
  let n = 0
  const dice = () => hash(seed, n++, 77)
  /** Adds a drop, `long` times as long as wide along `angle`. Lengths are in screen heights. */
  const drop = (x: number, y: number, r: number, long: number, angle: number, thick: number, drains: number) => {
    const reach = r * long
    const [ca, sa] = [Math.cos(angle), Math.sin(angle)]
    const [bend, phase] = [r > 0.03 ? 0.08 + 0.12 * dice() : 0.1 * dice(), 6.3 * dice()]
    const lobes = 2 + Math.floor(3 * dice())
    for (let j = Math.max(Math.floor((y - reach) * MASK_H), 0); j < Math.min((y + reach) * MASK_H, MASK_H); j++) {
      for (let i = Math.max(Math.floor(((x - reach) / aspect) * MASK_W), 0); i < Math.min(((x + reach) / aspect) * MASK_W, MASK_W); i++) {
        const dx = (i / MASK_W) * aspect - x
        const dy = j / MASK_H - y
        const [u, v] = [(dx * ca + dy * sa) / reach, (dy * ca - dx * sa) / r]
        const a = Math.atan2(v, u)
        const q = (u * u + v * v) * (1 + bend * Math.sin(lobes * a + phase) + 0.45 * bend * Math.sin((2 * lobes + 1) * a + 2 * phase))
        if (q >= 1) continue
        const k = 4 * (j * MASK_W + i)
        // Where drops meet they run together, and are thicker.
        out[k] = 255 - (255 - out[k]!) * (1 - thick * (1 - q))
        out[k + 3] = Math.max(out[k + 3]!, 255 * drains)
      }
    }
  }
  const run = (x: number, y: number, width: number, length: number) => {
    const [p1, p2, p3] = [6.3 * dice(), 6.3 * dice(), 6.3 * dice()]
    const sway = 0.004 + 0.012 * dice()
    // Each sets off when it is heavy enough, and slows down in its own way.
    const [waits, slows] = [0.35 * dice(), 1 + 1.4 * dice()]
    for (let j = Math.max(Math.floor(y * MASK_H), 0); j < Math.min((y + length) * MASK_H, MASK_H); j++) {
      const t = (j / MASK_H - y) / length
      const middle = x + sway * (Math.sin(7 * t + p1) - Math.sin(p1) + 0.5 * (Math.sin(19 * t + p2) - Math.sin(p2)))
      const full = width * (1 - 0.45 * t + 0.28 * Math.sin(14 * t + p3) + 1.8 * Math.exp(-11 * t))
      // Round at the top, where the drop it came from will have drained away.
      const half = full * Math.sqrt(1 - (1 - Math.min((j / MASK_H - y + 0.5 / MASK_H) / full, 1)) ** 2)
      if (!(half > 0)) continue
      for (let i = Math.max(Math.floor(((middle - half) / aspect) * MASK_W), 0); i < Math.min(((middle + half) / aspect) * MASK_W, MASK_W); i++) {
        const off = ((i / MASK_W) * aspect - middle) / half
        const thick = 255 * (1 - off * off)
        const k = 4 * (j * MASK_W + i)
        if (!(thick > out[k + 1]!)) continue
        out[k + 1] = thick
        out[k + 2] = 255 * (waits + (1 - waits) * t ** slows)
      }
    }
  }
  // One burst from low down on one side: long drops that fly away from it, the big ones near.
  const side = dice() < 0.5 ? -1 : 1
  const from = { x: aspect * (0.5 + side * 0.25), y: 0.7 }
  for (let i = 0; i < 120; i++) {
    const near = i < 22
    const a = -Math.PI / 2 - side * 0.35 + (dice() - 0.5) * (near ? 6.3 : 3.8)
    const d = near ? 0.03 + 0.27 * dice() : 0.12 + 1.1 * dice() ** 0.8
    const r = near ? 0.03 + 0.07 * dice() ** 1.6 : 0.004 + 0.03 * dice() ** 4
    const [x, y] = [from.x + d * Math.cos(a), from.y + d * Math.sin(a)]
    const runs = r > 0.017 && y < 0.85 && dice() < 0.75
    drop(x, y, r, 1 + (near ? 0.5 : 2.4 * d) * dice(), a, 0.45 + 0.4 * dice(), runs ? 0.4 + 0.5 * dice() : 0)
    if (runs) run(x + (dice() - 0.5) * r, y, 0.0035 + 0.007 * dice() + 0.05 * r, 0.12 + 0.75 * dice() ** 1.4)
  }
  // Never flat: it lies thicker here than there.
  const [p1, p2] = [6.3 * dice(), 6.3 * dice()]
  for (let k = 0; k < out.length; k += 4) {
    if (!out[k]) continue
    const [i, j] = [(k / 4) % MASK_W, Math.floor(k / 4 / MASK_W)]
    out[k] = out[k]! * (0.8 + 0.12 * Math.sin(i * 0.11 + p1 + 2 * Math.sin(j * 0.07)) + 0.08 * Math.sin(j * 0.23 + p2 + 2 * Math.sin(i * 0.13)))
  }
  return out as Uint8Array<ArrayBuffer>
}

/** How long, as `run`, the thick front of a run is. */
const FRONT = 0.09

/** Thickness 0..1 of blood at one texel. The pass below does the same sum. */
export function thicknessAt(mask: Uint8Array, k: number, splat: number, run: number): number {
  const when = mask[k + 2]! / 255
  const here = run <= 0 ? 0 : 1 - step01(run - 0.03, run, when)
  const front = 1 - Math.min(Math.abs(run - when) / FRONT, 1)
  const spatter = (mask[k]! / 255) * (1 - (mask[k + 3]! / 255) * 0.6 * run)
  return Math.max(spatter, (mask[k + 1]! / 255) * here * (0.62 + 0.38 * front)) * splat
}

/** From nothing over a thin, clear edge to where it covers. */
const EDGE = [0.1, 0.4] as const
/** Thin and thick, as they are on the screen. Dark: it must read as red without ever lighting up the picture. */
const THIN = [0.27, 0.008, 0.01] as const
const THICK = [0.055, 0.0, 0.003] as const

/** Blood on the lens, however it is drawn. */
export interface Lens {
  /** A new spatter, to be shown later. */
  grow(seed: number): void
  /** 0 and 0 takes it away. */
  show(splat: number, run: number): void
  dispose(): void
}

const aspectNow = () => (globalThis.innerWidth || 16) / (globalThis.innerHeight || 9)

/** As part of the picture, which it bends a little. `on` while there is any. */
export class LensPass implements Lens {
  on = false
  private readonly mask = new THREE.DataTexture(bloodMask(1, 16 / 9), MASK_W, MASK_H)
  private readonly splat = uniform(0)
  private readonly run = uniform(0)

  constructor() {
    this.mask.minFilter = this.mask.magFilter = THREE.LinearFilter
    this.mask.needsUpdate = true
  }

  grow(seed: number): void {
    bloodMask(seed, aspectNow(), this.mask.image.data as Uint8Array)
    this.mask.needsUpdate = true
  }

  show(splat: number, run: number): void {
    this.on = splat > 0
    this.splat.value = splat
    this.run.value = run
  }

  private thickness(at: THREE.Node<'vec2'>): THREE.Node<'float'> {
    const m = texture(this.mask, at)
    const here = smoothstep(this.run.sub(0.03), this.run, m.b).oneMinus().mul(this.run.greaterThan(0).select(1, 0))
    const front = this.run.sub(m.b).abs().div(FRONT).min(1).oneMinus()
    const spatter = m.r.mul(m.a.mul(this.run).mul(0.6).oneMinus())
    return spatter.max(m.g.mul(here).mul(front.mul(0.38).add(0.62))).mul(this.splat)
  }

  /** `picture` gives the finished picture, displaced by so much of the screen. */
  over(picture: (bend: THREE.Node<'vec2'>) => THREE.Node<'vec3'>): THREE.Node<'vec3'> {
    const e = 1.5 / MASK_H
    const t = this.thickness(screenUV).toVar()
    const slope = vec2(this.thickness(screenUV.add(vec2(e, 0))).sub(t), this.thickness(screenUV.add(vec2(0, e))).sub(t)).toVar()
    const bend = slope.mul(18).clamp(-3, 3).div(viewportSize)
    const cover = smoothstep(EDGE[0], EDGE[1], t)
    const body = smoothstep(0.2, 0.85, t)
    const wet = slope.dot(vec2(-3, -5)).clamp(0, 1).pow(3).mul(cover).mul(0.1)
    const seen = picture(bend)
    const red = mix(vec3(...THIN), vec3(...THICK), body).add(seen.mul(vec3(0.45, 0.02, 0.02)).mul(body.oneMinus()))
    return mix(seen, red, cover.mul(body.mul(0.27).add(0.7))).add(vec3(1, 0.75, 0.7).mul(wet))
  }

  dispose(): void {
    this.mask.dispose()
  }
}

/** How many times the canvas is redrawn while the blood runs. */
const RUN_STEPS = 14

/** The same in front of the picture, where that cannot have another pass. Redrawn only when it changes. */
export class LensCanvas implements Lens {
  /** How often it has been drawn, for tests. */
  draws = 0
  private readonly mask = new Uint8Array(MASK_W * MASK_H * 4)
  /** Where in the mask there is anything, most of it being empty. */
  private wet = new Uint32Array(0)
  private canvas: HTMLCanvasElement | null = null
  private ctx: CanvasRenderingContext2D | null = null
  private image: ImageData | null = null
  private drawn = -1

  grow(seed: number): void {
    const { mask } = this
    bloodMask(seed, aspectNow(), mask)
    this.wet = new Uint32Array(MASK_W * MASK_H).map((_, i) => 4 * i).filter((k) => mask[k]! > 0 || mask[k + 1]! > 0)
    this.image?.data.fill(0)
  }

  /** Does beforehand what would hold up the frame in which it first shows. */
  prepare(): void {
    if (this.canvas) return
    this.canvas = document.createElement('canvas')
    this.canvas.id = 'lens-blood'
    this.canvas.width = MASK_W
    this.canvas.height = MASK_H
    // Above the picture; below the touch controls, the black and every menu.
    this.canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:4;pointer-events:none'
    this.ctx = this.canvas.getContext('2d')
    this.image = this.ctx?.createImageData(MASK_W, MASK_H) ?? null
  }

  show(splat: number, run: number): void {
    if (splat <= 0) {
      if (this.drawn >= 0) this.canvas?.remove()
      this.drawn = -1
      return
    }
    const step = Math.floor(run * RUN_STEPS)
    if (step === this.drawn) return
    this.prepare()
    if (this.drawn < 0) document.body.append(this.canvas!)
    this.drawn = step
    this.draw(splat, step / RUN_STEPS)
  }

  dispose(): void {
    this.canvas?.remove()
  }

  private draw(splat: number, run: number): void {
    this.draws++
    const { ctx, image, mask, wet } = this
    if (!ctx || !image) return
    const { data } = image
    for (let i = 0; i < wet.length; i++) {
      const k = wet[i]!
      const t = thicknessAt(mask, k, splat, run)
      const body = step01(0.2, 0.85, t)
      data[k] = 255 * (THIN[0] + (THICK[0] - THIN[0]) * body)
      data[k + 1] = 255 * (THIN[1] + (THICK[1] - THIN[1]) * body)
      data[k + 2] = 255 * (THIN[2] + (THICK[2] - THIN[2]) * body)
      data[k + 3] = 255 * step01(EDGE[0], EDGE[1], t) * (0.7 + 0.27 * body)
    }
    ctx.putImageData(image, 0, 0)
  }
}

/** Metres it reaches ahead, at its widest, and how much wider it is than that. */
const POOL_M = 0.78
const POOL_WIDE = 1.25

/** What lies on the floor afterwards: the pool, and the torch that lights it. */
export class FloorShot {
  readonly group = new THREE.Group()
  private readonly pool: THREE.Mesh
  private readonly torch = new THREE.Group()
  private readonly size = uniform(0)

  constructor() {
    this.group.name = 'catch floor'
    const wet = new THREE.MeshStandardNodeMaterial({ color: 0x5c0505, roughness: 0.2, transparent: true, depthWrite: false })
    const at = uv().sub(0.5).mul(2)
    const angle = atan(at.y, at.x)
    const ragged = angle.mul(2).add(1).sin().mul(0.13).add(angle.mul(3).add(4).sin().mul(0.08)).add(angle.mul(7).sin().mul(0.035))
    const rim = this.size.mul(ragged.add(0.75))
    const inside = rim.sub(at.length())
    wet.opacityNode = smoothstep(0, 0.02, inside).mul(0.97)
    // It never goes quite black where the beam misses it.
    wet.emissiveNode = vec3(0.01, 0.0002, 0.0002)
    this.pool = new THREE.Mesh(new THREE.PlaneGeometry(POOL_M, POOL_M).rotateX(-Math.PI / 2), wet)
    this.pool.name = 'catch blood'
    this.pool.scale.x = POOL_WIDE
    this.pool.receiveShadow = true
    this.pool.renderOrder = 1

    const metal = new THREE.MeshStandardNodeMaterial({ color: 0x15181a, roughness: 0.5, metalness: 0.4 })
    const lens = new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(0xfff1dc).multiplyScalar(4) })
    // Lying along −z, its light at the origin.
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.017, 0.15, 12).rotateX(Math.PI / 2).translate(0, 0, 0.125), metal)
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.02, 0.05, 12).rotateX(-Math.PI / 2).translate(0, 0, 0.025), metal)
    const glass = new THREE.Mesh(new THREE.CircleGeometry(0.024, 14).rotateY(Math.PI).translate(0, 0, -0.001), lens)
    this.torch.add(barrel, collar, glass)
    this.group.add(this.pool, this.torch)
  }

  /** `pool` 0..1 is how far it has spread. */
  place(blood: { pool: number; poolPos: THREE.Vector3; poolYaw: number }, torch: { pos: THREE.Vector3; yaw: number; pitch: number }): void {
    this.group.visible = true
    this.size.value = blood.pool
    this.pool.visible = blood.pool > 0
    this.pool.position.copy(blood.poolPos)
    this.pool.position.y += 0.005
    this.pool.rotation.y = -blood.poolYaw
    this.torch.position.copy(torch.pos)
    this.torch.rotation.set(torch.pitch, -torch.yaw, 0, 'YXZ')
  }

  hide(): void {
    this.group.visible = false
  }
}
