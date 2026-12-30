/** Everything said in words: the start page, joining, the lobby, the countdown, how it ended and what went wrong. */
import { OUTCOME_CAUGHT, OUTCOME_ESCAPED, OUTCOME_SPECTATING, type ResultView } from '../game/state'
import { claimModal, releaseModal } from './modal'
import type { GameStatus } from '../net/status'
import { FRONT_CSS, StartPage, waitPage, type StartAnswer, type StartOptions, type Wait } from './start'
import { Z } from './theme'

export type Screen =
  | { kind: 'none' }
  /** `front`, here and below: there is no picture yet, so the start page's ground is behind the words. */
  | { kind: 'connecting'; front?: true }
  | { kind: 'entering'; front?: true }
  | { kind: 'lobby'; prompt: string; names: string[] }
  | { kind: 'countdown'; seconds: number }
  /** `secondsLeft` is null while the server has not said. */
  | { kind: 'escaped'; secondsLeft: number | null }
  | { kind: 'spectating'; text: string }
  | { kind: 'results'; rows: ResultView[]; teamScore: number }
  | { kind: 'roundOver' }
  | { kind: 'reconnecting'; text?: string; front?: true }
  /**
   * The end of the line, until the page is reloaded; or, if there is an `action`, until the player taps for it. `note`
   * says what that does, or what happens without it. With
   * `over` the game has ended all the same, and only the button itself will do: no stray key or tap.
   */
  | { kind: 'rejected'; text: string; note?: string; action?: string; over?: true }

const OUTCOMES: Record<number, string> = { [OUTCOME_ESCAPED]: 'Got out', [OUTCOME_CAUGHT]: 'Caught', [OUTCOME_SPECTATING]: 'Watched' }

const CSS = `
.screen, #black { position: fixed; inset: 0; pointer-events: none; user-select: none; -webkit-user-select: none; }
#black { z-index: ${Z.black}; background: #000; opacity: 0; }
.screen { z-index: ${Z.screen}; display: flex; flex-direction: column; align-items: center; justify-content: center; color: #c9d6d4;
  font: 16px/1.5 system-ui, sans-serif; letter-spacing: 0.06em; text-align: center; }
.screen .low { position: absolute; left: 0; right: 0; bottom: calc(15% + env(safe-area-inset-bottom, 0px)); opacity: 0.8; }
/* Clear of the touch buttons. */
@media (max-height: 420px) { .screen .low { bottom: calc(92px + env(safe-area-inset-bottom, 0px)); } }
.screen .names { position: absolute; text-align: left; font-size: 13px; opacity: 0.65;
  top: calc(16px + env(safe-area-inset-top, 0px)); left: calc(20px + env(safe-area-inset-left, 0px)); }
.screen .names .speaking::after { content: ''; display: inline-block; width: 6px; height: 6px; margin-left: 8px; border-radius: 50%; background: currentColor; vertical-align: middle; }
.screen ul { margin: 0; padding: 0; list-style: none; }
.screen button { font: inherit; letter-spacing: inherit; color: inherit; background: transparent; cursor: pointer; pointer-events: auto;
  border: 1px solid rgba(201,214,212,0.35); border-radius: 4px; padding: 8px 14px; }
.screen .names button { margin-top: 10px; }
.screen-countdown { font-size: min(38vh, 38vw); line-height: 1; font-weight: 200; letter-spacing: 0; opacity: 0.8; }
.screen-escaped { font-size: 26px; letter-spacing: 0.12em; }
.screen-escaped > * { animation: words 1.2s ease-out; }
@keyframes words { from { opacity: 0; } }
.screen-results { background: rgba(3,6,7,0.62); }
.screen-results table { border-collapse: collapse; font-variant-numeric: tabular-nums; }
.screen-results td { padding: 5px 20px; text-align: left; }
.screen-results td:last-child { text-align: right; }
/* Whoever leaves keeps their row, so with newcomers there can be more of them than places. */
.screen-results table.many { font-size: 12px; line-height: 14px; }
.screen-results .many td { padding: 1px 20px; }
.screen-results tr.total td { border-top: 1px solid rgba(201,214,212,0.3); padding-top: 10px; }
.screen-reconnecting { background: rgba(3,6,7,0.7); }
.screen-rejected { z-index: ${Z.rejected}; }
.screen-rejected.acts { pointer-events: auto; cursor: pointer; }
#name-form { position: fixed; inset: 0; z-index: ${Z.nameForm}; display: flex; flex-wrap: wrap; align-content: center; align-items: center; justify-content: center; gap: 12px;
  background: #05090a; color: #c9d6d4; font: 18px/1.4 system-ui, sans-serif; }
#name-form > input, #name-form button { box-sizing: border-box; height: 48px; padding: 0 14px; font: inherit; color: inherit;
  background: transparent; border: 1px solid rgba(201,214,212,0.35); border-radius: 4px; }
#name-form > input { width: 200px; user-select: text; -webkit-user-select: text; }
#name-form p { flex-basis: 100%; margin: 0; text-align: center; font-size: 14px; opacity: 0.8; }
#name-form :focus-visible { outline: 1px solid #c9d6d4; }
${FRONT_CSS}`

