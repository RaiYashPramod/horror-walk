// Development only: the catch scene without a server. `?offline=1&scene=catch`, then K, or `__catch` in the console.
//   __catch.play({ stall?, slow? })   from the start; `stall` ms are lost at once, `slow` ms in every frame
//   __catch.freeze(ms)                holds the scene at that moment; null lets go
//   ?ghost=dx,dz                      where it stands, from the player, in simulation metres
import { Vector3 } from 'three/webgpu'
import type { OneShot } from '../audio/engine'
import type { AssetLibrary } from '../render/assets'
import { EntityFigure } from '../render/entityFigure'
import type { MallRenderer } from '../render/renderer'
import { modelOf } from '../render/rig'
import { TIERS } from '../render/tiers'
import type { World } from '../render/world'
import type { MallMap } from '../sim/map'
import { RADIUS } from '../sim/types'
import { CatchScene } from './catchDriver'

/** The offline walk has no round, so nothing is ever shut. */
const OPEN = { gate: true, exit: true }

function lose(ms: number): void {
  const until = performance.now() + ms
  while (performance.now() < until);
}

export class CatchDemo {
  private readonly entity: EntityFigure
  private readonly scene: CatchScene
  private readonly black = document.body.appendChild(document.createElement('div'))
  private readonly abort = new AbortController()
  private readonly ghost: number[]
  private frozen: number | null = null
  private began = 0
  private slow = 0
  private wanted: { stall: number } | null = null
  private wasPlaying = false
  /** Frames for which all of it is drawn once, as the real game does behind its black screen. */
  private warming = 0
  /** Of the frames of the last scene: when each was, and how often it ended. */
  readonly log = { frames: [] as number[], after: 0 }

  constructor(private readonly view: MallRenderer, world: Pick<World, 'showCover'>, map: MallMap, assets: Promise<AssetLibrary> | null, play: (s: OneShot) => void, query: URLSearchParams) {
    this.ghost = (query.get('ghost') ?? '1,0').split(',').map(Number)
    this.entity = new EntityFigure(TIERS[view.tier])
    view.scene.add(this.entity.group)
    void assets?.then((lib) => {
      const model = modelOf(lib, 'entity')
      if (model) this.entity.wear(model)
      this.warming = 3
    })
    this.black.style.cssText = 'position:fixed;inset:0;background:#000;opacity:0;pointer-events:none;z-index:8'
    this.scene = new CatchScene({
      scene: view.scene, camera: view.camera, entity: this.entity, lights: view.lights, post: view.post, play,
      setBlack: (level) => (this.black.style.opacity = String(level)),
      showCover: (shown) => world.showCover(shown),
      blocked: (at) => map.circleBlocked({ x: at.x, z: -at.z }, RADIUS, OPEN),
      // The scene makes up for time lost in its first two frames, so a jump has to wait until they are over.
      clock: () => (this.frozen === null ? performance.now() : this.began + (this.log.frames.length < 2 ? 0 : this.frozen)),
    })
    const { signal } = this.abort
    window.addEventListener('keydown', (e) => e.code === 'KeyK' && !e.repeat && this.play(), { signal })
    Object.assign(window, { __catch: this })
  }

  play({ stall = 0, slow = 0 } = {}): void {
    this.slow = slow
    this.frozen = null
    this.wanted = { stall }
  }

  freeze(ms: number | null): void {
    this.frozen = ms
    if (ms !== null && !this.scene.active) this.wanted = { stall: 0 }
  }

  frame(now: number): boolean {
    const { camera } = this.view
    if (this.warming > 0) {
      const { x, z } = camera.position
      this.scene.rehearse(new Vector3(x + 2, 0, z))
      this.entity.update({ state: 0, floor: 0, x: x + 2, z: -z, yaw: 0, feeding: false }, null, now, 300)
      if (--this.warming === 0) {
        this.entity.vanish()
        this.scene.rehearsed()
      }
      return false
    }
    if (this.wanted) {
      const { position: eye } = camera
      this.began = performance.now()
      this.log.frames = []
      this.log.after = 0
      const at = new Vector3(eye.x + this.ghost[0]!, 0, eye.z - this.ghost[1]!)
      const held = this.frozen
      this.frozen = held === null ? null : 0
      this.scene.start({ eye: eye.clone(), yaw: 0, ghost: at }, () => this.log.after++)
      this.frozen = held
      const { stall } = this.wanted
      this.wanted = null
      if (this.scene.active) lose(stall)
    }
    if (this.slow && this.scene.active) lose(this.slow)
    const playing = this.scene.frame()
    if (playing) this.log.frames.push(Math.round(performance.now() - this.began))
    if (!playing) this.entity.update(null, null, now, 0)
    else this.entity.sizeEyes(camera.position, this.view.focalPx)
    if (playing !== this.wasPlaying) this.view.post.setThreat(playing ? 1 : 0)
    this.wasPlaying = playing
    return playing
  }

  dispose(): void {
    this.abort.abort()
    this.scene.dispose()
    this.entity.dispose()
    this.black.remove()
  }
}
