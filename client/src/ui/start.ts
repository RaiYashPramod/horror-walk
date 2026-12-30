/**
 * The start page, and what stands in its place while the player waits to get in or cannot: the same dark ground, a
 * closed shutter in the light of a torch, with the title in the same spot.
 */
import { settings } from '../game/settings'
import type { GameStatus } from '../net/status'
import { GLYPHS } from './overlay'
import { startView } from './startView'
import { calmSwitch, SWITCH_CSS, voiceSwitch, WARNING, WARNING_MS } from './switchRow'
import { EASE, fade, FONT, INK, LINE, NIGHT, Z } from './theme'

const TITLE = 'Horror Walk'
/** With less height than this left by the soft keyboard, there is room for the name and the button only. */
const TYPING_H = 240

const inset = (side: string, px: number) => `calc(${px}px + env(safe-area-inset-${side}, 0px))`
/** Where there is not the room to show everything at once: phones held sideways, and small windows. */
const COMPACT = '(max-width: 859px), (max-height: 539px)'

export const FRONT_CSS = `
.front { position: fixed; inset: 0; display: block; overflow: hidden auto; overscroll-behavior: contain; background: ${NIGHT}; color: ${INK};
  font: 16px/24px ${FONT}; letter-spacing: 0; text-align: left; pointer-events: auto; touch-action: pan-y; -webkit-tap-highlight-color: transparent; }
#start { z-index: ${Z.nameForm}; }
.front::before, .front::after { content: ''; position: fixed; pointer-events: none; }
.front::before { inset: 0; background: repeating-linear-gradient(${fade(LINE, 0.16)} 0 1px, ${fade(LINE, 0.07)} 1px, ${fade(LINE, 0.015)} 22px, rgba(0,0,0,0.6) 25px 28px); }
.front::after { inset: -20%; background: radial-gradient(ellipse 40% 46% at 40% 42%, ${fade(NIGHT, 0)}, ${fade(NIGHT, 0.6)} 55%, ${NIGHT}); }
@media (pointer: fine) and (prefers-reduced-motion: no-preference) {
  .front::after { animation: torch 14s ease-in-out infinite alternate; }
}
@keyframes torch { from { transform: translate(-4%, -2%); } to { transform: translate(6%, 4%); } }
.front .page { position: relative; z-index: 1; box-sizing: border-box; display: grid; justify-content: center; align-content: start;
  grid-template-columns: repeat(2, minmax(0, 400px)); column-gap: clamp(40px, 8vw, 112px);
  padding: max(${inset('top', 40)}, 50vh - 250px) ${inset('right', 40)} ${inset('bottom', 40)} ${inset('left', 40)}; }
.front h1 { margin: 0 0 16px -3px; font: 200 64px/64px ${FONT}; letter-spacing: -0.02em; white-space: nowrap; }
.front h2 { margin: 0 0 8px; font: 600 14px/20px ${FONT}; }
.front p { margin: 0; text-wrap: pretty; }
.front .goal, .front .say { font-size: 18px; line-height: 28px; }
.front .say { margin-top: 28px; }
.front .note { margin-top: 4px; font-size: 14px; line-height: 20px; color: ${LINE}; }
/* Only for whoever has waited that long. */
.front .later { animation: later 1ms 5s both; }
@keyframes later { from { visibility: hidden; } to { visibility: visible; } }
.front button { box-sizing: border-box; min-height: 44px; padding: 0 16px; font: 16px/24px ${FONT}; letter-spacing: 0; color: ${INK}; background: transparent;
  border: 1px solid ${fade(LINE, 0.5)}; border-radius: 4px; cursor: pointer; transition: background 150ms ${EASE}, border-color 150ms ${EASE}; }
.front button:hover { border-color: ${INK}; }
.front button:active { background: ${fade(LINE, 0.16)}; }
.front button.primary { height: 48px; font-weight: 600; color: ${NIGHT}; background: ${INK}; border-color: ${INK}; }
.front button.primary:hover { background: #e4edeb; border-color: #e4edeb; }
.front button.primary:active { background: ${LINE}; border-color: ${LINE}; }
.front :focus-visible { outline: 2px solid ${INK}; outline-offset: 2px; }
.front .say ~ button { margin-top: 24px; }

#start .status { display: flex; align-items: flex-end; min-height: 20px; margin: 24px 0 16px; font-size: 14px; line-height: 20px; color: ${LINE}; }
#start form label { display: block; margin-bottom: 6px; font-size: 14px; line-height: 20px; }
#start .row { display: flex; gap: 8px; }
#start .row input { flex: 1; min-width: 0; box-sizing: border-box; height: 48px; padding: 0 14px; font: 16px/24px ${FONT}; color: ${INK};
  background: ${fade(NIGHT, 0.6)}; border: 1px solid ${fade(LINE, 0.5)}; border-radius: 4px; user-select: text; -webkit-user-select: text; }
#start .row input:hover { border-color: ${INK}; }
#start .row .primary { flex: none; min-width: 148px; }
#start .toggle, #start .turn { display: none; }
#start .before { margin-top: 28px; padding-top: 20px; border-top: 1px solid ${fade(LINE, 0.2)}; font-size: 14px; line-height: 20px; }
#start .before p { margin-bottom: 8px; }
#start .how { grid-column: 2; grid-row: 1 / span 2; align-self: end; font-size: 14px; line-height: 20px; }
#start .keys { display: grid; grid-template-columns: 1fr 1fr; column-gap: 24px; }
#start dl { margin: 0; display: grid; grid-template-columns: auto 1fr; align-content: start; align-items: center; gap: 8px 12px; }
#start dt { display: flex; }
#start dd { margin: 0; color: ${LINE}; }
#start kbd { box-sizing: border-box; min-width: 24px; padding: 0 7px; font: 13px/22px ${FONT}; text-align: center; white-space: nowrap;
  border: 1px solid ${fade(LINE, 0.5)}; border-radius: 4px; }
#start dt svg { width: 24px; height: 24px; }
#start .slash { display: none; }
#start ul { margin: 24px 0 0; padding: 0; list-style: none; display: grid; gap: 6px; }

@media ${COMPACT} {
  .front .page { grid-template-columns: repeat(2, minmax(0, 360px)); column-gap: 28px;
    padding: max(${inset('top', 16)}, 50vh - 150px) ${inset('right', 20)} ${inset('bottom', 16)} ${inset('left', 20)}; }
  .front h1 { margin: 0 0 4px -2px; font-size: 38px; line-height: 40px; }
  .front .goal { font-size: 14px; line-height: 20px; }
  .front .say { margin-top: 16px; }
  /* Two lines of room, whatever the server says. */
  #start .status { min-height: 36px; margin: 6px 0 8px; font-size: 13px; line-height: 18px; }
  #start form label { margin-bottom: 4px; font-size: 13px; line-height: 18px; }
  #start .row .primary { min-width: 116px; padding: 0 14px; }
  #start .toggle { display: block; width: 100%; margin-top: 12px; font-size: 14px; }
  #start .before, #start .how { grid-column: 2; grid-row: 1; align-self: start; margin: 0; padding: 10px 0 0; border: 0; font-size: 13px; line-height: 18px; }
  #start .how { display: none; }
  #start.help .how { display: block; }
  #start.help .before { display: none; }
  #start .keys { column-gap: 12px; }
  #start dl { gap: 5px 8px; }
  #start kbd { padding: 0 6px; font-size: 12px; line-height: 20px; }
  #start ul { margin-top: 12px; gap: 2px; }
}
/* One under the other, for whoever scrolls. The button comes long before the fold. */
@media (max-width: 599px) and (orientation: portrait) {
  .front .page { grid-template-columns: minmax(0, 400px); padding-top: ${inset('top', 40)}; }
  .front h1 { font-size: 48px; line-height: 52px; margin-bottom: 12px; }
  .front .goal { font-size: 16px; line-height: 24px; }
  #start .toggle { display: none; }
  #start .how, #start .before, #start.help .how, #start.help .before { display: block; grid-column: 1; grid-row: auto; margin-top: 28px; }
}
#start.upright .page { grid-template-columns: minmax(0, 400px); }
#start.upright :is(form, .toggle, .how, .before) { display: none; }
#start.upright .turn { display: block; width: 100%; margin-top: 40px; padding: 0; text-align: left; border: 0; background: none; font-size: 18px; line-height: 28px; }
#start .turn svg { display: block; width: 72px; height: 72px; margin: 0 0 16px -6px; color: ${LINE}; }
#start .turn small { display: block; font-size: 14px; line-height: 20px; color: ${LINE}; }
#start.typing .page { grid-template-columns: minmax(0, 480px); padding-top: 8px; padding-bottom: 8px; }
#start.typing :is(h1, .goal, .status, .toggle, .how, .before) { display: none; }
@media (prefers-reduced-motion: reduce) { .front button { transition: none; } }
${SWITCH_CSS}`

