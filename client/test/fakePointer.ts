import { vi } from 'vitest'

/** How a browser takes a request for the pointer. A string that is none of these is the name of the error it rejects with. */
export type LockMode =
  | 'grants' | 'missing' | 'throws'
  /** Resolves, and nothing else ever happens. */
  | 'silent'
  /** Never answers at all. */
  | 'hangs'
  /** As older browsers: no promise, and an event if it fails. */
  | 'errorEvent'
  /** Says that the lock has changed, though there is none. */
  | 'changeOnly'
  /** Takes the pointer away again on its own after `releaseMs`. */
  | 'releases'
  /** Something else in the browser's window takes the focus for a moment as soon as the pointer is locked. */
  | 'blurs'
  | (string & {})

/** How long Chromium refuses the pointer after the player has left with Esc. */
export const CHROME_COOLDOWN_MS = 1250

/** A browser with a pointer to lock to `el`. Needs fake `performance` and `setTimeout`. */
export class FakePointer {
  asked = 0
  releaseMs = 50
  private escapedAt = -Infinity

  constructor(readonly el: HTMLElement, private mode: LockMode = 'grants') {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    document.exitPointerLock = vi.fn(() => void (this.locked && this.lock(null)))
    this.be(mode)
  }

  get locked(): boolean {
    return document.pointerLockElement === this.el
  }

  be(mode: LockMode): void {
    this.mode = mode
    this.el.requestPointerLock = (mode === 'missing' ? undefined : () => this.request()) as HTMLElement['requestPointerLock']
  }

  lock(target: Element | null): void {
    Object.defineProperty(document, 'pointerLockElement', { value: target, configurable: true })
    document.dispatchEvent(new Event('pointerlockchange'))
  }

  /** The browser keeps the key that releases the pointer to itself. */
  esc(): void {
    if (this.locked) {
      this.escapedAt = performance.now()
      this.lock(null)
    } else window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }))
  }

  dispose(): void {
    Object.defineProperty(document, 'pointerLockElement', { value: null, configurable: true })
  }

  private request(): Promise<void> | undefined {
    this.asked++
    const { mode } = this
    const refuse = (name: string) => {
      document.dispatchEvent(new Event('pointerlockerror'))
      return Promise.reject(new DOMException('refused', name))
    }
    switch (mode) {
      case 'throws': throw new TypeError('no')
      case 'silent': return Promise.resolve()
      case 'hangs': return new Promise(() => {})
      case 'errorEvent': return void document.dispatchEvent(new Event('pointerlockerror'))
      case 'changeOnly': return void this.lock(null)
      case 'grants': case 'releases': case 'blurs': break
      default: return refuse(mode)
    }
    if (performance.now() - this.escapedAt < CHROME_COOLDOWN_MS) return refuse('SecurityError')
    this.lock(this.el)
    if (mode === 'releases') setTimeout(() => this.locked && this.lock(null), this.releaseMs)
    if (mode === 'blurs') setTimeout(() => window.dispatchEvent(new Event('blur')), this.releaseMs)
    return Promise.resolve()
  }
}
