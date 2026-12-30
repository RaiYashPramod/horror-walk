// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { boot, sampleMaze } from '../src/main'

const alert = () => document.querySelector('[role="alert"]')

describe('boot', () => {
  let app: HTMLElement
  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>'
    app = document.getElementById('app')!
  })

  it('starts the game', async () => {
    const start = vi.fn()
    await boot(app, start)
    expect(start).toHaveBeenCalledWith(app)
    expect(alert()).toBeNull()
  })

  it('shows the error panel when the game cannot start', async () => {
    await boot(app, () => Promise.reject(new Error('<b>no canvas</b>')))
    expect(alert()?.textContent).toContain('Could not start the game.\n<b>no canvas</b>')
    expect(alert()?.querySelector('b')).toBeNull()
  })
})

describe('sampleMaze', () => {
  it.each([['?offline=1', 88], ['?maze=9', 72], ['?maze=11', 88], ['?maze=13', 104], ['?maze=toString', 88]])('%s is %i cells wide', async (query, w) => {
    expect((await sampleMaze(query)).w).toBe(w)
  })
})
