// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDrawLoop } from '../src/render/renderer'
import { showError, showReload } from '../src/ui/overlay'

type Renderer = Parameters<typeof createDrawLoop>[0]

/** Like three.js, it goes on calling back after the GPU is lost. */
class FakeRenderer {
  lost = false
  private callback: ((now: number) => void) | null = null
  onDeviceLost = function (this: FakeRenderer) {
    this.lost = true
  }
  setAnimationLoop = async (callback: ((now: number) => void) | null) => {
    this.callback = callback
  }
  frame() {
    this.callback?.(16)
  }
}

const setup = () => {
  const renderer = new FakeRenderer()
  const on = { fail: vi.fn(), lost: vi.fn() }
  const loop = createDrawLoop(renderer as unknown as Renderer, on)
  return { renderer, on, loop, lose: () => (renderer as unknown as Renderer).onDeviceLost({ api: 'WebGL', message: 'gone', reason: null } as never) }
}

describe('createDrawLoop', () => {
  it('stops and says so once when the GPU is lost', () => {
    const { renderer, on, loop, lose } = setup()
    const draw = vi.fn()
    loop.run(draw)
    renderer.frame()
    lose()
    lose()
    renderer.frame()
    expect(draw).toHaveBeenCalledTimes(1)
    expect(on.lost).toHaveBeenCalledTimes(1)
    // three.js's own handler still ran.
    expect(renderer.lost).toBe(true)
  })

  it('never starts if the GPU was lost while loading', () => {
    const { renderer, on, loop, lose } = setup()
    lose()
    const draw = vi.fn()
    loop.run(draw)
    renderer.frame()
    expect(draw).not.toHaveBeenCalled()
    expect(on.lost).toHaveBeenCalledOnce()
  })

  it('reports an error from a frame once, and draws no more', () => {
    const { renderer, on, loop } = setup()
    const error = new Error('bad frame')
    const draw = vi.fn(() => {
      throw error
    })
    loop.run(draw)
    renderer.frame()
    renderer.frame()
    expect(draw).toHaveBeenCalledTimes(1)
    expect(on.fail.mock.calls).toEqual([[error]])
  })

  it('says nothing about a GPU lost after it was stopped', () => {
    const { renderer, on, loop, lose } = setup()
    const draw = vi.fn()
    loop.run(draw)
    loop.stop()
    lose()
    renderer.frame()
    expect(draw).not.toHaveBeenCalled()
    expect(on.lost).not.toHaveBeenCalled()
  })
})

describe('showError', () => {
  afterEach(() => document.body.replaceChildren())

  it('has a button only where a new page may help', () => {
    showError('No')
    expect(document.querySelector('[role="alert"] button')).toBeNull()
    document.body.replaceChildren()
    const reload = vi.fn()
    showError('The game can no longer draw.', reload)
    document.querySelector<HTMLElement>('[role="alert"]')!.click()
    expect(reload).not.toHaveBeenCalled()
    const button = document.querySelector<HTMLElement>('[role="alert"] button')!
    expect(button.textContent).toBe('Reload')
    button.click()
    expect(reload).toHaveBeenCalledOnce()
  })
})

describe('showReload', () => {
  afterEach(() => document.body.replaceChildren())

  it('reloads on a tap or a key, but not on one held since before', () => {
    const reload = vi.fn()
    showReload(reload)
    const panel = document.querySelector<HTMLElement>('[role="alert"]')!
    expect(panel.textContent).toContain('Tap to reload')
    window.dispatchEvent(new KeyboardEvent('keydown', { repeat: true }))
    expect(reload).not.toHaveBeenCalled()
    panel.click()
    expect(reload).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new KeyboardEvent('keydown'))
    expect(reload).toHaveBeenCalledTimes(2)
    panel.querySelector('button')!.click()
    expect(reload).toHaveBeenCalledTimes(3)
  })
})
