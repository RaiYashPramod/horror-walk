// Every light in the maze: failing ceiling tubes, the exit sign and the player's torch.
import * as THREE from 'three/webgpu'
import { settings } from '../game/settings'
import type { MallMap, Room } from '../sim/map'
import { FACINGS, openings } from '../sim/openings'
import type { Vec2 } from '../sim/types'
import { toScene } from './coords'
import { keep } from './dispose'
import { FOG_LAYER } from './fog'
import { CalmLamps, CALM_MS, calmLevel, falter, type Fixture, flicker, IGNITE_SLOTS, ignite, isLit, type LightStage, planLights, slotAt } from './lightPlan'
import { WALL_HEIGHT } from './mallMesh'
import type { TierSettings } from './tiers'

const TUBE_COLOR = 0xd6f2e6
const EXIT_COLOR = 0xc9b85c
const TORCH_COLOR = 0xfff1dc

/** Candela at full brightness. */
const TUBE_POWER = 60
const TORCH_POWER = 130
const EXIT_POWER = 11
/** On the floor it lights what is right before it. */
const LAID_POWER = 18
const LAID_ABOVE = 0.05
/**
 * Half the opening and the reach of somebody else's. Most tiers draw no shadows for it, so it has to end before the next
 * corridor: between two there are 2 m of wall, which from the middle of one is 3 m to the side.
 */
const LENT = { angle: THREE.MathUtils.degToRad(40), reach: 4 }
const TUBE_REACH = 13
/**
 * The player's own, seen from right beside it, gives its light from further up than it lies: from down there it would
 * burn out the tile next to it and only graze the others, and in a dark corridor there would be no floor to see.
 */
const SEEN_ABOVE = 0.8
/** Half its opening, in the hand and, for want of anything to throw its light back, wider on the floor. */
const TORCH_ANGLE = THREE.MathUtils.degToRad(19)
const LAID_ANGLE = THREE.MathUtils.degToRad(48)
/** How far above display white a working tube is, so that it blooms. */
const TUBE_GLOW = 7
/** A real light starts fading this many metres before another fixture takes over its slot. */
const HANDOVER_FADE = 3
/** How long the farthest tube takes to go dark for a torch on the floor. */
const CEDE_MS = 250
/** In place of a fixture's index: the light is that torch's. */
const TORCH = -2
/**
 * To someone in a room or at its door, its tubes count as this much nearer than they are. They are seen from all over the
 * room, while those of the corridors around, which may be nearer, are behind walls; and `low` has only three real
 * lights to give. This holds up to `near` metres from the room, and wears off by `far`.
 */
const ROOM_FIRST = { weight: 0.55, near: 2, far: 5 }
const THREAT_REACH = 25
/** The clock of `update` may be set back by less than this as it is synced, and then stands still instead. */
const SET_BACK_MS = 1000
/**
 * Half the opening angle of a tube's light, in degrees. Without shadows it shines through walls, so in a corridor it is
 * kept to that corridor; a room is wide enough for more.
 */
const CONE = { corridor: 44, room: 47 }
/** The exit sign that stands in for the modelled one: with power, and without. */
const SIGN_GLOW = { on: 2, off: 0.1 }

/**
 * Everything that moves or can be picked up. Only the camera and the torch's shadows see this layer, so that nobody's
 * silhouette is left behind in the shadows baked for the fixed lights.
 */
export const ACTOR_LAYER = 2
const UNUSED_LAYER = 31

const TORCH_LAG_MS = 60
/**
 * Low and to the right, so its beam crosses the view and its shadows are visible; and slightly behind the eye,
 * so the cone still covers what is ahead with your nose against a wall.
 */
const TORCH_OFFSET = new THREE.Vector3(0.16, -0.2, 0.25)

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1)

/** 1 at the threat, falling to 0 at 25 m; 0 without one. */
export function threatProximity(at: Vec2, threat: Vec2 | null): number {
  return threat ? clamp01(1 - Math.hypot(at.x - threat.x, at.z - threat.z) / THREAT_REACH) : 0
}

