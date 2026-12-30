/** The sheet with the settings and the way out. The game goes on beside it, seen and heard. */
import { QUALITIES, SENSITIVITY_MAX, SENSITIVITY_MIN, settings as shared, type Quality, type Settings } from '../game/settings'
import { formatTime } from './hud'
import { SHEET, SHEET_FITS } from './layout'
import { claimModal, modalTaken, releaseModal } from './modal'
import { calmSwitch, SWITCH_CSS, voiceSwitch } from './switchRow'
import { BLOOD, EASE, fade, FONT, INK, LAST_SECONDS, LINE, NIGHT, Z } from './theme'

/**
 * Whatever comes sooner is still part of what opened the sheet: the click after a tap on the pause button, now on top
 * of Resume, or the press of Esc that released the pointer, which some browsers also hand to the page.
 */
const OPENING_MS = 250
const QUALITY_NAMES: Record<Quality, string> = { auto: 'Auto', low: 'Low', mid: 'Mid', high: 'High' }

/** The most that the safe area of a phone held sideways takes from its height. */
const INSET = 21
const inset = (side: string) => `calc(20px + env(safe-area-inset-${side}, 0px))`
const CSS = `
#pause { position: fixed; top: 0; right: 0; bottom: 0; z-index: ${Z.pause}; box-sizing: border-box;
  width: calc(320px + env(safe-area-inset-right, 0px)); padding: ${inset('top')} ${inset('right')} ${inset('bottom')} 20px;
  background: ${fade(NIGHT, 0.92)}; color: ${INK};
  font: 14px/20px ${FONT}; user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent;
  display: flex; flex-direction: column; visibility: hidden; opacity: 0; transform: translateX(16px);
  transition: opacity 200ms ${EASE}, transform 200ms ${EASE}, visibility 0s 200ms; }
#pause.open { visibility: visible; opacity: 1; transform: none; transition-delay: 0s; }
#pause > *, #pause .settings > * { flex: none; }
#pause header { display: flex; justify-content: space-between; margin-bottom: 20px; font-size: 16px; line-height: 24px; }
#pause h2 { margin: 0; font: inherit; }
#pause-time { font-variant-numeric: tabular-nums; color: ${LINE}; }
#pause-time.last { color: ${BLOOD}; }
#pause .settings { flex: 0 1 auto; min-height: 0; margin: 0 -8px; padding: 16px 8px 28px; display: flex; flex-direction: column; gap: 12px;
  overflow-y: auto; overscroll-behavior: contain; touch-action: pan-y; scrollbar-width: thin; scrollbar-color: ${fade(LINE, 0.5)} transparent;
  -webkit-mask-image: linear-gradient(#000 calc(100% - 28px), transparent); mask-image: linear-gradient(#000 calc(100% - 28px), transparent); }
#pause .always, #pause .voice { flex: none; display: flex; flex-direction: column; gap: 12px; }
#pause button { min-height: 44px; padding: 0 16px; font: inherit; color: inherit; background: transparent; cursor: pointer;
  border: 1px solid ${fade(LINE, 0.5)}; border-radius: 4px; }
#pause button:hover { border-color: ${INK}; }
#pause button:active { background: ${fade(LINE, 0.16)}; }
#pause :focus-visible, #pause .choices label:has(:focus-visible) { outline: 2px solid ${INK}; outline-offset: 2px; }
#pause .slider { display: grid; grid-template-columns: 1fr auto; }
#pause output { color: ${LINE}; font-variant-numeric: tabular-nums; }
#pause input[type="range"] { appearance: none; -webkit-appearance: none; grid-column: 1 / -1; width: 100%; height: 44px; margin: 0;
  background: transparent; cursor: pointer; touch-action: pan-y; }
#pause input[type="range"]::-webkit-slider-runnable-track { height: 2px; background: ${fade(LINE, 0.5)}; }
#pause input[type="range"]::-moz-range-track { height: 2px; background: ${fade(LINE, 0.5)}; }
#pause input[type="range"]::-webkit-slider-thumb { -webkit-appearance: none; width: 18px; height: 18px; margin-top: -8px; border-radius: 50%; background: ${INK}; }
#pause input[type="range"]::-moz-range-thumb { width: 18px; height: 18px; border: 0; border-radius: 50%; background: ${INK}; }
#pause fieldset { margin: 0; padding: 0; border: 0; min-width: 0; }
#pause legend { padding: 0; }
#pause .choices { display: flex; margin: 8px 0; }
#pause .choices label { position: relative; flex: 1; min-height: 44px; display: flex; align-items: center; justify-content: center; cursor: pointer;
  color: ${LINE}; border: 1px solid ${fade(LINE, 0.5)}; margin-left: -1px; }
#pause .choices label:first-child { margin-left: 0; border-radius: 4px 0 0 4px; }
#pause .choices label:last-child { border-radius: 0 4px 4px 0; }
#pause .choices label:has(:checked) { background: ${INK}; border-color: ${INK}; color: ${NIGHT}; }
#pause .choices input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: inherit; }
#pause small { font-size: 13px; line-height: 18px; color: ${LINE}; }
#pause .sure { display: flex; align-items: center; gap: 8px; }
#pause .sure span { flex: 1; }
${SWITCH_CSS}
#pause [hidden] { display: none; }
@media (max-height: 600px) {
  #pause { padding-top: calc(${SHEET.edge}px + env(safe-area-inset-top, 0px)); padding-bottom: calc(${SHEET.edge}px + env(safe-area-inset-bottom, 0px)); }
  #pause header { height: ${SHEET.header}px; margin: 0; }
  #pause .settings { padding: ${SHEET.top}px 8px ${SHEET.fade}px; gap: ${SHEET.gap}px;
    -webkit-mask-image: linear-gradient(#000 calc(100% - ${SHEET.fade}px), transparent); mask-image: linear-gradient(#000 calc(100% - ${SHEET.fade}px), transparent); }
  #pause .always, #pause .voice { gap: ${SHEET.gap}px; }
  #pause fieldset { height: ${SHEET.rows.quality}px; }
  /* The note on one line, under the switch as well. */
  #pause .switch-row { height: ${SHEET.rows.calm}px; min-height: 0; }
  #pause .switch-row input { grid-row: 1; }
  #pause .switch-row small { grid-column: 1 / -1; }
  /* Drawn 36 px high, but 44 to a thumb. */
  #pause button, #pause .choices label { position: relative; min-height: ${SHEET.button}px; }
  #pause button::after { content: ''; position: absolute; inset: -5px; }
  #pause .choices { margin: 2px 0; }
  #pause input[type="range"] { height: ${SHEET.rows.slider}px; }
  #pause .choices input { inset: -4px 0; height: auto; }
  #pause .slider { grid-template-columns: 104px 1fr 40px; column-gap: 8px; align-items: center; }
  #pause .slider input[type="range"] { grid-column: 2; grid-row: 1; }
  #pause .slider output { grid-column: 3; text-align: right; }
}
/* No room for the last rows: so that they are not cut in half, the others fill all there is, and they begin below the fade. */
@media (max-height: ${SHEET_FITS + INSET - 1}px) {
  #pause .settings { flex: 1 1 0; }
  #pause .always { min-height: 100%; }
  #pause .settings > :last-child { margin-top: ${SHEET.fade - SHEET.gap}px; }
}
@media (max-width: 519px) { #pause { width: 100%; } }
@media (prefers-reduced-motion: reduce) { #pause { transform: none; transition: none; } }
`

