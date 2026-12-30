// Air you can see: ray-marched haze on high and mid, drifting cards on low, and dark distance on every tier.
import {
  float, interleavedGradientNoise, positionView, positionWorld, screenCoordinate, smoothstep, texture, texture3D,
  uniform, uv, vec3,
} from 'three/tsl'
import { softParticles } from 'three/addons/tsl/utils/SoftParticles.js'
import * as THREE from 'three/webgpu'
import type { Vec2 } from '../sim/types'
import { toScene } from './coords'
import type { TierSettings } from './tiers'

/** Lights on this layer shine through the haze. The haze itself is on this layer only. */
export const FOG_LAYER = 1

export interface Fog {
  /** `eye` is the camera's sim position; the fog volume travels with it. */
  update(timeMs: number, eye: Vec2): void
  /** The haze material on ray-marched tiers. Post needs it, to stop its rays at the scene's depth. */
  readonly volume?: THREE.VolumeNodeMaterial
  /** Frees the fog's textures. Its mesh is freed with the scene. */
  dispose(): void
}

const DISTANCE_COLOR = 0x020607
/** Exponential-squared: 2 % of a surface's light is left at 28 m on low, 6 % before the haze on the others. */
const DISTANCE_DENSITY = { cards: 0.07, volumetric: 0.06 }

export function createFog(scene: THREE.Scene, tier: TierSettings, webgpu: boolean): Fog {
  const cards = tier.fog === 'cards'
  scene.fog = new THREE.FogExp2(DISTANCE_COLOR, cards ? DISTANCE_DENSITY.cards : DISTANCE_DENSITY.volumetric)
  return cards ? fogCards(scene) : fogVolume(scene, tier, webgpu)
}

/** Repeating 3D value noise, two octaves, 0..1. */
function tilingNoise(size = 32): THREE.Data3DTexture {
  const octave = (cells: number) => {
    const lattice = Float32Array.from({ length: cells ** 3 }, (_, i) => {
      const s = Math.sin((i + 1) * 12.9898 + cells) * 43758.5453
      return s - Math.floor(s)
    })
    const at = (x: number, y: number, z: number) =>
      lattice[(x % cells) + (y % cells) * cells + (z % cells) * cells * cells]!
    const mix = THREE.MathUtils.lerp
    const ease = (t: number) => t * t * (3 - 2 * t)
    return (x: number, y: number, z: number) => {
      const [u, v, w] = [(x / size) * cells, (y / size) * cells, (z / size) * cells]
      const [i, j, k] = [Math.floor(u), Math.floor(v), Math.floor(w)]
      const [a, b, c] = [ease(u - i), ease(v - j), ease(w - k)]
      const row = (dj: number, dk: number) => mix(at(i, j + dj, k + dk), at(i + 1, j + dj, k + dk), a)
      return mix(mix(row(0, 0), row(1, 0), b), mix(row(0, 1), row(1, 1), b), c)
    }
  }
  const coarse = octave(4)
  const fine = octave(8)
  const data = new Uint8Array(size ** 3)
  let n = 0
  for (let z = 0; z < size; z++) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) data[n++] = 255 * (0.65 * coarse(x, y, z) + 0.35 * fine(x, y, z))
    }
  }
  const noise = new THREE.Data3DTexture(data, size, size, size)
  noise.format = THREE.RedFormat
  noise.minFilter = noise.magFilter = THREE.LinearFilter
  noise.wrapS = noise.wrapT = noise.wrapR = THREE.RepeatWrapping
  noise.unpackAlignment = 1
  noise.needsUpdate = true
  return noise
}

/** The haze reaches this far around the camera; past it the distance fog has taken over anyway. */
const VOLUME_RADIUS = 18
/** Taller than the ceiling, where the rays stop. */
const VOLUME_HEIGHT = 6

/**
 * One box that travels with the camera rather than one filling the mall: three.js spreads the steps over the box's
 * diagonal, and over a whole maze 24 steps would be metres apart.
 */