/** Torch lens pattern: a hot centre, a dimmer skirt and one faint ring. */
function torchCookie(): THREE.DataTexture {
  const size = 128
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2)
      const hot = Math.exp(-((r / 0.38) ** 2))
      const ring = 0.16 * Math.exp(-(((r - 0.74) / 0.06) ** 2))
      const v = 255 * clamp01(0.3 + 0.7 * hot + ring)
      data.set([v, v, v, 255], (y * size + x) * 4)
    }
  }
  const map = new THREE.DataTexture(data, size, size)
  map.minFilter = map.magFilter = THREE.LinearFilter
  map.needsUpdate = true
  return map
}

const EXIT_GLYPHS = [
  '###.#.#.###.###',
  '#...#.#..#...#.',
  '##...#...#...#.',
  '#...#.#..#...#.',
  '###.#.#.###..#.',
]

/** Green letters on a warm, tired panel. */
function exitSignTexture(): THREE.DataTexture {
  const [w, h, pad] = [EXIT_GLYPHS[0]!.length + 4, EXIT_GLYPHS.length + 2, 2]
  const data = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Texture rows run bottom to top.
      const on = EXIT_GLYPHS[h - 2 - y]?.[x - pad] === '#'
      data.set(on ? [70, 255, 130, 255] : [92, 56, 22, 255], (y * w + x) * 4)
    }
  }
  const map = new THREE.DataTexture(data, w, h)
  map.colorSpace = THREE.SRGBColorSpace
  map.magFilter = THREE.NearestFilter
  map.needsUpdate = true
  return map
}

// One of each for all mazes.
const HOUSING = keep(new THREE.BoxGeometry(1.3, 0.06, 0.22))
const HOUSING_PAINT = keep(new THREE.MeshStandardNodeMaterial({ color: 0x4a4e4e, roughness: 0.8 }))
const TUBE = keep(new THREE.BoxGeometry(1.2, 0.035, 0.05))
const TUBE_LIGHT = keep(new THREE.MeshBasicNodeMaterial())
const SIGN = keep(new THREE.PlaneGeometry(1.2, 0.44))
const SIGN_FACE = keep(new THREE.MeshBasicNodeMaterial({ map: exitSignTexture() }))

function castStaticShadows(light: THREE.SpotLight, mapSize: number): void {
  castShadows(light, mapSize, 0.4, 0.0001)
  // The mall does not move, so the map is only redrawn when the light does, or on `rebakeStatic`.
  light.shadow.autoUpdate = false
  light.shadow.needsUpdate = true
}

/**
 * Shadow depth is not linear: `bias` pushes a shadow back by bias × distance² / near metres. Keep that to a couple of
 * centimetres at 8 m, or light leaks in along the foot of walls.
 */
function castShadows(light: THREE.SpotLight, mapSize: number, near: number, bias: number): void {
  light.castShadow = true
  light.shadow.mapSize.set(mapSize, mapSize)
  light.shadow.camera.near = near
  light.shadow.bias = -bias
  light.shadow.normalBias = 0.03
  // Any layer besides 0 makes three.js keep this mask. Otherwise the fog pass would lend its own
  // layer to the shadow camera, which would then see no casters.
  light.shadow.camera.layers.enable(UNUSED_LAYER)
}

export class MallLights {
  readonly flashlight: THREE.SpotLight

  private map: MallMap | null = null
  private fixtures: readonly Fixture[] = []
  /** Which of them are lit, for the stage and breakers of `litFor`. */
  private lit: boolean[] = []
  private litFor = -1
  /** A bit for every breaker that has been thrown. */
  private powered = 0
  /** The slot in which each breaker's power came on; −Infinity until `update` has seen it. */
  private readonly poweredAt: number[] = []
  private tubes: THREE.InstancedMesh | null = null
  /** What hangs in the maze to be seen: housings, tubes and the exit sign. */
  private fittings: THREE.Group | null = null
  private readonly exitLight: THREE.PointLight
  private hasExit = false
  private readonly pool: THREE.SpotLight[]
  /** Fixture index held by each pooled light, `TORCH`, or −1. */
  private readonly held: number[]
  // Scratch for `update`, reused so that it allocates nothing.
  private distance = new Float32Array(0)
  private readonly nearest: number[] = []
  private readonly tint = new THREE.Color()
  private readonly spot = new THREE.Vector3()
  private readonly torchTurn = new THREE.Quaternion()
  private torchAimed = false
  private readonly lends: boolean
  /** 0..1: how much of their light all but the torch give. */
  private power = 1
  private exitLit = false
  /** Whether a torch on the floor wants one of the pool, and how far the farthest tube has given way: 0..1. */
  private wanted = false
  private ceded = 0
  private lastMs = 0
  private seed = 0
  /** The slot the tubes are in, and how near the threat was to each as it began. */
  private slot = -Infinity
  private near = new Float32Array(0)
  /** Null while the player has not asked for less. */
  private calm: CalmLamps | null = null
  /** Which tubes give light. A calm one still does for a while after it has failed. */
  private readonly shining: boolean[] = []
  /** Everything added by `addLight`. */
  private readonly all: (THREE.SpotLight | THREE.PointLight)[] = []

