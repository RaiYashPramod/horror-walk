import * as THREE from 'three/webgpu'
import { settings as player } from '../game/settings'
import { showError, showReload } from '../ui/overlay'
import { disposeTree } from './dispose'
import { createFog, type Fog } from './fog'
import { ACTOR_LAYER, MallLights } from './lights'
import { createPost, type Post } from './post'
import { detectTier, TIERS, type Tier } from './tiers'

export interface MallRenderer {
  readonly scene: THREE.Scene
  readonly camera: THREE.PerspectiveCamera
  /** The faint skylight that keeps silhouettes off pure black. */
  readonly ambient: THREE.HemisphereLight
  readonly lights: MallLights
  readonly fog: Fog
  readonly post: Post
  readonly tier: Tier
  readonly backend: 'WebGPU' | 'WebGL2'
  /** Device pixels that something a metre across covers at a distance of a metre. */
  readonly focalPx: number
  /**
   * Call once the lights and figures are in the scene; the map may come later. Tries out the optional effects, then calls `frame` and draws, once per
   * display frame. `frame` is also called once right away, to set up the view the effects are tried on. `onEnd` is
   * called if the picture breaks for good, once a panel says so.
   */
  start(frame: (nowMs: number) => void, onEnd?: () => void): void
  /** Draws nothing more. */
  stop(): void
  dispose(): void
}

function isMobile(): boolean {
  // iPadOS claims to be a Mac, but no Mac has a touch screen.
  return /Android|iPhone|iPad|Mobi/i.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
}

/** Everything between a complete scene and the first frame the player sees; `loop` then starts drawing. */
export async function warmUp(
  view: { post: Pick<Post, 'prepare'>; lights: Pick<MallLights, 'rebakeStatic'> },
  frame: (nowMs: number) => void,
  loop: () => void,
): Promise<void> {
  frame(performance.now())
  await view.post.prepare()
  // Whatever the trial frames baked, the first real frame bakes afresh.
  view.lights.rebakeStatic()
  loop()
}

export interface DrawLoop {
  /** Calls `draw` once per display frame, until something ends the loop. */
  run(draw: (nowMs: number) => void): void
  stop(): void
}

/**
 * Ends for good, and says why once, when `draw` throws, which it would do again on every frame, or when the GPU is
 * lost. three.js cannot recover from that: it goes on without error and draws nothing.
 */
export function createDrawLoop(
  renderer: Pick<THREE.WebGPURenderer, 'setAnimationLoop' | 'onDeviceLost'>,
  on: { fail(e: unknown): void; lost(): void },
): DrawLoop {
  let over = false
  const stop = () => {
    over = true
    void renderer.setAnimationLoop(null)
  }
  const markLost = renderer.onDeviceLost
  renderer.onDeviceLost = (info) => {
    // It logs the reason, and turns rendering into a no-op for anything still under way.
    markLost.call(renderer, info)
    if (over) return
    stop()
    on.lost()
  }
  return {
    stop,
    run(draw) {
      if (over) return
      void renderer.setAnimationLoop((now: number) => {
        try {
          draw(now)
        } catch (e) {
          stop()
          on.fail(e)
        }
      })
    },
  }
}

/** Rejects if no GPU backend starts. `?tier=` picks a quality tier and `?webgl=1` skips WebGPU. */
export async function createRenderer(canvas: HTMLCanvasElement): Promise<MallRenderer> {
  const query = location.search
  // Anti-aliasing happens in the scene pass; the canvas only ever gets one full-screen quad.
  const renderer = new THREE.WebGPURenderer({
    canvas,
    antialias: false,
    forceWebGL: new URLSearchParams(query).get('webgl') === '1',
  })
  let onEnd = () => {}
  const fail = (e: unknown) => {
    showError(`The game can no longer draw.\n${e instanceof Error ? e.message : String(e)}`, () => location.reload())
    onEnd()
  }
  const loop = createDrawLoop(renderer, {
    fail,
    lost: () => {
      showReload()
      onEnd()
    },
  })
  await renderer.init()
  const webgpu = 'isWebGPUBackend' in renderer.backend
  const tier = detectTier({
    webgpu,
    mobile: isMobile(),
    cores: navigator.hardwareConcurrency,
    query,
    chosen: player.tier,
  })
  const settings = TIERS[tier]
  renderer.shadowMap.enabled = settings.shadows !== 'none'
  // No scene background: it would paint the haze pass opaque. Sky and void are the clear colour, black.
  renderer.setClearColor(0x000000, 0)

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(75, 1, 0.05, 200)
  camera.layers.enable(ACTOR_LAYER)
  const ambient = new THREE.HemisphereLight(0x3c6468, 0x0c1516, 0.9)
  scene.add(ambient, camera)
  const lights = new MallLights(scene, settings)
  const fog = createFog(scene, settings, webgpu)
  const post = createPost(renderer, scene, camera, settings, fog)

  let ratio = 0
  let focalPx = 0
  const resize = () => {
    ratio = window.devicePixelRatio
    renderer.setPixelRatio(Math.min(ratio, settings.pixelRatioCap))
    renderer.setSize(window.innerWidth, window.innerHeight, false)
    camera.aspect = window.innerWidth / window.innerHeight
    camera.updateProjectionMatrix()
    post.setSize(window.innerWidth, window.innerHeight)
    focalPx = renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)))
  }
  window.addEventListener('resize', resize)
  resize()

  return {
    scene,
    camera,
    ambient,
    lights,
    fog,
    post,
    tier,
    backend: webgpu ? 'WebGPU' : 'WebGL2',
    get focalPx() {
      return focalPx
    },
    start(frame, ended = () => {}) {
      onEnd = ended
      const draw = (now: number) => {
        // Moving to another monitor changes the ratio without a resize event.
        if (window.devicePixelRatio !== ratio) resize()
        frame(now)
        post.render()
      }
      warmUp({ post, lights }, frame, () => loop.run(draw)).catch(fail)
    },
    stop: loop.stop,
    dispose() {
      loop.stop()
      window.removeEventListener('resize', resize)
      post.dispose()
      fog.dispose()
      disposeTree(scene)
      void renderer.dispose()
    },
  }
}