function make<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (text) e.textContent = text
  if (className) e.className = className
  return e
}

function button(text: string, onClick: () => void): HTMLButtonElement {
  const b = make('button', text)
  b.type = 'button'
  b.addEventListener('click', onClick)
  return b
}

function slider(
  label: string, range: { min: number; max: number; step: number }, words: (value: number) => string, onInput: (value: number) => void,
): { row: HTMLElement; show(value: number): void } {
  const row = make('div', '', 'slider')
  const name = make('label', label)
  const out = make('output')
  const input = make('input')
  input.type = 'range'
  input.min = String(range.min)
  input.max = String(range.max)
  input.step = String(range.step)
  input.id = out.htmlFor.value = name.htmlFor = `pause-${label.toLowerCase().replaceAll(' ', '-')}`
  input.addEventListener('input', () => onInput(Number(input.value)))
  row.append(name, out, input)
  return {
    row,
    show(value) {
      input.value = String(value)
      out.textContent = words(value)
      input.setAttribute('aria-valuetext', words(value))
    },
  }
}

export class PauseMenu {
  private readonly root = make('div')
  private readonly style = make('style', CSS)
  private readonly resume = button('Resume', () => this.finish())
  private readonly leave = button('Leave game', () => this.ask(true))
  private readonly no = button('No', () => this.ask(false))
  private readonly body = make('div', '', 'settings')
  private readonly time = make('span')
  private seconds: number | null = null
  private readonly sure = make('div', '', 'sure')
  private readonly abort = new AbortController()
  private readonly forget: () => void
  private before: Element | null = null
  private openedAt = 0
  private opened = false
  /** The player said yes, twice. */
  onLeave: () => void = () => {}
  /** The sheet came or went. */
  onToggle: (open: boolean) => void = () => {}
  /** The player closed it, by a click or a key of which this is still part, to go on playing. */
  onResume: () => void = () => {}