  /**
   * Dark until `setMap`. The lights stay the same ones from map to map, and only move: another set would have every
   * material's shader compiled anew.
   */
  constructor(private readonly scene: THREE.Scene, tier: TierSettings) {
    const fixtureShadows = tier.shadows === 'flashlight+fixtures'
    this.lends = tier.shadows !== 'none'
    this.pool = Array.from({ length: tier.maxActiveLights }, (_, i) => {
      const light = new THREE.SpotLight(TUBE_COLOR, 0, TUBE_REACH, THREE.MathUtils.degToRad(CONE.room), 0.55, 2)
      light.name = `tube ${i}`
      if (fixtureShadows) castStaticShadows(light, 1024)
      this.addLight(scene, light)
      return light
    })
    this.held = this.pool.map(() => -1)

    this.exitLight = new THREE.PointLight(EXIT_COLOR, 0, 11, 2)
    this.exitLight.name = 'exit light'
    this.addLight(scene, this.exitLight)

    this.flashlight = new THREE.SpotLight(TORCH_COLOR, 0, 22, TORCH_ANGLE, 0.65, 1.4)
    this.flashlight.name = 'flashlight'
    this.flashlight.map = torchCookie()
    if (tier.shadows !== 'none') {
      castShadows(this.flashlight, fixtureShadows ? 1024 : 512, 0.1, 0.00002)
      this.flashlight.shadow.camera.layers.enable(ACTOR_LAYER)
    }
    this.addLight(scene, this.flashlight)
  }

  /**
   * Hangs the fixtures of `map`, or none, in place of those of the last one. `seed` is as for `setSeed`. Returns the
   * old ones, out of the scene, for the caller to free. With `later` all is dark until `plan` is called: working out
   * which tubes are lit takes a good part of a frame.
   */
  setMap(map: MallMap | null, seed: number, later = false): THREE.Object3D | null {
    const old = this.fittings
    old?.removeFromParent()
    this.fittings = this.tubes = null
    this.hasExit = false
    this.map = map
    this.seed = seed
    this.fixtures = []
    this.lit.length = 0
    this.distance = new Float32Array(map?.lights.length ?? 0)
    this.near = new Float32Array(this.distance.length)
    this.slot = -Infinity
    this.calm = null
    this.nearest.length = 0
    this.held.fill(-1)
    this.wanted = false
    this.ceded = 0
    for (const light of this.pool) light.intensity = 0
    this.exitLit = false
    this.powerExit()
    this.litFor = -1
    this.powered = 0
    if (!map) return old
    this.fittings = new THREE.Group()
    this.fittings.name = 'fittings'
    if (map.lights.length) this.tubes = this.buildFixtures(this.fittings, map.lights)
    this.placeExitSign(this.fittings, map)
    this.scene.add(this.fittings)
    if (!later) this.plan()
    return old
  }

  /** Decides which tubes are lit, if that has not been done for this map and seed. */
  plan(): void {
    if (!this.map || this.fixtures.length) return
    this.fixtures = planLights(this.map, this.seed)
    this.litFor = -1
    this.slot = -Infinity
    this.calm = null
  }

  /** Chooses which tubes work and how they flicker. The server's seed gives every player the same ones. */
  setSeed(seed: number): void {
    if (seed === this.seed || !this.map) return
    this.seed = seed
    // Not before its time.
    if (!this.fixtures.length) return
    this.fixtures = []
    this.plan()
  }