function make<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (text) e.textContent = text
  if (className) e.className = className
  return e
}

export interface Wait {
  text: string
  note?: string | undefined
  /** The note is for whoever has been kept waiting. */
  noteLater?: boolean
  action?: string | undefined
}

/** What the player waits for, or why they cannot come in. Goes into something of the class `front`. */
export function waitPage({ text, note, noteLater, action }: Wait): HTMLElement {
  const page = make('div', '', 'page')
  const words = make('div')
  words.setAttribute('role', 'status')
  words.append(make('p', text, 'say'))
  if (note) words.append(make('p', note, noteLater ? 'note later' : 'note'))
  const column = make('div')
  column.append(make('h1', TITLE), words)
  if (action) {
    const button = make('button', action, 'primary')
    button.type = 'button'
    words.append(button)
  }
  page.append(column)
  return page
}

const icon = (paths: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`
const STICK = icon('<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="3"/>')
const DRAG = icon('<path d="M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4"/>')
const MAP = icon('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 8l3 7-3-1.5L9 15z"/>')

/** Two columns of a sign and what it does. Signs are markup of our own. */
type Legend = readonly (readonly (readonly [sign: string, does: string])[])[]
const key = (name: string) => `<kbd>${name}</kbd>`
const KEYS: Legend = [
  [[key('Mouse'), 'Look'], [key('W A S D'), 'Move'], [key('Shift'), 'Run'], [key('C'), 'Crouch'], [key('Space'), 'Break free']],
  [[key('E'), 'Use, hold for breakers'], [key('F'), 'Torch'], [key('Tab'), 'Map, while held'], [key('V'), 'Mute your mic'], [key('Esc'), 'Menu']],
]
const TOUCHES: Legend = [
  [[STICK, 'Left thumb: move. Push far to run'], [DRAG, 'Right thumb: look'], [GLYPHS.crouch, 'Crouch'], [GLYPHS.interact, 'Use, hold for breakers']],
  [[GLYPHS.flash, 'Torch'], [MAP, 'Tap the map to enlarge it'], [GLYPHS.mic, 'Mute your mic'], [GLYPHS.pause, 'Menu']],
]
const rules = (touch: boolean) => [
  'Running is loud, and it hunts by sound.',
  'Crouch inside hanging strips or cloth to hide.',
  touch ? 'If it grabs you, tap the ring fast to break free.' : 'If it grabs you, hammer Space to break free.',
]

function howToPlay(touch: boolean): HTMLElement {
  const how = make('section', '', 'how')
  how.id = 'start-how'
  const keys = make('div', '', 'keys')
  for (const column of touch ? TOUCHES : KEYS) {
    const list = make('dl')
    for (const [sign, does] of column) {
      const dt = make('dt')
      dt.innerHTML = sign
      list.append(dt, make('dd', does))
    }
    keys.append(list)
  }
  const list = make('ul')
  list.append(...rules(touch).map((rule) => make('li', rule)))
  how.append(make('h2', 'How to play'), keys, list)
  return how
}

function beforeYouEnter(): HTMLElement {
  const before = make('section', '', 'before')
  const calm = calmSwitch()
  calm.input.checked = settings.reduceIntensity
  // The browser's question comes with the button above, so this is where to say no to it.
  const voice = voiceSwitch(settings, 'Voice chat, uses your microphone')
  voice.input.checked = settings.mic
  before.append(make('h2', 'Before you enter'), make('p', WARNING), calm.row, voice.row)
  return before
}

const TURN =
  '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="6" y="14" width="18" height="30" rx="3"/><path d="M22 6a18 18 0 0118 18M36 20l4 5 4-5"/></svg>' +
  'Turn your phone sideways<small>Or turn on auto-rotate.</small>'

export interface StartOptions {
  name: string
  touch: boolean
  /** A tap on the request to turn the phone. */
  onTurn?: () => void
}

/** `told`: the warning has been in view for long enough to be read. */
export interface StartAnswer { typed: string; told: boolean }

export class StartPage {
  readonly root = make('main', '', 'front')
  readonly answer: Promise<StartAnswer>
  private readonly status = make('p', '', 'status')
  private readonly play = make('button', '', 'primary')
  private readonly input = make('input')
  private readonly toggle = make('button', 'How to play', 'toggle')
  private readonly abort = new AbortController()
  private told = false
  /** Null while the warning is out of view. */
  private warnedFrom: number | null = null

  constructor(parent: HTMLElement, { name, touch, onTurn }: StartOptions) {
    const { root, input, toggle, play, status } = this
    const { signal } = this.abort
    root.id = 'start'
    status.setAttribute('role', 'status')

    input.id = 'start-name'
    input.maxLength = 16
    input.autocomplete = 'off'
    input.spellcheck = false
    input.enterKeyHint = 'go'
    input.value = name
    const label = make('label', 'Your name')
    label.htmlFor = input.id
    const row = make('div', '', 'row')
    row.append(input, play)
    const form = make('form')
    form.append(status, label, row)

    toggle.type = 'button'
    toggle.setAttribute('aria-controls', 'start-how')
    toggle.addEventListener('click', () => this.showHelp(!root.classList.contains('help')), { signal })
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') this.showHelp(false)
    }, { signal })
    const turn = make('button', '', 'turn')
    turn.type = 'button'
    turn.innerHTML = TURN
    turn.addEventListener('click', () => onTurn?.(), { signal })

    const lead = make('div')
    lead.append(make('h1', TITLE), make('p', 'Escape an abandoned mall. Find the breakers, power the exit, don’t be heard.', 'goal'), form, toggle, turn)
    const page = make('div', '', 'page')
    page.append(lead, howToPlay(touch), beforeYouEnter())
    root.append(page)
    this.setStatus(null)
    this.showHelp(false)
    parent.append(root)

    if (touch) {
      const orient = () => this.setUpright(window.innerHeight > window.innerWidth)
      window.addEventListener('resize', orient, { signal })
      orient()
      const view = window.visualViewport
      const fit = () => view && this.fit(view.height, view.offsetTop)
      for (const type of ['resize', 'scroll'] as const) view?.addEventListener(type, fit, { signal })
    } else {
      // On a phone that would bring the keyboard up over everything there is to read.
      input.focus()
      input.select()
    }

    this.answer = new Promise((done) =>
      form.addEventListener('submit', (e) => {
        e.preventDefault()
        // Enter in the field sends the form whatever is hidden.
        this.count()
        done({ typed: input.value, told: this.told })
      }, { signal }),
    )
  }

  setStatus(status: GameStatus | null): void {
    const { line, play } = startView(status)
    // Or it would be read out again and again.
    if (this.status.textContent !== line) this.status.textContent = line
    if (this.play.textContent !== play) this.play.textContent = play
  }

  /** The room that the soft keyboard leaves, in pixels, and where that begins. */
  fit(height: number, top: number): void {
    const { root, input } = this
    // Not when the field loses the focus: the button would move away from under the finger that took it.
    const typing = height < TYPING_H && (root.classList.contains('typing') || document.activeElement === input)
    root.classList.toggle('typing', typing)
    root.style.top = typing ? `${top}px` : ''
    root.style.bottom = typing ? 'auto' : ''
    root.style.height = typing ? `${height}px` : ''
    this.count()
  }

  setUpright(upright: boolean): void {
    this.root.classList.toggle('upright', upright)
    this.count()
  }

  /** Where there is no room for both, how to play takes the place of what to know before. */
  showHelp(shown: boolean): void {
    this.root.classList.toggle('help', shown)
    this.toggle.textContent = shown ? 'Close how to play' : 'How to play'
    this.toggle.setAttribute('aria-expanded', String(shown))
    this.count()
  }

  dispose(): void {
    this.abort.abort()
    this.root.remove()
  }

  /** Keeps count of how long the warning has been in view at a stretch. */
  private count(): void {
    const now = performance.now()
    this.told ||= this.warnedFrom !== null && now - this.warnedFrom >= WARNING_MS
    const { classList } = this.root
    const inView = !['help', 'upright', 'typing'].some((c) => classList.contains(c))
    this.warnedFrom = inView ? (this.warnedFrom ?? now) : null
  }
}
