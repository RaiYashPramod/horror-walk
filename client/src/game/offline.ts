// Single-player walk with no server: fixed 30 Hz simulation, interpolated rendering.
import { AudioScene } from '../audio/scene'
import { Sound } from '../audio/sound'
import { DesktopInput } from '../input/desktop'
import type { InputSource } from '../input/source'
import { TouchInput } from '../input/touch'
import { buildAssetDemo } from '../render/assetDemo'
import { loadAssets } from '../render/assets'
import { aimCamera, EYE_STAND, toScene } from '../render/coords'
import type { LightStage } from '../render/lightPlan'
import { threatProximity } from '../render/lights'
import { createRenderer } from '../render/renderer'
import { World } from '../render/world'
import type { MallMap } from '../sim/map'
import { moveStep } from '../sim/move'
import { nearest, openings } from '../sim/openings'
import { BTN_FLASH, type PlayerState, type Vec2 } from '../sim/types'
import { setEnterPrompt, setReadout } from '../ui/overlay'
import { PlayerHud } from './playerHud'

const HZ = 30
const MAX_STEPS = 5
const EYE_CROUCH = 1
const EYE_EASE_MS = 150
/** The offline walk has no round, so nothing is ever shut. */
const DOORS = { gate: true, exit: true }

export class FixedLoop {
  private readonly stepMs: number
  private last: number | null = null
  private backlog = 0

  constructor(private readonly step: () => void, hz: number) {
    this.stepMs = 1000 / hz
  }

  /** Runs the steps due by `nowMs`, at most 5; time beyond that is dropped. */
  advance(nowMs: number): number {
    this.backlog += this.last === null ? 0 : Math.max(nowMs - this.last, 0)
    this.last = nowMs
    // The slack absorbs floating-point error in sums of frame times.
    const due = Math.floor((this.backlog + 1e-6) / this.stepMs)
    const run = Math.min(due, MAX_STEPS)
    for (let i = 0; i < run; i++) this.step()
    this.backlog = Math.max(this.backlog - due * this.stepMs, 0)
    return run
  }

  /** 0..1: how far the present is from the previous sim state toward the current one. */
  alpha(): number {
    return Math.min(this.backlog / this.stepMs, 1)
  }
}

export function easeEye(eye: number, crouched: boolean, dtMs: number): number {
  const step = ((EYE_STAND - EYE_CROUCH) * dtMs) / EYE_EASE_MS
  return crouched ? Math.max(eye - step, EYE_CROUCH) : Math.min(eye + step, EYE_STAND)
}

/** The yaw, in protocol units, that looks from one sim position to another. */
export function yawToward(from: Vec2, to: Vec2): number {
  return Math.round((Math.atan2(to.x - from.x, to.z - from.z) / (2 * Math.PI)) * 65536) & 0xffff
}

/** Reads `?at=`; whatever in it is missing or not a number is left as it would be without. */
export function startingView(at: string | null, spawn: Vec2): { pos: Vec2; yaw: number | null; pitch: number } {
  const [x, z, yaw, pitch] = (at ?? '').split(',').map((part) => (part.trim() ? Number(part) : NaN))
  const units = (degrees: number | undefined) => (Number.isFinite(degrees) ? Math.round((degrees! * 65536) / 360) : null)
  const placed = Number.isFinite(x) && Number.isFinite(z)
  return {
    pos: placed ? { x: x!, z: z! } : spawn,
    yaw: placed ? units(yaw) : null,
    pitch: placed ? (units(pitch) ?? 0) : 0,
  }
}

interface Pose {
  pos: Vec2
  /** Camera height while free-flying; unused on foot. */
  height: number
}

/** Moves a free-flying camera by up to `d` metres along each axis. Pure: returns a new pose. */
export function flyStep(
  pose: Pose,
  move: { mx: number; mz: number; yaw: number },
  keys: { up: boolean; down: boolean },
  d: number,
): Pose {
  const a = (move.yaw * 2 * Math.PI) / 65536
  const mx = (move.mx / 127) * d
  const mz = (move.mz / 127) * d
  return {
    pos: {
      x: pose.pos.x + mx * Math.cos(a) + mz * Math.sin(a),
      z: pose.pos.z + mz * Math.cos(a) - mx * Math.sin(a),
    },
    height: pose.height + (Number(keys.up) - Number(keys.down)) * d,
  }
}