  /** Lights the rooms of the breakers whose bits are set, for as long as they are. */
  setPowered(breakers: number): void {
    for (let id = 0; breakers >> id; id++) if ((breakers & ~this.powered) >> id & 1) this.poweredAt[id] = -Infinity
    this.powered = breakers
  }

  /** The sign over the exit is dead until the door has power. */
  setExitLit(on: boolean): void {
    this.exitLit = on && this.hasExit
    this.powerExit()
    SIGN_FACE.color.setScalar(on ? SIGN_GLOW.on : SIGN_GLOW.off)
  }

  /**
   * With `failing`, every tube that may go out stutters as if the threat were right under it. If the player has asked
   * for less, none ever stutters.
   */
  update(timeMs: number, camera: Vec2, threat: Vec2 | null, lightStage: LightStage, failing = false): void {
    const { tubes } = this
    if (!tubes) return
    const { lit, shining, near, seed } = this
    if (timeMs < this.lastMs && timeMs > this.lastMs - SET_BACK_MS) timeMs = this.lastMs
    const passed = Math.min(Math.max(timeMs - this.lastMs, 0), 100)
    this.lastMs = timeMs
    const litFor = this.powered * 4 + lightStage
    if (litFor !== this.litFor) {
      this.litFor = litFor
      this.fixtures.forEach((f, i) => (lit[i] = isLit(f, lightStage, this.powered)))
    }
    const slot = slotAt(timeMs)
    if (slot !== this.slot) {
      this.slot = slot
      for (let i = 0; i < this.fixtures.length; i++) {
        const f = this.fixtures[i]!
        near[i] = failing && !f.steady && !settings.reduceIntensity ? 1 : threatProximity(f.at, threat)
      }
    }
    if (!settings.reduceIntensity) this.calm = null
    else if (!this.calm && this.fixtures.length) this.calm = new CalmLamps(this.fixtures.length)
    const { calm } = this
    if (calm?.tick(passed)) {
      const spell = Math.floor(timeMs / CALM_MS)
      for (let i = 0; i < this.fixtures.length; i++) {
        calm.next(i, lit[i] ? calmLevel(i, spell, seed, near[i]!, this.fixtures[i]!.faulty) : 0)
      }
    }
    for (let i = 0; i < this.fixtures.length; i++) shining[i] = lit[i]! || (calm !== null && calm.at(i) > 0)
    this.findNearest(camera, shining)
    const step = passed / CEDE_MS
    this.ceded = clamp01(this.ceded + (this.wanted ? step : -step))
    const all = this.pool.length
    const active = Math.min(this.nearest.length, this.wanted && this.ceded === 1 ? all - 1 : all)
    const handover = this.handover()

    for (let s = 0; s < all; s++) {
      if (this.held[s] === TORCH && this.wanted) continue
      const slot = this.nearest.indexOf(this.held[s]!)
      if (slot < 0 || slot >= active) this.held[s] = -1
    }
    for (let n = 0; n < active; n++) {
      const fixture = this.nearest[n]!
      if (this.held.indexOf(fixture) < 0) this.moveLight(this.held.indexOf(-1), fixture)
    }

    for (let i = 0; i < this.fixtures.length; i++) {
      const f = this.fixtures[i]!
      let brightness = 0
      if (calm) brightness = calm.at(i)
      else if (lit[i]) {
        brightness = flicker(i, slot, seed, near[i]!)
        if (f.faulty) brightness *= falter(i, slot, seed)
        if (f.breaker >= 0) brightness *= ignite(i, this.sincePower(f.breaker), seed)
      }
      tubes.setColorAt(i, this.tint.set(TUBE_COLOR).multiplyScalar(this.power * brightness * TUBE_GLOW))
      const real = this.held.indexOf(i)
      if (real >= 0) {
        this.pool[real]!.intensity = this.power * TUBE_POWER * brightness * clamp01((handover - this.distance[i]!) / HANDOVER_FADE)
      }
    }
    tubes.instanceColor!.needsUpdate = true
    // Lights stay in the scene at zero intensity: adding or removing one would recompile every material.
    for (let s = 0; s < this.pool.length; s++) if (this.held[s]! < 0) this.pool[s]!.intensity = 0
  }

