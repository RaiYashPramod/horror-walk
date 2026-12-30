import { mapCloseCss, rule } from './layout'
import { contentWarning, SWITCH_CSS } from './switchRow'
import { fade, INK, Z } from './theme'

/** Covers the screen with a dark panel saying what went wrong, and a button if `reload` might mend it. */
export function showError(message: string, reload?: () => void): void {
  const panel = document.createElement('div')
  panel.setAttribute('role', 'alert')
  panel.style.cssText =
    `position:fixed;inset:0;z-index:${Z.error};display:flex;flex-direction:column;gap:20px;align-items:center;justify-content:center;` +
    'padding:24px;overflow:auto;background:#05090a;color:#c9d6d4;text-align:center;white-space:pre-wrap;overflow-wrap:anywhere'
  const text = document.createElement('div')
  text.textContent = message
  panel.append(text)
  if (reload) {
    const button = document.createElement('button')
    button.textContent = 'Reload'
    button.style.cssText =
      `min-height:44px;padding:8px 20px;font:inherit;color:inherit;background:transparent;border:1px solid ${fade(INK, 0.35)};border-radius:4px;cursor:pointer`
    button.addEventListener('click', (e) => {
      // Or whoever listens for a tap anywhere would do it again.
      e.stopPropagation()
      reload()
    })
    panel.append(button)
  }
  document.body.append(panel)
}

/** For when the picture is gone for good but a new page would bring it back. */
export function showReload(reload: () => void = () => location.reload()): void {
  showError('The picture was lost.\nTap to reload', reload)
  // On the window, because a locked pointer clicks on whatever it is locked to.
  window.addEventListener('click', () => reload())
  window.addEventListener('keydown', (e) => {
    // A key held since before the panel came up is not an answer to it.
    if (!e.repeat) reload()
  })
}

/* Why there is nothing to play yet. */
const VEIL_CSS = `.screen-spectating { z-index: ${Z.enterPrompt + 1}; }`
const ENTER_CSS = `
/* In the lower third, out of the way of a tap to enter. */
#enter-warning { position: absolute; top: 70%; width: 310px; font-size: 14px; line-height: 20px; letter-spacing: 0; }
#enter-warning p { margin: 0 0 4px; text-align: center; }
/* One line more than there is room for below 70 % of a low screen. */
@media (max-height: 400px) { #enter-warning { top: calc(100% - 112px - env(safe-area-inset-bottom, 0px)); } }
#enter-warning .switch-row { pointer-events: auto; }
#enter-warning :focus-visible { outline: 2px solid ${INK}; outline-offset: 2px; }
/* There the warning has its place, so what else is to be said moves above the middle until the player is in. */
@media (max-height: 700px) { .screen .low { top: 18%; bottom: auto; } }
${SWITCH_CSS}`

/** The "Click to enter" veil; further lines of `text` are smaller. Clicks and taps
 * pass through it to whatever handles them, but for those on the switch. `voice`: say that the microphone will be used.
 * `told`: the start page has said all of that already, and the keys, so the first line will do. */
export function setEnterPrompt(visible: boolean, text = 'Click to enter', voice = false, told = false): void {
  const old = document.getElementById('enter-prompt')
  if (visible && old?.dataset.text === text) return
  old?.remove()
  if (!visible) return
  const prompt = document.createElement('div')
  prompt.id = 'enter-prompt'
  prompt.dataset.text = text
  prompt.style.cssText =
    `position:fixed;inset:0;z-index:${Z.enterPrompt};display:flex;flex-direction:column;gap:8px;align-items:center;justify-content:center;` +
    'pointer-events:none;background:rgba(5,9,10,0.5);color:#c9d6d4;font-size:20px;letter-spacing:0.1em'
  for (const [i, line] of text.split('\n').slice(0, told ? 1 : undefined).entries()) {
    const div = document.createElement('div')
    div.textContent = line
    if (i) div.style.cssText = 'font-size:14px;letter-spacing:0.02em'
    prompt.append(div)
  }
  const style = document.createElement('style')
  style.textContent = told ? VEIL_CSS : VEIL_CSS + ENTER_CSS
  prompt.append(style)
  if (!told) {
    const warning = document.createElement('div')
    warning.id = 'enter-warning'
    warning.append(...contentWarning(voice))
    prompt.append(warning)
  }
  document.body.append(prompt)
}

const EDGE_STEPS = 64
let edge: HTMLElement | null = null
let edgeStep = 0

