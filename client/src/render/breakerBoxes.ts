// The breakers on the walls: what the players are looking for. Grey boxes until the kit is there. One that has not been
// thrown glimmers coldly, slowly brighter and dimmer; one that has is lit by its own warm pilot lamp.
import { positionGeometry, sin, texture, time, uv, vec3 } from 'three/tsl'
import * as THREE from 'three/webgpu'
import type { MallMap } from '../sim/map'
import { type AssetLibrary, instancePiece, type PiecePose, placePiece } from './assets'
import { disposeTree, keep } from './dispose'
import { BREAKERS, planBreakers } from './dressingPlan'

/** The sizes of `breaker` in `tools/assets/kit.py`, in metres. The wall's face is 0.25 before the origin. */
const BOX = { wide: 0.6, tall: 0.9, deep: 0.12, middle: 1.35 }
const LAMP = { size: 0.1, left: 0.07, up: 1.7, out: 0.155 }
const FACE = 0.25

// Both are far below what blooms: the box can only be seen where nothing is in front of it.
const COLD = vec3(0.3, 0.6, 0.66)
const WARM = vec3(1, 0.33, 0.06)
const BREATH_S = 5
/** Not so bright that the picture turns it white. */
const LAMP_COLOR = new THREE.Color(1, 0.24, 0.025).multiplyScalar(0.95)

const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0)

type Paint = THREE.Node<'vec3'>

/**
 * The faint light that a box gives off, as if it fell on it from outside: it shows the box's own paint, so that the
 * lettering and the lever can be made out in the dark, and not just an outline.
 */
function glimmer(on: boolean, paint: Paint): Paint {
  // Metres from the lamp, over the front.
  const lamp = positionGeometry.xy.sub(vec3(LAMP.left, LAMP.up, 0).xy).length()
  if (on) return paint.mul(WARM).mul(lamp.mul(-3.2).exp()).mul(7) as Paint
  const breath = sin(time.mul((2 * Math.PI) / BREATH_S)).mul(0.4).add(0.6)
  // From above, as from the conduit, and dying away toward the foot; nothing on the conduit itself.
  const { y } = positionGeometry
  const fall = y.smoothstep(0.5, 1.8).mul(y.smoothstep(1.82, 2.1).oneMinus())
  return paint.mul(COLD).mul(fall).mul(breath).mul(1.7) as Paint
}

const boxShape = () =>
  keep(new THREE.BoxGeometry(BOX.wide, BOX.tall, BOX.deep).translate(0, BOX.middle, -(FACE + BOX.deep / 2)))

/** A plain box with a paler rim, for want of the kit's lid and lever. */
function plain(on: boolean): THREE.MeshStandardNodeMaterial {
  const color = on ? 0x6b7371 : 0x4e5655
  const material = new THREE.MeshStandardNodeMaterial({ color, roughness: 0.8 })
  const border = uv().sub(0.5).abs().mul(2)
  const rim = border.x.max(border.y).smoothstep(0.55, 1).mul(0.35).add(0.12)
  material.emissiveNode = glimmer(on, vec3(rim) as Paint)
  return keep(material)
}

const SHAPES = {
  box: boxShape(),
  lamp: keep(new THREE.BoxGeometry(LAMP.size, LAMP.size, 0.012).translate(LAMP.left, LAMP.up, -(FACE + LAMP.out))),
}
const LOOKS = { on: plain(true), off: plain(false), lamp: keep(new THREE.MeshBasicNodeMaterial({ color: LAMP_COLOR })) }

/** The kit's own material gives off no light; copies that do are made once and show the same pictures. */
const copies = new WeakMap<THREE.Material, [THREE.Material, THREE.Material]>()
function glimmering(material: THREE.Material): [THREE.Material, THREE.Material] {
  let made = copies.get(material)
  if (!made) {
    const { map, roughnessMap, metalnessMap, roughness, metalness } = material as THREE.MeshStandardMaterial
    const look = (on: boolean) => {
      const copy = new THREE.MeshStandardNodeMaterial({ map, roughnessMap, metalnessMap, roughness, metalness })
      if (map) copy.emissiveNode = glimmer(on, texture(map).rgb as Paint)
      return keep(copy)
    }
    copies.set(material, (made = [look(true), look(false)]))
  }
  return made
}

interface Boxes { on: THREE.InstancedMesh; off: THREE.InstancedMesh; lamps: THREE.InstancedMesh }

export class BreakerBoxes {
  readonly group = new THREE.Group()
  private readonly poses: { id: number; pose: PiecePose }[]
  private boxes: Boxes
  private thrown = 0

  constructor(map: MallMap) {
    this.group.name = 'breakers'
    const poses = planBreakers(map)
    this.poses = poses.flatMap((pose, id) => (pose ? [{ id, pose }] : []))
    if (this.poses.length < poses.length) {
      console.warn(`The map has ${poses.length - this.poses.length} breakers with no wall to hang on; they work but cannot be seen`)
    }
    this.boxes = {
      on: this.make('breaker on', SHAPES.box, LOOKS.on),
      off: this.make('breaker off', SHAPES.box, LOOKS.off),
      lamps: this.make('breaker lamps', SHAPES.lamp, LOOKS.lamp),
    }
    this.group.add(...Object.values(this.boxes))
    this.show(0)
  }

  /** The kit's boxes, all of them in view, to be made ready to draw before `adopt`. Null if it lacks one. */
  fromKit(lib: Pick<AssetLibrary, 'piece'>): Boxes | null {
    const [on, off] = BREAKERS.map((name) => lib.piece(name))
    if (!on || !off) return null
    return {
      on: this.make(on.name, on.geometry, glimmering(on.material)[0]),
      off: this.make(off.name, off.geometry, glimmering(off.material)[1]),
      lamps: this.make('breaker lamps', SHAPES.lamp, LOOKS.lamp),
    }
  }

  /** Puts what `fromKit` gave in the place of what is there. */
  adopt(boxes: Boxes): void {
    for (const old of Object.values(this.boxes) as THREE.InstancedMesh[]) {
      disposeTree(old)
      this.group.remove(old)
    }
    this.boxes = boxes
    this.group.add(...Object.values(boxes))
    this.show(this.thrown)
  }

  /**
   * `thrown` has a bit for every breaker that has been. What is not to be seen is shrunk to nothing but still drawn:
   * otherwise its shader would be built in the frame in which the first breaker is thrown.
   */
  show(thrown: number): void {
    this.thrown = thrown
    const m = new THREE.Matrix4()
    const isOn = ({ id }: { id: number }) => ((thrown >> id) & 1) === 1
    const { on, off, lamps } = this.boxes
    this.poses.forEach((at, i) => {
      placePiece(at.pose, m)
      for (const mesh of [on, lamps]) mesh.setMatrixAt(i, isOn(at) ? m : HIDDEN)
      off.setMatrixAt(i, isOn(at) ? HIDDEN : m)
    })
    for (const mesh of [on, off, lamps]) mesh.instanceMatrix.needsUpdate = true
  }

  private make(name: string, geometry: THREE.BufferGeometry, material: THREE.Material): THREE.InstancedMesh {
    const mesh = instancePiece({ name, geometry, material }, this.poses.map(({ pose }) => pose))
    if (material === LOOKS.lamp) mesh.castShadow = mesh.receiveShadow = false
    // Now, while all of them are where they belong.
    mesh.computeBoundingSphere()
    return mesh
  }
}