function el(tag: string, text: string, className = ''): HTMLElement {
  const e = document.createElement(tag)
  e.textContent = text
  if (className) e.className = className
  return e
}

function row(className: string, ...cells: string[]): HTMLElement {
  const tr = document.createElement('tr')
  if (className) tr.className = className
  tr.append(...cells.map((c) => el('td', c)))
  return tr
}

/** What a screen says that stands where the start page did; null for one that does not. */
function waitOf(s: Screen): Wait | null {
  switch (s.kind) {
    case 'connecting':
      return s.front ? { text: 'Connecting…', note: 'This is taking longer than usual. Still trying.', noteLater: true } : null
    case 'entering':
      return s.front ? { text: 'Entering the mall…', note: 'This is taking longer than usual. Still trying.', noteLater: true } : null
    case 'reconnecting':
      return s.front
        ? { text: s.text ?? 'Can’t reach the game.', note: 'Check your connection. Trying again every few seconds.', action: 'Reload the page' }
        : null
    case 'rejected':
      return s
  }
  return null
}

function render(s: Exclude<Screen, { kind: 'none' | 'rejected' }>, onRename: () => void): HTMLElement[] {
  switch (s.kind) {
    case 'connecting':
      return [el('div', 'Connecting…')]
    case 'entering':
      return [el('div', 'Entering…')]
    case 'lobby': {
      const names = el('ul', '')
      names.append(...s.names.map((n) => el('li', n)))
      const corner = el('div', '', 'names')
      const rename = el('button', 'Change name')
      rename.addEventListener('click', onRename)
      corner.append(names, rename)
      return [corner, el('div', s.prompt, 'low')]
    }
    case 'countdown':
      return [el('div', String(s.seconds))]
    case 'escaped':
      return [el('div', s.secondsLeft === null ? 'You got out.' : `You got out with ${s.secondsLeft} seconds left.`)]
    case 'spectating':
      return [el('div', s.text, 'low')]
    case 'results': {
      const table = document.createElement('table')
      table.classList.toggle('many', s.rows.length > 6)
      table.append(
        ...s.rows.map((r) => row('', r.name, OUTCOMES[r.outcome] ?? '—', r.outcome === OUTCOME_ESCAPED ? `${r.secondsLeft} s left` : '')),
        row('total', 'Team', '', String(s.teamScore)),
      )
      return [table]
    }
    case 'roundOver':
      return [el('div', 'Round over — next round starting soon')]
    case 'reconnecting':
      return [el('div', s.text ?? 'Reconnecting…')]
  }
}

export class Screens {
  private readonly root = document.createElement('div')
  private readonly black = el('div', '')
  private current: HTMLElement | null = null
  /** Lives as long as a screen that waits for an answer. */
  private asking: AbortController | null = null
  /** The player tapped, clicked or pressed a key on a screen with an `action`. */
  onAction: () => void = () => {}
  /** The player wants another name. */
  onRename: () => void = () => {}
  /** Takes the form for a name away unanswered; null while there is none. */
  private dismiss: (() => void) | null = null
  /** While that is up. */
  startPage: StartPage | null = null
  private shown = ''
  private opacity = 0
  private speaking = 0