/** 0..1: how far red, or else only the dark, closes in from the edges of the picture. The controls and every menu are above it. */
export function setVignette(level: number, red = true): void {
  // In steps nobody can see, so that most frames change nothing.
  const step = Math.round(Math.min(Math.max(level, 0), 1) * EDGE_STEPS)
  if (step === edgeStep) return
  if (!edge) {
    edge = document.createElement('div')
    edge.id = 'red-edge'
    edge.style.cssText =
      'position:fixed;inset:0;z-index:4;pointer-events:none'
  }
  if (!step) edge.remove()
  else if (!edgeStep) {
    const [near, far] = red ? ['58,2,4', '28,0,2'] : ['2,4,5', '1,2,2']
    edge.style.background = `radial-gradient(ellipse at center,transparent 45%,rgba(${near},0.5) 80%,rgba(${far},0.9) 115%)`
    document.body.append(edge)
  }
  edgeStep = step
  edge.style.opacity = String(step / EDGE_STEPS)
}

/** Debug text, so many pixels from the top and the left. */
export const readoutStyle = (top: number, left: number): string =>
  `position:fixed;top:calc(${top}px + env(safe-area-inset-top, 0px));left:calc(${left}px + env(safe-area-inset-left, 0px));z-index:${Z.readout};pointer-events:none;color:#8fa6a4;font:12px/1.4 ui-monospace,monospace`

/** One line of debug text in the top-left corner; null removes it. */
export function setReadout(text: string | null): void {
  let line = document.getElementById('readout')
  if (text === null) {
    line?.remove()
    return
  }
  if (!line) {
    line = document.createElement('div')
    line.id = 'readout'
    line.style.cssText = readoutStyle(8, 8)
    document.body.append(line)
  }
  line.textContent = text
}

/** Pixels from the stick's centre to full deflection. */
export const STICK_RADIUS = 60

const svg = (paths: string) =>
  '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.5" ' +
  `stroke-linecap="round" stroke-linejoin="round" style="pointer-events:none">${paths}</svg>`

