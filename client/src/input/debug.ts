import { readoutStyle } from '../ui/overlay'
import type { DesktopInput } from './desktop'

const yes = (on: boolean) => (on ? 'yes' : 'no')

/** `?inputdebug=1`: how the controls stand, under the names in the corner, and in the console whenever that changes. */
export class InputDebug {
  private readonly block = document.createElement('div')
  private logged = ''

  constructor(private readonly input: DesktopInput, private readonly mic: () => { permission: string; request: string }) {
    this.block.id = 'input-debug'
    this.block.style.cssText = `${readoutStyle(170, 20)};white-space:pre`
    document.body.append(this.block)
    this.update()
  }

  /** Once per frame. */
  update(): void {
    const { input } = this
    const r = input.report
    const mic = this.mic()
    const lines = [
      `pointer lock supported: ${yes(r.supported)}`,
      `locked: ${yes(r.locked)}`,
      `controls active: ${yes(r.active)}`,
      `paused: ${yes(r.paused)}`,
      `modal taken: ${yes(r.modal)}`,
      `free pointer: ${yes(r.free)}`,
      `last lock error: ${r.lastError ?? 'none'}`,
      `mic permission: ${mic.permission}`,
      `mic request: ${mic.request}`,
      `focus: ${yes(document.hasFocus())}`,
    ]
    const steps = input.trace.map(({ at, what }) => `${(at / 1000).toFixed(2)} s  ${what}`)
    const text = [...lines, `keys heard: ${input.heard.keys}, mouse moves: ${input.heard.moves}`, ...steps].join('\n')
    if (this.block.textContent !== text) this.block.textContent = text
    // Without the counts, or every key would be a line.
    const change = [...lines, ...steps].join(' | ')
    if (change === this.logged) return
    this.logged = change
    console.info(`[input] ${change}`)
  }

  dispose(): void {
    this.block.remove()
  }
}
