import {
  error, getConsoleFunction, MeshBasicMaterial, type Node, PerspectiveCamera, Scene, setConsoleFunction, warn, type WebGPURenderer,
} from 'three/webgpu'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPost, errorsFrom, keepWorking, type Effect } from '../src/render/post'
import { TIERS } from '../src/render/tiers'

const ALL: Effect[] = ['motion blur', 'volumetric fog', 'bloom', 'chromatic aberration', 'lens blood']
let warned: ReturnType<typeof vi.spyOn>
let logged: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

/** Draws like three.js does: a broken shader is reported only the first time it is compiled. */
function fakeGpu(broken: string[]) {
  const compiled = new Set<string>()
  const draws: string[][] = []
  const draw = async (effects: ReadonlySet<Effect>) => {
    draws.push([...effects])
    const fresh = ['scene', ...effects].filter((part) => !compiled.has(part))
    fresh.forEach((part) => compiled.add(part))
    return fresh.filter((part) => broken.includes(part)).map((part) => `bad shader in ${part}`)
  }
  return { draw, draws }
}

describe('keepWorking', () => {
  it('keeps everything when nothing complains, adding one effect at a time', async () => {
    const { draw, draws } = fakeGpu([])
    expect([...(await keepWorking(ALL, draw))]).toEqual(ALL)
    expect(draws.map((d) => d.length)).toEqual([0, 1, 2, 3, 4, 5])
    expect(warned).not.toHaveBeenCalled()
  })

  it.each(ALL)('drops only a broken %s, with one warning that names it', async (effect) => {
    const { draw } = fakeGpu([effect])
    expect([...(await keepWorking(ALL, draw))]).toEqual(ALL.filter((e) => e !== effect))
    expect(warned).toHaveBeenCalledOnce()
    expect(warned).toHaveBeenCalledWith(`Post: continuing without ${effect}.`, `bad shader in ${effect}`)
  })

  it('tries later effects without the dropped one', async () => {
    const { draw, draws } = fakeGpu(['motion blur', 'bloom'])
    expect([...(await keepWorking(ALL, draw))]).toEqual(['volumetric fog', 'chromatic aberration', 'lens blood'])
    expect(draws.at(-1)).toEqual(['volumetric fog', 'chromatic aberration', 'lens blood'])
    expect(warned).toHaveBeenCalledTimes(2)
  })

  it('blames no effect for a fault in the scene itself', async () => {
    expect([...(await keepWorking(ALL, fakeGpu(['scene']).draw))]).toEqual(ALL)
    expect(warned).not.toHaveBeenCalled()
  })
})

describe('errorsFrom', () => {
  /** Resolves its error scope to `uncaught`, logging `late` first, as three.js's own scopes do. */
  const device = (uncaught: { message: string } | null, late?: string) =>
    ({
      pushErrorScope: vi.fn(),
      popErrorScope: async () => {
        if (late) error(late)
        return uncaught
      },
    }) as unknown as GPUDevice

  it('collects what three.js logs as an error, and still logs it', async () => {
    expect(await errorsFrom(() => error('TSL: broken'))).toEqual([expect.stringContaining('TSL: broken')])
    expect(logged).toHaveBeenCalledOnce()
  })

  it('ignores warnings', async () => {
    expect(await errorsFrom(() => warn('deprecated'))).toEqual([])
    expect(warned).toHaveBeenCalledOnce()
  })

  it('collects exceptions', async () => {
    const boom = new Error('boom')
    expect(await errorsFrom(() => { throw boom })).toEqual([boom])
  })

  it('waits for errors the GPU reports after the frame', async () => {
    expect(await errorsFrom(() => {}, device(null, 'pipeline creation failed'))).toHaveLength(1)
    expect(await errorsFrom(() => {}, device({ message: 'invalid draw' }))).toEqual(['invalid draw'])
    expect(await errorsFrom(() => {}, device(null))).toEqual([])
  })

  it('does not leave trailing compiler messages for the next frame to be blamed for', async () => {
    const trailing = device(null, 'pipeline creation failed')
    const first = errorsFrom(() => void setTimeout(() => error('line 32: unresolved value'), 50), trailing)
    expect(await first).toHaveLength(2)
    expect(await errorsFrom(() => {}, device(null))).toEqual([])
  })

  it('hands the log back afterwards', async () => {
    const mine = vi.fn()
    setConsoleFunction(mine)
    try {
      await errorsFrom(() => error('one'))
      expect(getConsoleFunction()).toBe(mine)
      expect(mine).toHaveBeenCalledWith('error', 'THREE.one')
    } finally {
      setConsoleFunction(null as never)
    }
  })
})