export const GLYPHS = {
  crouch: svg('<path d="M6 5l6 5 6-5M6 11l6 5 6-5M5 20h14"/>'),
  interact: svg(
    '<path d="M8 12V6a1.5 1.5 0 013 0v4-6a1.5 1.5 0 013 0v6-5a1.5 1.5 0 013 0v7-3a1.5 1.5 0 013 0v5a7 7 0 01-7 7' +
      'c-3 0-4-1-6-4l-2.5-4a1.6 1.6 0 012.6-1.8L8 14"/>',
  ),
  pause: svg('<path d="M9 6v12M15 6v12"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  flash: svg('<path d="M8 3h8v4l-2 3v11h-4V10L8 7zM8 7h8M12 13v2"/>'),
  mic: svg('<path d="M12 3a3 3 0 013 3v5a3 3 0 01-6 0V6a3 3 0 013-3zM6 11a6 6 0 0012 0M12 17v4"/><path class="slash" d="M5 4l14 16"/>'),
}

// Thin cold-white outlines and nothing filled, so that the controls do not ruin night vision.
const TOUCH_CSS = `
#touch-layer { position: fixed; inset: 0; z-index: ${Z.touch}; touch-action: none; user-select: none; -webkit-user-select: none;
  -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; }
#touch-controls { position: absolute; inset: 0; color: rgba(201,214,212,0.35); transition: opacity 0.4s; }
#touch-controls .on { color: rgba(201,214,212,0.8); }
#touch-controls [data-role] { position: absolute; box-sizing: border-box; border-radius: 50%;
  border: 1px solid currentColor; display: flex; align-items: center; justify-content: center; }
#stick { position: absolute; width: ${2 * STICK_RADIUS}px; height: ${2 * STICK_RADIUS}px; box-sizing: border-box;
  margin: -${STICK_RADIUS}px 0 0 -${STICK_RADIUS}px; border: 1px solid currentColor; border-radius: 50%; pointer-events: none; }
#stick > div { position: absolute; left: 50%; top: 50%; width: 14px; height: 14px; margin: -8px 0 0 -8px;
  border: 1px solid currentColor; border-radius: 50%; }
#touch-controls button { padding: 0; background: none; color: inherit; font: inherit; }
#touch-controls [data-role="pause"] { visibility: visible; color: ${fade(INK, 0.7)}; }
#touch-controls [data-role="mic"] { visibility: visible; }
#touch-controls [data-role="mic"].on .slash { display: none; }
#touch-controls [data-role="map"]:not(.on) { border-color: transparent; }
#touch-controls [data-role="map"].on { color: ${fade(INK, 0.7)}; ${mapCloseCss} }
#touch-controls [data-role="map"]:not(.on) svg { visibility: hidden; }
#touch-controls [data-role] { transition: opacity 150ms ease-out; }
#touch-controls.paused [data-role] { opacity: 0; visibility: hidden; transition: opacity 150ms ease-out, visibility 0s 150ms; }
#touch-controls.staged [data-role], #touch-controls.struggling [data-role] { visibility: hidden; }
@media (prefers-reduced-motion: reduce) { #touch-controls [data-role], #touch-controls.paused [data-role] { transition: none; } }
#touch-controls button:focus-visible { outline: 2px solid ${INK}; outline-offset: 2px; }
${rule('[data-role="flash"]', 'flash')}
${rule('[data-role="crouch"]', 'crouch')}
${rule('[data-role="interact"]', 'interact')}
${rule('[data-role="mic"]', 'mic')}
${rule('[data-role="pause"]', 'pause')}
${rule('[data-role="map"]', 'map')}
`

export interface TouchLayer {
  /** Full-screen and transparent; owns every pointer event. */
  layer: HTMLElement
  /** Everything visible on it. Hidden until the player has entered. */
  controls: HTMLElement
  stick: HTMLElement
  knob: HTMLElement
  crouch: HTMLElement
  interact: HTMLElement
  flash: HTMLElement
  /** Only there while there is a microphone to mute. */
  mic: HTMLElement
  pause: HTMLElement
  /** Lies over the mini-map, which itself takes no touches. While the map is large it is a cross beside that instead. */
  map: HTMLElement
}

export function createTouchLayer(): TouchLayer {
  const layer = document.createElement('div')
  layer.id = 'touch-layer'
  layer.innerHTML =
    `<style>${TOUCH_CSS}</style><div id="touch-controls" style="display:none">` +
    '<div id="stick" style="display:none"><div></div></div>' +
    `<div data-role="crouch" aria-label="Crouch">${GLYPHS.crouch}</div>` +
    `<div data-role="interact" aria-label="Interact">${GLYPHS.interact}</div>` +
    `<div data-role="flash" aria-label="Flashlight">${GLYPHS.flash}</div>` +
    `<button type="button" data-role="mic" aria-label="Microphone" aria-pressed="false">${GLYPHS.mic}</button>` +
    `<button type="button" data-role="pause" aria-label="Menu">${GLYPHS.pause}</button>` +
    `<button type="button" data-role="map" aria-label="Large map" aria-pressed="false">${GLYPHS.close}</button></div>`
  const find = (selector: string) => layer.querySelector<HTMLElement>(selector)!
  const interact = find('[data-role="interact"]')
  interact.style.display = 'none'
  const mic = find('[data-role="mic"]')
  mic.style.display = 'none'
  const map = find('[data-role="map"]')
  map.style.display = 'none'
  return {
    layer,
    controls: find('#touch-controls'),
    stick: find('#stick'),
    knob: find('#stick > div'),
    crouch: find('[data-role="crouch"]'),
    interact,
    flash: find('[data-role="flash"]'),
    mic,
    pause: find('[data-role="pause"]'),
    map,
  }
}

/** Covers the game while the phone is held upright. */
export function setRotatePrompt(visible: boolean, onTap: () => void = () => {}): void {
  document.getElementById('rotate-prompt')?.remove()
  if (!visible) return
  const panel = document.createElement('div')
  panel.id = 'rotate-prompt'
  panel.style.cssText =
    `position:fixed;inset:0;z-index:${Z.rotate};display:flex;flex-direction:column;gap:24px;align-items:center;` +
    'justify-content:center;background:#05090a;color:#8fa6a4;font-size:18px;letter-spacing:0.1em;touch-action:none;' +
    'user-select:none;-webkit-user-select:none;-webkit-touch-callout:none'
  panel.innerHTML =
    '<svg viewBox="0 0 48 48" width="72" height="72" fill="none" stroke="currentColor" stroke-width="1.5" ' +
    'stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="14" width="18" height="30" rx="3"/>' +
    '<path d="M22 6a18 18 0 0118 18M36 20l4 5 4-5"/></svg><div>Rotate your phone</div>' +
    '<div style="font-size:14px">or turn on auto-rotate</div>'
  panel.addEventListener('click', onTap)
  document.body.append(panel)
}