const FLY_SPEED = 8
const FLY_FAST = 3
const FLY_START_HEIGHT = 35
/** Picks which tubes work; with a server, it sends the seed. */
const SEED = 312
const READOUT_MS = 500
/** There is no round to end, so the clock on the HUD is only for looking at. */
const CLOCK_S = 480

export async function startOffline(opts: {
  map: MallMap
  canvas: HTMLCanvasElement
  /** Called once the renderer is up, so that nobody can enter a maze that is still loading. */
  createInput: () => InputSource
}): Promise<{ dispose(): void }> {
  const { map, canvas } = opts
  const spawn = map.spawns[0]
  if (!spawn) throw new Error('the map has no player spawn')
  const query = new URLSearchParams(location.search)
  // For debugging, besides `?tier=`, `?webgl=1` (renderer.ts), `?noassets=1` (assets.ts) and `?breakfx=` (post.ts):
  // `?at=x,z,yaw,pitch`: starts there, in metres and degrees, to look at the same view again after a change.
  // Yaw 0 looks down the rows of the map and 90 along its columns; pitch is positive upward.
  // `?torch=1`: the torch is always lit.
  // `?assetdemo=1`: a few pieces of the kit in front of the spawn.
  // `?maze=9`, 11 or 13: which of the sample mazes (main.ts).
  // `?thrown=5`: which breakers have been thrown, a bit for each; the B key throws the next one.
  // `?shut=1`: the doors look shut and the exit has no power, though one can still walk through.
  // `?fly=1`: no collision, no ceiling, for looking over the layout.
  const fly = query.get('fly') === '1'

  const view = await createRenderer(canvas)
  // Not waited for: the walk starts without the art.
  const assets = loadAssets(location.search)
  let disposed = false
  // Seen from above, only boxes look like a maze: the modelled walls have no tops.
  const world = new World(view, fly ? null : assets)
  world.install(map, SEED)
  const shut = query.get('shut') === '1'
  world.setDoors(shut ? 0 : 1, shut ? 0 : 1)
  let thrown = Number(query.get('thrown')) & ((1 << map.breakers.length) - 1)
  world.setBreakers(thrown)
  if (query.get('assetdemo') === '1') {
    void assets?.then((lib) => {
      if (disposed) return
      view.scene.add(buildAssetDemo(lib, spawn))
      view.lights.rebakeStatic()
    })
  }

  const input = opts.createInput()
  const hud = new PlayerHud(input)
  hud.view.doors = DOORS
  hud.newMaze(map)
  const prompt = () => setEnterPrompt(!input.active && !hud.pause.isOpen, input.enterPrompt)
  prompt()
  input.onActiveChange(prompt)
  const toggled = hud.pause.onToggle
  hud.pause.onToggle = (open) => {
    toggled(open)
    prompt()
  }
  hud.pause.onLeave = () => location.reload()
  const phone = input instanceof TouchInput
  const sound = new Sound({ panning: phone || view.tier === 'low' ? 'equalpower' : 'HRTF', small: phone })
  sound.startWith(input, canvas)
  const heard = new AudioScene()
  /** Only a keyboard has keys to hold; fly mode uses a few beyond what `Input` carries. */
  const held = (code: string) => input instanceof DesktopInput && input.held(code)

  const gate = nearest(openings(map, 'G'), spawn)
  if (gate) input.face(yawToward(spawn, gate.centre))

  const torch = query.get('torch') === '1'
  const start = startingView(query.get('at'), spawn)
  if (start.yaw !== null) input.face(start.yaw, start.pitch)

  let player: PlayerState = {
    pos: start.pos, yaw: 0, pitch: 0, stamina: 1, winded: false, crouched: false, sprinting: false, flashlight: false,
  }
  let pose: Pose = { pos: player.pos, height: FLY_START_HEIGHT }
  if (fly) {
    pose = { pos: { x: (map.w * map.cell) / 2, z: (map.h * map.cell) / 2 }, height: FLY_START_HEIGHT }
    input.face(0, -16384)
    view.scene.traverse((o) => o.name === 'ceiling' && (o.visible = false))
    view.ambient.intensity = 60
    view.scene.fog = null
  }
  let prev = pose
  let seq = 0

  // Debug keys, which work with or without the pointer lock: T/Y put a threat here or remove it,
  // 1/2/3 choose the light stage, B throws a breaker, backtick shows the readout.
  let threat: Vec2 | null = null
  /** The threat as the ear gets it: awake, and standing still. */
  const lurking = { x: 0, z: 0, state: 1, feeding: false }
  let lightStage: LightStage = 0
  let readout = false
  const failTo = (stage: LightStage) => {
    if (stage > lightStage) sound.oneShot('lightsFail')
    lightStage = stage
  }
  const debug = new AbortController()
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.code === 'KeyT') threat = pose.pos
      else if (e.code === 'KeyY') threat = null
      else if (e.code === 'Digit1') failTo(0)
      else if (e.code === 'Digit2') failTo(1)
      else if (e.code === 'Digit3') failTo(2)
      else if (e.code === 'KeyB') world.setBreakers((thrown |= (thrown + 1) & ((1 << map.breakers.length) - 1)))
      else if (e.code === 'Backquote' && !e.repeat) {
        readout = !readout
        setReadout(readout ? '…' : null)
      }
    },
    { signal: debug.signal },
  )

  const loop = new FixedLoop(() => {
    const inp = input.sample(++seq)
    if (torch) inp.buttons |= BTN_FLASH
    prev = pose
    player = fly ? { ...player, flashlight: (inp.buttons & BTN_FLASH) !== 0 } : moveStep(player, inp, map, DOORS)
    if (fly) {
      const fast = held('ShiftLeft') || held('ShiftRight') ? FLY_FAST : 1
      pose = flyStep(pose, inp, { up: held('KeyE'), down: held('KeyQ') }, (FLY_SPEED * fast) / HZ)
    } else {
      pose = { pos: player.pos, height: pose.height }
    }
  }, HZ)

  // `?scene=catch`, development only: K plays the scene in which it catches you; `catchDemo.ts` has the rest.
  let demo: import('./catchDemo').CatchDemo | null = null
  if (import.meta.env.DEV && query.get('scene') === 'catch') {
    const { CatchDemo } = await import('./catchDemo')
    demo = new CatchDemo(view, world, map, assets, sound.oneShot, query)
  }

  let eye = EYE_STAND
  let lastMs: number | null = null
  const at: Vec2 = { x: 0, z: 0 }
  let startedAt: number | null = null
  let frames = 0
  let countedFrom = 0
  view.start((now) => {
    loop.advance(now)
    const dt = lastMs === null ? 0 : Math.max(now - lastMs, 0)
    lastMs = now
    eye = easeEye(eye, player.crouched, dt)
    const k = loop.alpha()
    at.x = prev.pos.x + (pose.pos.x - prev.pos.x) * k
    at.z = prev.pos.z + (pose.pos.z - prev.pos.z) * k
    toScene(at, fly ? prev.height + (pose.height - prev.height) * k : eye, view.camera.position)
    // Look comes straight from the mouse or finger, not from the last sim step.
    const look = input.sample(seq)
    aimCamera(view.camera, look.yaw, look.pitch)

    view.lights.update(now, at, threat, lightStage)
    const staged = demo?.frame(now) ?? false
    if (!staged) view.lights.aimFlashlight(view.camera, player.flashlight, dt)
    view.fog.update(now, at)
    view.post.setThreat(threatProximity(at, threat))
    // A frame after a pause would otherwise look like a leap.
    const heardMs = Math.min(dt, 100)
    heard.setMe(at, fly ? null : player, heardMs)
    heard.setEntity(threat && Object.assign(lurking, threat), at, heardMs)
    sound.frame(heardMs, at, (look.yaw * 2 * Math.PI) / 65536, heard.setPlace(lightStage))

    if (!fly) {
      const { view: shows } = hud
      shows.now = now
      startedAt ??= now
      // Away for the scene, as in the real game.
      shows.timeLeftS = staged ? null : Math.max(CLOCK_S - Math.floor((now - startedAt) / 1000), 0)
      shows.stamina = staged ? null : player.stamina
      shows.winded = player.winded
      shows.sprinting = player.sprinting
      shows.me.pos = at
      shows.me.yaw = (look.yaw * 2 * Math.PI) / 65536
      hud.update(!staged)
    }

    frames++
    if (now - countedFrom >= READOUT_MS) {
      const fps = Math.round((frames * 1000) / (now - countedFrom))
      if (readout) setReadout(`${view.tier} · ${view.backend} · ${fps} fps · light stage ${lightStage}`)
      frames = 0
      countedFrom = now
    }
  }, () => {
    sound.stop()
    input.dispose()
  })

  return {
    dispose() {
      disposed = true
      demo?.dispose()
      world.dispose()
      debug.abort()
      sound.dispose()
      input.dispose()
      hud.dispose()
      setEnterPrompt(false)
      setReadout(null)
      view.dispose()
      void assets?.then((lib) => lib.dispose())
    },
  }
}