describe('a trial frame that fails halfway through a pass', () => {
  it('leaves the renderer, scene and camera as they were', async () => {
    const scene = new Scene()
    const camera = new PerspectiveCamera()
    const state = { target: null as unknown, mrt: null as unknown }
    let draws = 0
    const renderer = {
      backend: {},
      xr: { enabled: false },
      getPixelRatio: () => 1,
      setRenderTarget: (target: unknown) => void (state.target = target),
      setMRT: (mrt: unknown) => void (state.mrt = mrt),
      render() {
        draws++
        state.target = state.mrt = 'offscreen'
        scene.overrideMaterial = new MeshBasicMaterial()
        camera.layers.set(1)
        throw new Error('lost halfway')
      },
    } as unknown as WebGPURenderer
    const post = createPost(renderer, scene, camera, TIERS.low, { update() {}, dispose() {} })
    await post.prepare()

    expect(draws).toBe(3)
    expect(warned).toHaveBeenCalledTimes(2)
    expect(state).toEqual({ target: null, mrt: null })
    expect(scene.overrideMaterial).toBeNull()
    expect(camera.layers.mask).toBe(1)
  })
})

describe('the blood on the lens', () => {
  /** A renderer whose draws of the picture with blood fail if `broken`. Counts what is drawn to the screen. */
  function gpu({ webgpu = true, broken = false } = {}) {
    const drawn: string[] = []
    let blood = false
    const renderer = {
      backend: webgpu ? { device: { pushErrorScope() {}, popErrorScope: async () => null } } : {},
      xr: { enabled: false },
      getPixelRatio: () => 1,
      setRenderTarget() {},
      setMRT() {},
      render(quad: { material: { fragmentNode: Node } }) {
        blood = false
        // Only the picture with blood reads the finished picture back.
        quad.material.fragmentNode.traverse((n) => (blood ||= (n as { isRTTNode?: boolean }).isRTTNode === true && !(n as { name?: string }).name))
        drawn.push(blood ? 'blood' : 'plain')
        if (blood && broken) throw new Error('no blood today')
      },
    } as unknown as WebGPURenderer
    const tier = { ...TIERS.mid, fog: 'volumetric-half' as const }
    const post = createPost(renderer, new Scene(), new PerspectiveCamera(), tier, { update() {}, dispose() {} })
    return { post, drawn }
  }
  /** What one frame draws to the screen. */
  const frame = ({ post, drawn }: ReturnType<typeof gpu>) => {
    drawn.length = 0
    post.render()
    return drawn.length
  }

  it('is tried out, and then drawn only while there is any, in place of the picture without', async () => {
    const it = gpu()
    await it.post.prepare()
    expect(it.post.lens).not.toBeNull()
    expect(warned).not.toHaveBeenCalled()
    expect(frame(it)).toBe(1)
    const idle = it.drawn[0]
    it.post.lens!.show(1, 0.5)
    expect(frame(it)).toBe(1)
    expect(it.drawn[0]).toBe('blood')
    it.post.lens!.show(0, 0)
    expect(frame(it)).toBe(1)
    expect(it.drawn[0]).toBe(idle)
  })

  it('is dropped with one warning that names it when it cannot be drawn', async () => {
    const it = gpu({ broken: true })
    await it.post.prepare()
    expect(it.post.lens).toBeNull()
    expect(warned).toHaveBeenCalledWith('Post: continuing without lens blood.', expect.anything())
    expect(warned.mock.calls.filter((c: unknown[]) => String(c[0]).includes('lens blood'))).toHaveLength(1)
  })

  it('is left to the canvas without WebGPU', async () => {
    const it = gpu({ webgpu: false })
    await it.post.prepare()
    expect(it.post.lens).toBeNull()
  })
})
