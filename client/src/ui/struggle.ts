/** What a held player sees over the scene: the key or the target to hammer, how far they are, and the time they have left. */
import { settings } from '../game/settings'
import { rule, STRUGGLE_RING } from './layout'
import { fade, FONT, INK, LINE, NIGHT, Z } from './theme'

const RING = 100
const PULSE_MS = 90
const R = STRUGGLE_RING / 2

const CSS = `
${rule('#struggle', 'struggle')}
#struggle { position: fixed; z-index: ${Z.hud}; pointer-events: none; color: ${INK}; text-align: center; font: 14px/20px ${FONT};
  user-select: none; -webkit-user-select: none; text-shadow: 0 0 2px ${NIGHT}, 0 0 4px ${NIGHT}, 0 0 8px ${NIGHT}; }
#struggle[hidden] { display: none; }
#struggle-target { position: relative; width: ${STRUGGLE_RING}px; height: ${STRUGGLE_RING}px; margin: 0 auto 4px; }
#struggle-target.pressed { transform: scale(1.06); }
#struggle-target svg { position: absolute; inset: 0; transform: rotate(-90deg); filter: drop-shadow(0 0 1px ${NIGHT}) drop-shadow(0 0 2px ${NIGHT}); }
#struggle-key { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); padding: 2px 8px; border: 1px solid currentColor;
  border-radius: 4px; font-size: 13px; background: ${fade(NIGHT, 0.6)}; }
#struggle.touch #struggle-key { border: 0; background: none; font-size: 18px; }
@media (prefers-reduced-motion: reduce) { #struggle-target.pressed { transform: none; } }
`

/** The thick ring outside fills with progress. The thin, broken one inside runs out with the time. */
const HTML = `<style>${CSS}</style><div id="struggle-target"><svg viewBox="0 0 ${2 * R} ${2 * R}" fill="none" stroke="currentColor">
<circle cx="${R}" cy="${R}" r="${R - 1}" opacity="0.5"/><circle cx="${R}" cy="${R}" r="${R - 9}" opacity="0.5"/>
<circle id="struggle-progress" cx="${R}" cy="${R}" r="${R - 5}" stroke-width="7" pathLength="${RING}" stroke-dasharray="${RING}" stroke-dashoffset="${RING}"/>
<circle id="struggle-time" cx="${R}" cy="${R}" r="${R - 16}" stroke="${LINE}" stroke-width="2" pathLength="${RING}"/></svg>
<div id="struggle-key"></div></div><div id="struggle-word"></div>`

/** Both 0..1, as the server has them. */
export interface StruggleView { progress: number; left: number }

/** `n` percent of a circle in dashes, as a `stroke-dasharray` for a length of `RING`. */
function dashes(n: number): string {
  if (n <= 0) return `0 ${RING}`
  const parts: number[] = []
  for (let at = 0; at < n; at += 4) parts.push(Math.min(2.5, n - at), 1.5)
  // An even number of them, the last gap being all of the rest.
  parts[parts.length - 1] = RING
  return parts.join(' ')
}

export class StrugglePrompt {
  private readonly root = document.createElement('div')
  private readonly target: HTMLElement
  private readonly progress: Element
  private readonly time: Element
  private done = -1
  private left = -1
  private pressedAt = -Infinity
  private pressed = false

  constructor(touch: boolean) {
    const { root } = this
    root.id = 'struggle'
    root.hidden = true
    root.classList.toggle('touch', touch)
    root.innerHTML = HTML
    this.target = root.querySelector('#struggle-target')!
    this.progress = root.querySelector('#struggle-progress')!
    this.time = root.querySelector('#struggle-time')!
    root.querySelector('#struggle-key')!.textContent = touch ? 'TAP' : 'SPACE'
    root.querySelector('#struggle-word')!.textContent = touch ? 'Tap fast to break free' : 'Hammer SPACE to break free'
    document.body.append(root)
  }

  /** At once, whatever the server will make of it. */
  press(now: number): void {
    this.pressedAt = now
  }

  /** Null takes it away. */
  update(view: StruggleView | null, now: number): void {
    if (this.root.hidden !== (view === null)) this.root.hidden = view === null
    if (!view) return
    const done = Math.round(view.progress * RING)
    if (done !== this.done) this.progress.setAttribute('stroke-dashoffset', String(RING - (this.done = done)))
    const left = Math.round(view.left * RING)
    if (left !== this.left) this.time.setAttribute('stroke-dasharray', dashes((this.left = left)))
    const pressed = now - this.pressedAt < PULSE_MS && !settings.reduceIntensity
    if (pressed !== this.pressed) this.target.classList.toggle('pressed', (this.pressed = pressed))
  }

  dispose(): void {
    this.root.remove()
  }
}
