// From rendered scene to screen: haze, glow, motion blur, cold grade, vignette and grain.
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { chromaticAberration } from 'three/addons/tsl/display/ChromaticAberrationNode.js'
import { film } from 'three/addons/tsl/display/FilmNode.js'
import { gaussianBlur } from 'three/addons/tsl/display/GaussianBlurNode.js'
import { motionBlur } from 'three/addons/tsl/display/MotionBlur.js'
import {
  float, Fn, glslFn, int, interleavedGradientNoise, luminance, mix, mrt, output, pass, renderOutput, screenCoordinate, screenUV,
  rtt, smoothstep, uniform, uv, vec2, vec3, vec4, velocity, wgslFn,
} from 'three/tsl'
import * as THREE from 'three/webgpu'
import { LensPass } from './blood'
import { FOG_LAYER, type Fog } from './fog'
import type { TierSettings } from './tiers'

export interface Post {
  /** Tries out the optional effects on the scene as it is and keeps those that work. Call before the first `render`. */
  prepare(): Promise<void>
  /**
   * Gets things ready to be drawn that are not in the scene yet, a little at a time between frames, so that the frame
   * in which they are added is not held up by it. Waits for `prepare`.
   */
  compile(things: THREE.Object3D): Promise<void>
  /** Throws only if the picture cannot be drawn even without effects; do not call it again after that. */
  render(): void
  /** Call after the renderer's own size or pixel ratio changes. */
  setSize(width: number, height: number): void
  /** 0 calm, 1 the threat is upon you. */
  setThreat(level: number): void
  /** 0..1: how much of the haze is gone, for the scene that shows nothing but a face. */
  setDark(level: number): void
  /** Blood on the lens, which costs a pass only while it shows; null where that cannot be drawn. */
  readonly lens: LensPass | null
  dispose(): void
}

/** The picture survives without any of these. Listed in the order they are tried out. */
const OPTIONAL = ['motion blur', 'volumetric fog', 'bloom', 'chromatic aberration', 'lens blood'] as const
export type Effect = (typeof OPTIONAL)[number]

const BREAKABLE: Record<string, Effect> = {
  blur: 'motion blur',
  haze: 'volumetric fog',
  bloom: 'bloom',
  aberration: 'chromatic aberration',
  blood: 'lens blood',
}

/**
 * Adds effects one at a time and drops each whose addition makes `draw` report errors, with one warning naming it.
 * `draw` renders one frame with the given effects and resolves to the errors that frame caused.
 */
export async function keepWorking(
  effects: readonly Effect[],
  draw: (effects: ReadonlySet<Effect>) => Promise<unknown[]>,
): Promise<Set<Effect>> {
  // three.js compiles a shader once, so whatever is broken without any effect is reported here and blamed on none.
  await draw(new Set())
  const kept = new Set<Effect>()
  for (const effect of effects) {
    const errors = await draw(new Set([...kept, effect]))
    if (errors.length) console.warn(`Post: continuing without ${effect}.`, errors[0])
    else kept.add(effect)
  }
  return kept
}

const ERROR_TAIL_MS = 250

/**
 * Runs `draw` and resolves to every error it caused. Broken shaders do not throw: three.js catches its own build
 * errors, WebGPU pipeline errors and WebGL link errors, and only logs them. So this listens to three.js's log, still
 * passing everything on to the console.
 */
export async function errorsFrom(draw: () => void, device?: GPUDevice): Promise<unknown[]> {
  const errors: unknown[] = []
  const before = THREE.getConsoleFunction()
  THREE.setConsoleFunction((type: 'log' | 'warn' | 'error', message: string, ...rest: unknown[]) => {
    if (type === 'error') errors.push(message)
    if (before) before(type, message, ...rest)
    else console[type](message, ...rest)
  })
  // Catches what three.js's own error scopes let through. It also closes after them, so once it has, they have logged.
  device?.pushErrorScope('validation')
  try {
    draw()
  } catch (e) {
    errors.push(e)
  }
  try {
    const uncaught = await device?.popErrorScope()
    if (uncaught) errors.push(uncaught.message)
    // A failed pipeline is followed by compiler messages at some later point. Heard after this, they would be
    // blamed on the next effect.
    await new Promise((done) => setTimeout(done, errors.length ? ERROR_TAIL_MS : 0))
  } catch (e) {
    errors.push(e)
  } finally {
    THREE.setConsoleFunction(before)
  }
  return errors
}

const HAZE_BRIGHTNESS = 0.075