function fogVolume(scene: THREE.Scene, tier: TierSettings, webgpu: boolean): Fog {
  const noise = tilingNoise()
  const drift = uniform(new THREE.Vector3())
  const eyeAt = uniform(new THREE.Vector3())
  const jitter = uniform(0)

  const material = new THREE.VolumeNodeMaterial()
  // On WebGPU `steps` spans the diagonal, twice what a ray from the centre travels. On WebGL every ray takes them all.
  material.steps = webgpu ? tier.fogSteps * 2 : tier.fogSteps
  material.fog = false
  material.offsetNode = interleavedGradientNoise(screenCoordinate.xy.add(jitter))
  // Hazes glow toward a light and stay thin around the viewer's own torch.
  material.scatteringAnisotropyNode = float(0.35)
  material.scatteringNode = ({ positionRay }) => {
    const large = texture3D(noise, positionRay.mul(0.09).add(drift), 0).r
    const small = texture3D(noise, positionRay.mul(0.27).sub(drift.mul(1.7)), 0).r
    const wisps = smoothstep(0.3, 0.75, large.mul(0.62).add(small.mul(0.38)))
    const ground = smoothstep(0, 1.2, positionRay.y).oneMinus()
    const edge = smoothstep(VOLUME_RADIUS * 0.7, VOLUME_RADIUS, positionRay.xz.sub(eyeAt.xz).length()).oneMinus()
    // Percent of light lost per metre.
    return wisps.mul(3.5).add(1).add(ground.mul(wisps.mul(16).add(3))).mul(edge)
  }

  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material)
  box.name = 'fog volume'
  box.layers.set(FOG_LAYER)
  box.frustumCulled = false
  box.receiveShadow = tier.shadows !== 'none'
  box.scale.set(VOLUME_RADIUS * 2, VOLUME_HEIGHT, VOLUME_RADIUS * 2)
  scene.add(box)

  let frame = 0
  return {
    volume: material,
    dispose: () => noise.dispose(),
    update(timeMs, eye) {
      toScene(eye, 0, eyeAt.value)
      box.position.copy(eyeAt.value).setY(VOLUME_HEIGHT / 2)
      const s = timeMs / 1000
      drift.value.set(s * 0.012, s * 0.004, s * 0.008)
      // A new dither pattern each frame, which the eye averages out.
      frame = (frame + 1) % 64
      jitter.value = frame * 5.588238
    },
  }
}

const CARD_COUNT = 26
/** Cards repeat over a square this wide, centred on the camera. */
const CARD_TILE = 24

/** A soft, ragged blob: opacity only. */
function puffTexture(): THREE.DataTexture {
  const size = 64
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [u, v] = [(x + 0.5) / size - 0.5, (y + 0.5) / size - 0.5]
      const ragged = 0.42 + 0.05 * Math.sin(u * 17 + v * 9) + 0.04 * Math.sin(v * 23 - u * 11)
      const a = Math.max(1 - Math.hypot(u, v) / ragged, 0)
      data.set([255, 255, 255, 255 * a * a * (3 - 2 * a)], (y * size + x) * 4)
    }
  }
  const map = new THREE.DataTexture(data, size, size)
  map.minFilter = map.magFilter = THREE.LinearFilter
  map.needsUpdate = true
  return map
}

/** Knee-high cards that turn to face the camera. They are lit, so they only show where light falls. */
function fogCards(scene: THREE.Scene): Fog {
  const material = new THREE.MeshLambertNodeMaterial({ color: 0x9db4b2, transparent: true, depthWrite: false })
  const away = positionView.length()
  // Gone before they reach the camera, and before they wrap to the other side of the tile.
  const range = smoothstep(0.8, 3, away).mul(smoothstep(CARD_TILE * 0.33, CARD_TILE * 0.48, away).oneMinus())
  const low = smoothstep(0.2, 1.7, positionWorld.y).oneMinus()
  const puffs = puffTexture()
  const puff = texture(puffs, uv()).a
  material.opacityNode = softParticles({ opacity: puff.mul(range).mul(low).mul(0.3), distance: 0.7, contrast: 1.5 })
  // Fog scatters whichever way it is lit from; a card's own flat normal would go black under a ceiling tube.
  material.normalNode = vec3(0, 0.5, 0.86)

  const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), material, CARD_COUNT)
  mesh.name = 'fog cards'
  mesh.frustumCulled = false
  scene.add(mesh)

  const golden = 0.618034
  const homes = Array.from({ length: CARD_COUNT }, (_, i) => ({
    x: CARD_TILE * ((i * golden) % 1),
    z: CARD_TILE * ((i + 0.5) / CARD_COUNT),
    width: 5 + 3 * ((i * 0.37) % 1),
    height: 1.7 + 0.8 * ((i * 0.71) % 1),
    speed: 0.06 + 0.1 * ((i * 0.53) % 1),
  }))
  const wrap = (v: number) => (((v % CARD_TILE) + CARD_TILE) % CARD_TILE) - CARD_TILE / 2
  const at: Vec2 = { x: 0, z: 0 }
  const position = new THREE.Vector3()
  const eyeAt = new THREE.Vector3()
  const matrix = new THREE.Matrix4()
  const turn = new THREE.Quaternion()
  const scale = new THREE.Vector3()
  const up = new THREE.Vector3(0, 1, 0)
  return {
    update(timeMs, eye) {
      toScene(eye, 0, eyeAt)
      for (let i = 0; i < homes.length; i++) {
        const home = homes[i]!
        at.x = eye.x + wrap(home.x + (timeMs / 1000) * home.speed - eye.x)
        at.z = eye.z + wrap(home.z - eye.z)
        toScene(at, home.height * 0.35, position)
        turn.setFromAxisAngle(up, Math.atan2(eyeAt.x - position.x, eyeAt.z - position.z))
        mesh.setMatrixAt(i, matrix.compose(position, turn, scale.set(home.width, home.height, 1)))
      }
      mesh.instanceMatrix.needsUpdate = true
    },
    dispose: () => puffs.dispose(),
  }
}