  constructor() {
    this.root.id = 'screens'
    this.black.id = 'black'
    this.root.append(el('style', CSS), this.black)
    document.body.append(this.root)
  }

  /** Replaces whatever is showing. */
  show(s: Screen): void {
    // Rebuilding the same thing would start its animation again.
    const key = JSON.stringify(s)
    if (key === this.shown) return
    this.shown = key
    this.current?.remove()
    this.current = null
    this.asking?.abort()
    if (s.kind === 'none') return
    const wait = waitOf(s)
    this.current = el('div', '', `screen screen-${s.kind}${wait ? ' front' : ''}`)
    if (wait) this.current.append(waitPage(wait))
    else if (s.kind !== 'rejected') this.current.append(...render(s, () => this.onRename()))
    if (wait?.action) this.listen(this.current, s.kind !== 'rejected' || s.over)
    this.root.append(this.current)
    this.markSpeaking()
  }

  /** Bit i: the i-th of the names in the lobby is speaking. */
  setSpeaking(speaking: number): void {
    if (speaking === this.speaking) return
    this.speaking = speaking
    this.markSpeaking()
  }

  /** Covers the picture, but not the words: 0 clear .. 1 black. */
  setBlack(opacity: number): void {
    if (opacity === this.opacity) return
    this.opacity = opacity
    this.black.style.opacity = String(opacity)
  }

  /** The first thing there is to see. Resolves, and goes, when the player wants to play. */
  async askStart(opts: StartOptions): Promise<StartAnswer> {
    const page = (this.startPage = new StartPage(this.root, opts))
    claimModal(page)
    const answer = await page.answer
    releaseModal(page)
    page.dispose()
    this.startPage = null
    return answer
  }

  /** How the game stands, for the start page while that is up. */
  setStatus(status: GameStatus | null): void {
    this.startPage?.setStatus(status)
  }

  /**
   * Asks for another name. Resolves with what the player typed, which may be nothing, and whether they sent it or
   * `dropName` took the form away.
   */
  askName(suggestion: string, button: string, note: string): Promise<{ typed: string; sent: boolean }> {
    const form = document.createElement('form')
    form.id = 'name-form'
    const input = document.createElement('input')
    input.setAttribute('aria-label', 'Your name')
    input.placeholder = 'Your name'
    input.maxLength = 16
    input.autocomplete = 'off'
    input.value = suggestion
    form.append(input, el('button', button), el('p', note))
    claimModal(this)
    this.root.append(form)
    input.focus()
    input.select()
    return new Promise((done) => {
      const close = (sent: boolean) => {
        this.dismiss = null
        form.remove()
        releaseModal(this)
        done({ typed: input.value, sent })
      }
      this.dismiss = () => close(false)
      form.addEventListener('submit', (e) => {
        e.preventDefault()
        close(true)
      })
    })
  }

  /** The game needs the screen: the form goes, if there is one. */
  dropName(): void {
    this.dismiss?.()
  }

  dispose(): void {
    this.asking?.abort()
    releaseModal(this)
    if (this.startPage) releaseModal(this.startPage)
    this.startPage?.dispose()
    this.root.remove()
  }

  private markSpeaking(): void {
    this.current?.querySelectorAll('.names li').forEach((li, i) => li.classList.toggle('speaking', (this.speaking & (1 << i)) !== 0))
  }

  private listen(panel: HTMLElement, buttonOnly = false): void {
    const { signal } = (this.asking = new AbortController())
    if (buttonOnly) {
      panel.querySelector('button')!.addEventListener('click', () => this.onAction(), { signal })
      return
    }
    panel.classList.add('acts')
    panel.addEventListener('click', () => this.onAction(), { signal })
    window.addEventListener('keydown', (e) => {
      if (!e.repeat) this.onAction()
    }, { signal })
  }
}