/** Cold look, applied to display-ready colour: teal shadows, drained mids, soft S-curve, dark corners. */
const grade = Fn(([picture]: [THREE.Node<'vec3'>]) => {
  const light = luminance(picture)
  const mids = light.mul(light.oneMinus()).mul(4).clamp()
  const drained = mix(picture, vec3(light), mids.mul(0.35))
  const lifted = drained.add(vec3(0, 0.012, 0.014).mul(light.oneMinus().pow(4)))
  const curved = mix(lifted, smoothstep(0, 1, lifted), 0.35)
  const corner = smoothstep(0.35, 0.85, screenUV.sub(0.5).length())
  return curved.mul(corner.mul(0.6).oneMinus())
})

export function createPost(
  renderer: THREE.WebGPURenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  tier: TierSettings,
  fog: Fog,
): Post {
  const device = (renderer.backend as { device?: GPUDevice }).device
  // Phones, and whatever has no WebGPU, are spared the pass: they get a canvas.
  const lens = device && tier.fog !== 'cards' ? new LensPass() : null
  const wanted = OPTIONAL.filter(
    (e) => (e !== 'motion blur' || tier.motionBlur) && (e !== 'volumetric fog' || fog.volume) && (e !== 'lens blood' || lens),
  )
  // `?breakfx=bloom|blur|aberration|haze|blood` gives that effect a shader the GPU rejects, to test that it gets dropped.
  // With `&breakin=build`, three.js itself fails to build the shader. Only in the offline walk.
  const query = new URLSearchParams(globalThis.location?.search)
  const sabotaged = query.get('offline') === '1' ? BREAKABLE[query.get('breakfx') ?? ''] : undefined
  const sabotage = (effect: Effect, node: THREE.Node<'float'>) =>
    effect === sabotaged ? node.mul(brokenNode(query.get('breakin') === 'build', device !== undefined)) : node

  let active: ReadonlySet<Effect> = new Set()
  const threat = uniform(0)
  const haziness = uniform(1)
  const pipeline = new THREE.RenderPipeline(renderer)
  // `build` tone-maps by itself, because the grade works on display colour.
  pipeline.outputColorTransform = false
  /** The same picture with blood over it. Built beforehand and drawn instead, so that nothing is compiled when it is needed. */
  const bloody = new THREE.RenderPipeline(renderer)
  bloody.outputColorTransform = false
  let trying = false
  let scenePass: THREE.PassNode | null = null
  let hazePass: THREE.PassNode | null = null
  let markPrepared = () => {}
  const prepared = new Promise<void>((resolve) => (markPrepared = resolve))
  /** Nodes of the current build that own render targets or materials. */
  let owned: { dispose(): void }[] = []
  const own = <T extends { dispose(): void }>(node: T): T => {
    owned.push(node)
    return node
  }

  function build(effects: ReadonlySet<Effect>): void {
    const old = owned
    owned = []
    active = effects
    // Cards read the depth buffer while drawing, which a multisampled one does not allow.
    scenePass = own(pass(scene, camera, { samples: tier.fog === 'cards' ? 0 : 4 }))
    const sharp = scenePass.getTextureNode()
    let picture: THREE.Node<'vec3'> = sharp.rgb

    if (effects.has('motion blur')) {
      scenePass.setMRT(mrt({ output, velocity }))
      const amount = sabotage('motion blur', float(0.5))
      picture = motionBlur(sharp, scenePass.getTextureNode('velocity').xy.mul(amount), int(8)).rgb
    }

    hazePass = null
    if (effects.has('volumetric fog') && fog.volume) {
      const layer = new THREE.Layers()
      layer.set(FOG_LAYER)
      fog.volume.depthNode = sabotage('volumetric fog', scenePass.getTextureNode('depth').sample(screenUV).r)
      fog.volume.needsUpdate = true
      hazePass = own(pass(scene, camera, { depthBuffer: false, samples: 0 }))
      hazePass.setLayers(layer)
      scaleHaze()
      const haze = own(gaussianBlur(hazePass, null, 3))
      picture = picture.mul(haze.a.mul(haziness).oneMinus().clamp()).add(haze.rgb.mul(haziness.mul(HAZE_BRIGHTNESS)))
    }

    if (effects.has('bloom')) {
      // The threshold is above anything the torch lights up, so only lamps glow.
      const lamps = sabotaged === 'bloom' ? sharp.mul(sabotage('bloom', float(1))) : sharp
      const halo = own(bloom(lamps, 0.35, 0.6, 2))
      // Or a lamp that dims slowly would lose all of its halo in a single frame.
      halo.smoothWidth.value = 1.5
      picture = picture.add(halo.rgb)
    }

    let display: THREE.Node<'vec4'> = renderOutput(vec4(picture, 1), THREE.ACESFilmicToneMapping, THREE.SRGBColorSpace)
    if (effects.has('chromatic aberration')) {
      const strength = sabotage('chromatic aberration', threat.mul(0.15))
      const split = own(chromaticAberration(display, strength, vec2(0.5, 0.5)))
      // It draws its input into a texture of its own and does not free it.
      own(split.textureNode)
      display = split as unknown as THREE.Node<'vec4'>
    }

    const finish = (of: THREE.Node<'vec3'>) =>
      (film(vec4(grade(of), 1), threat.mul(0.45).add(0.16)) as unknown as THREE.Node<'vec4'>).rgb
    // Breaks up banding: most of this picture lives in the bottom few 8-bit steps.
    const dither = interleavedGradientNoise(screenCoordinate.xy).sub(0.5).div(255)
    pipeline.outputNode = vec4(finish(display.rgb).add(dither), 1)
    pipeline.needsUpdate = true
    if (lens && effects.has('lens blood')) {
      const frame = own(rtt(display))
      const strength = sabotage('lens blood', float(1))
      const picture = lens.over((bend) => finish((frame.sample(uv().add(bend.mul(strength))) as unknown as THREE.Node<'vec4'>).rgb))
      bloody.outputNode = vec4(picture.add(dither), 1)
      bloody.needsUpdate = true
    }
    for (const node of old) node.dispose()
  }

  /**
   * Haze is soft and gets blurred, so it needs few pixels: these scales are of CSS pixels, not device pixels.
   * On a retina M1 it is the one effect that decides the frame rate: at a scale of 1, high ran at 40 fps.
   */
  function scaleHaze(): void {
    hazePass?.setResolutionScale((tier.fog === 'volumetric' ? 0.6 : 0.5) / renderer.getPixelRatio())
  }

  const cameraLayers = camera.layers.mask

  function draw(): void {
    try {
      const blood = lens !== null && active.has('lens blood')
      if (!blood || trying || !lens.on) pipeline.render()
      if (blood && (trying || lens.on)) bloody.render()
    } catch (e) {
      // It may have stopped halfway through a pass. Left like that, later frames would miss the screen or the scene.
      renderer.setRenderTarget(null)
      renderer.setMRT(null)
      scene.overrideMaterial = null
      camera.layers.mask = cameraLayers
      throw e
    }
  }

  return {
    async prepare() {
      trying = true
      const kept = await keepWorking(wanted, (effects) =>
        errorsFrom(() => {
          build(effects)
          draw()
        }, device),
      )
      trying = false
      // The last one tried may have been dropped, and is then still in the picture.
      if (kept.size !== active.size) build(kept)
      markPrepared()
    },
    async compile(things) {
      await prepared
      // three.js skips what the camera does not see. It collects what is left at once, before the first `await`.
      const culled: THREE.Object3D[] = []
      things.traverse((o) => {
        if (!o.frustumCulled) return
        culled.push(o)
        o.frustumCulled = false
      })
      scene.add(things)
      const compiling = scenePass?.compileAsync(renderer)
      scene.remove(things)
      for (const o of culled) o.frustumCulled = true
      await compiling
    },
    render() {
      try {
        draw()
      } catch (e) {
        if (!active.size) throw e
        // They all worked at the start, so there is no telling which one it is.
        console.warn(`Post: continuing without effects (${[...active].join(', ')}).`, e)
        build(new Set())
      }
    },
    setSize: scaleHaze,
    setThreat(level) {
      threat.value = level
    },
    setDark(level) {
      haziness.value = 1 - level
    },
    get lens() {
      return active.has('lens blood') ? lens : null
    },
    dispose() {
      for (const node of owned) node.dispose()
      owned = []
      pipeline.dispose()
      bloody.dispose()
      lens?.dispose()
    },
  }
}

/** A number no shader can compute: one that fails while three.js builds it, or one that only the GPU rejects. */
function brokenNode(inBuild: boolean, webgpu: boolean): THREE.Node<'float'> {
  if (inBuild) {
    return Fn((): THREE.Node<'float'> => {
      throw new Error('broken on purpose')
    })()
  }
  const call = webgpu
    ? wgslFn('fn brokenOnPurpose() -> f32 { return missing; }')
    : glslFn('float brokenOnPurpose() { return missing; }')
  return call() as unknown as THREE.Node<'float'>
}