  constructor(settings: Settings = shared) {
    const { root } = this
    root.id = 'pause'
    root.inert = true
    root.setAttribute('role', 'dialog')
    root.setAttribute('aria-labelledby', 'pause-title')
    const title = make('h2', 'The game does not pause.')
    title.id = 'pause-title'
    this.time.id = 'pause-time'
    this.time.hidden = true
    const header = make('header')
    header.append(title, this.time)

    const volume = slider('Sound', { min: 0, max: 100, step: 5 }, String, (v) => (settings.volume = v / 100))
    const turning = slider(
      'Look sensitivity', { min: SENSITIVITY_MIN, max: SENSITIVITY_MAX, step: 0.05 }, (v) => `${v.toFixed(2)}×`, (v) => (settings.sensitivity = v),
    )
    const quality = make('fieldset')
    const choices = make('div', '', 'choices')
    const radios = QUALITIES.map((q) => {
      const radio = make('input')
      radio.type = 'radio'
      radio.name = 'pause-quality'
      radio.addEventListener('change', () => (settings.tier = q))
      const label = make('label', QUALITY_NAMES[q])
      label.append(radio)
      choices.append(label)
      return radio
    })
    quality.append(make('legend', 'Quality'), choices, make('small', 'Applies the next time the game loads.'))
    const calm = calmSwitch(settings)
    const talk = voiceSwitch(settings)
    const voices = slider('Voice volume', { min: 0, max: 100, step: 5 }, String, (v) => (settings.voiceVolume = v / 100))

    this.sure.hidden = true
    this.sure.append(make('span', 'Leave the game?'), button('Yes', () => this.onLeave()), this.no)
    const always = make('div', '', 'always')
    always.append(calm.row, volume.row, turning.row, quality)
    const voice = make('div', '', 'voice')
    voice.append(talk.row, voices.row)
    this.body.append(always, voice)
    root.append(header, this.resume, this.body, this.leave, this.sure)
    document.body.append(this.style, root)

    const sync = () => {
      volume.show(Math.round(settings.volume * 100))
      turning.show(settings.sensitivity)
      radios.forEach((radio, i) => (radio.checked = QUALITIES[i] === settings.tier))
      calm.input.checked = settings.reduceIntensity
      talk.input.checked = settings.mic
      voices.show(Math.round(settings.voiceVolume * 100))
    }
    sync()
    this.forget = settings.onChange(sync)
    // Before anything else hears it: the game must not take the key for its own.
    window.addEventListener('keydown', (e) => this.key(e), { capture: true, signal: this.abort.signal })
  }

  get isOpen(): boolean {
    return this.opened
  }

  open(): void {
    if (this.opened || modalTaken()) return
    claimModal(this)
    this.opened = true
    this.openedAt = performance.now()
    this.before = document.activeElement
    this.root.inert = false
    this.root.classList.add('open')
    this.body.scrollTop = 0
    this.resume.focus({ preventScroll: true })
    this.onToggle(true)
  }

  close(): void {
    if (!this.opened) return
    this.opened = false
    releaseModal(this)
    this.confirming(false)
    this.root.classList.remove('open')
    this.root.inert = true
    if (this.before instanceof HTMLElement) this.before.focus({ preventScroll: true })
    this.before = null
    this.onToggle(false)
  }

  /** Null while no round is on. */
  showTime(seconds: number | null): void {
    if (seconds === this.seconds) return
    this.seconds = seconds
    this.time.hidden = seconds === null
    if (seconds === null) return
    this.time.textContent = formatTime(seconds)
    this.time.classList.toggle('last', seconds <= LAST_SECONDS)
  }

  dispose(): void {
    releaseModal(this)
    this.abort.abort()
    this.forget()
    this.root.remove()
    this.style.remove()
  }

  /** Closes it because the player wants to go on. Call from the click or key press that says so. */
  finish(): void {
    if (!this.opened || performance.now() - this.openedAt < OPENING_MS) return
    this.close()
    this.onResume()
  }

  private key(e: KeyboardEvent): void {
    if (!this.opened) return
    if (e.code === 'Escape') {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (!e.repeat) this.finish()
    } else if (e.code === 'Tab') this.wrap(e)
  }

  /** Keeps Tab inside the sheet. */
  private wrap(e: KeyboardEvent): void {
    const last = this.sure.hidden ? this.leave : this.no
    const { activeElement: at } = document
    const outside = !this.root.contains(at)
    if (!outside && at !== (e.shiftKey ? this.resume : last)) return
    e.preventDefault()
    ;(e.shiftKey ? last : this.resume).focus()
  }

  private confirming(on: boolean): void {
    this.leave.hidden = on
    this.sure.hidden = !on
  }

  private ask(on: boolean): void {
    this.confirming(on)
    ;(on ? this.no : this.leave).focus()
  }
}