  /**
   * How far off a tube's light is out, so that none jumps when it goes to another tube. With `ceded` that comes in
   * from the first tube without a light to the last one with one.
   */
  private handover(): number {
    const { nearest, distance, pool } = this
    const last = nearest[pool.length - 1]
    if (last === undefined) return Infinity
    const next = nearest[pool.length]
    const out = next === undefined ? distance[last]! + HANDOVER_FADE : distance[next]!
    return out + (distance[last]! - out) * this.ceded
  }

  /**
   * Whether a torch lies on the floor for `lend` to light. For as long as one does, the farthest tube that has a real
   * light goes without. Not where nothing casts shadows: such a light would shine through the walls, and there are
   * few enough, so there the torch's glow has to do.
   */
  spare(wanted: boolean): void {
    this.wanted = wanted && this.lends
  }

  /**
   * Makes one of the tube lights, if any has no fixture just now, a torch lying at `at` in the scene. Call after
   * `update`. It stays the same one for as long as `spare` asks for it, so that its shadows are drawn only once.
   */
  lend(at: THREE.Vector3, yaw: number, level: number): boolean {
    const mine = this.held.indexOf(TORCH)
    const slot = !this.lends || mine >= 0 ? mine : this.held.indexOf(-1)
    if (slot < 0) return false
    this.held[slot] = TORCH
    // It took nobody's light: there is nothing to wait for.
    this.ceded = 1
    const light = this.pool[slot]!
    light.color.setHex(TORCH_COLOR)
    light.angle = LENT.angle
    light.distance = LENT.reach
    light.intensity = LAID_POWER * level
    if (light.castShadow && (light.position.x !== at.x || light.position.z !== at.z)) light.shadow.needsUpdate = true
    light.position.copy(at).y += LAID_ABOVE
    light.target.position.set(at.x + 1.6 * Math.sin(yaw), at.y - 0.03, at.z - 1.6 * Math.cos(yaw))
    return true
  }

  /** Turns down every light but the torch: 1 is as they are. The tubes follow with the next `update`. */
  setPower(power: number): void {
    this.power = power
    this.powerExit()
  }

  private powerExit(): void {
    this.exitLight.intensity = this.exitLit ? this.power * EXIT_POWER : 0
  }

  /** Lays the torch down at `at` in the scene, `lit` times as bright as one that others see lying there, shining the way of `yaw` and `pitch` (radians). At
   * `pitch` 0 that is along the floor. */
  layFlashlight(at: THREE.Vector3, yaw: number, lit: number, pitch = 0): void {
    const torch = this.flashlight
    torch.intensity = LAID_POWER * lit
    torch.angle = LAID_ANGLE
    torch.shadow.autoUpdate = true
    // Picked up again, it does not swing over from here.
    this.torchAimed = false
    torch.position.copy(at).y += SEEN_ABOVE
    const flat = 1.6 * Math.cos(pitch)
    torch.target.position.set(at.x + flat * Math.sin(yaw), at.y - 0.03 + 1.6 * Math.sin(pitch), at.z - flat * Math.cos(yaw))
  }

  /** Holds the torch at the camera, turning a little after it. */
  aimFlashlight(camera: THREE.Camera, on: boolean, dtMs: number): void {
    const torch = this.flashlight
    torch.intensity = on ? TORCH_POWER : 0
    torch.angle = TORCH_ANGLE
    torch.shadow.autoUpdate = on
    if (this.torchAimed) this.torchTurn.slerp(camera.quaternion, 1 - Math.exp(-dtMs / TORCH_LAG_MS))
    else this.torchTurn.copy(camera.quaternion)
    this.torchAimed = true
    torch.position.copy(TORCH_OFFSET).applyQuaternion(camera.quaternion).add(camera.position)
    // Converges on the crosshair 9 m out.
    torch.target.position.set(0, 0, -9).applyQuaternion(this.torchTurn).add(camera.position)
  }

  /** Redraws the shadow maps that are normally left alone. Call when solid things are added to or change in the scene. */
  rebakeStatic(): void {
    for (const light of this.all) if (light.castShadow && !light.shadow.autoUpdate) light.shadow.needsUpdate = true
  }

  /** In slots. */
  private sincePower(breaker: number): number {
    if (this.poweredAt[breaker] === -Infinity) this.poweredAt[breaker] = this.slot
    const age = this.slot - this.poweredAt[breaker]!
    // The clock may be set back when it is synced; what has caught stays lit.
    return age < 0 ? IGNITE_SLOTS : age
  }

