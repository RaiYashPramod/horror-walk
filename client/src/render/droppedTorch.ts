/** A torch on the floor, still alight. All glow: whether a real light lies with it is up to `MallLights.lend`. */
import { smoothstep, uniform, uv } from 'three/tsl'
import * as THREE from 'three/webgpu'
import type { Vec2 } from '../sim/types'
import { toScene } from './coords'
import { onActorLayer } from './rig'

const LENS_HEIGHT = 0.045
/** Metres of floor it lights. */
const REACH = 2.6

export class DroppedTorch {
  readonly group = new THREE.Group()
  /** Radians, in simulation space. */
  yaw = 0
  private readonly level = uniform(0)

  constructor() {
    this.group.name = 'dropped torch'
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.03, 0.022, 0.2, 8).rotateX(Math.PI / 2),
      new THREE.MeshStandardNodeMaterial({ color: 0x15171a, roughness: 0.6 }),
    )
    body.position.y = 0.03
    const glow = () => new THREE.MeshBasicNodeMaterial({
      color: 0xfff1dc, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    })
    const glass = glow()
    glass.opacityNode = this.level
    const lens = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 6), glass)
    lens.position.set(0, LENS_HEIGHT, -0.11)
    // What it throws along the floor: narrow and bright at the lens, spreading and gone at the far end.
    const pool = glow()
    const across = uv().x.sub(0.5).abs().mul(2)
    const spread = uv().y.mul(0.85).add(0.15)
    pool.opacityNode = smoothstep(0, spread, across).oneMinus().mul(uv().y.oneMinus().pow(1.6)).mul(this.level).mul(0.5)
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(1.2, REACH).rotateX(-Math.PI / 2).translate(0, 0, -REACH / 2), pool)
    floor.position.set(0, 0.012, -0.1)
    this.group.add(body, lens, floor)
    onActorLayer(this.group, false)
    this.group.visible = false
  }

  /** `level` 0 takes it away. */
  set(at: Vec2, yaw: number, level: number): void {
    this.group.visible = level > 0
    this.level.value = level
    this.yaw = yaw
    toScene(at, 0, this.group.position)
    this.group.rotation.y = -yaw
  }

  dispose(): void {
    this.group.removeFromParent()
    for (const mesh of this.group.children as THREE.Mesh[]) {
      mesh.geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
    }
  }
}