  /** Fills `distance` for working fixtures and `nearest` with the closest ones, one more than the pool holds. */
  private findNearest(camera: Vec2, lit: boolean[]): void {
    const { nearest, distance } = this
    const keep = this.pool.length + 1
    nearest.length = 0
    for (let i = 0; i < this.fixtures.length; i++) {
      if (!lit[i]) continue
      const { at, room } = this.fixtures[i]!
      distance[i] = Math.hypot(at.x - camera.x, at.z - camera.z) * (room ? this.roomWeight(room, camera) : 1)
      let n = Math.min(nearest.length, keep)
      while (n > 0 && distance[nearest[n - 1]!]! > distance[i]!) {
        if (n < keep) nearest[n] = nearest[n - 1]!
        n--
      }
      if (n < keep) nearest[n] = i
    }
  }

  private roomWeight(room: Room, camera: Vec2): number {
    const { cell } = this.map!
    const dx = Math.max(room.c * cell - camera.x, camera.x - (room.c + room.w) * cell, 0)
    const dz = Math.max(room.r * cell - camera.z, camera.z - (room.r + room.h) * cell, 0)
    const { weight, near, far } = ROOM_FIRST
    return weight + (1 - weight) * clamp01((Math.hypot(dx, dz) - near) / (far - near))
  }

  private moveLight(slot: number, fixture: number): void {
    const light = this.pool[slot]!
    this.held[slot] = fixture
    light.color.setHex(TUBE_COLOR)
    const { at, room } = this.fixtures[fixture]!
    toScene(at, WALL_HEIGHT - 0.12, this.spot)
    light.angle = THREE.MathUtils.degToRad(room ? CONE.room : CONE.corridor)
    light.distance = TUBE_REACH
    light.position.copy(this.spot)
    light.target.position.copy(this.spot).setY(0)
    if (light.castShadow) light.shadow.needsUpdate = true
  }

  private addLight(scene: THREE.Scene, light: THREE.SpotLight | THREE.PointLight): void {
    light.layers.enable(FOG_LAYER)
    this.all.push(light)
    scene.add(light)
    if (light instanceof THREE.SpotLight) scene.add(light.target)
  }

  /** A grey housing per fixture with a bare tube under it. Returns the tubes. */
  private buildFixtures(into: THREE.Group, places: readonly Vec2[]): THREE.InstancedMesh {
    const n = places.length
    const housings = new THREE.InstancedMesh(HOUSING, HOUSING_PAINT, n)
    housings.name = 'light housings'
    housings.receiveShadow = true
    const tubes = new THREE.InstancedMesh(TUBE, TUBE_LIGHT, n)
    tubes.name = 'light tubes'
    const m = new THREE.Matrix4()
    places.forEach((at, i) => {
      housings.setMatrixAt(i, m.makeTranslation(toScene(at, WALL_HEIGHT - 0.03)))
      tubes.setMatrixAt(i, m.makeTranslation(toScene(at, WALL_HEIGHT - 0.08)))
      tubes.setColorAt(i, this.tint.setScalar(0))
    })
    tubes.instanceColor?.setUsage(THREE.DynamicDrawUsage)
    into.add(housings, tubes)
    return tubes
  }

  /** In front of the door, facing whoever comes to it, and dark. */
  private placeExitSign(into: THREE.Group, map: MallMap): void {
    const exit = openings(map, 'E')[0]
    if (!exit) return
    const [dx, dz] = FACINGS[exit.facing]!
    const before = (d: number) => ({ x: exit.centre.x + dx * (map.cell / 2 + d), z: exit.centre.z + dz * (map.cell / 2 + d) })
    this.hasExit = true
    this.setExitLit(false)
    const sign = new THREE.Mesh(SIGN, SIGN_FACE)
    sign.name = 'exit sign'
    toScene(before(0.03), 2.7, sign.position)
    // Planes face scene +z, which is sim yaw π.
    sign.rotation.y = Math.PI - (exit.facing * Math.PI) / 2
    into.add(sign)
    toScene(before(0.95), 2.75, this.exitLight.position)
  }
}
