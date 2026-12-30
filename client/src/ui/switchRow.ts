/** An on/off switch with its label, and a line under it that says what it does. The whole row takes the click. */
import { settings as shared, type Settings } from '../game/settings'
import { fade, INK, LINE, NIGHT } from './theme'

export const SWITCH_CSS = `
.switch-row { display: grid; grid-template-columns: 1fr auto; align-items: center; align-content: center; column-gap: 16px; min-height: 44px; cursor: pointer; text-align: left; }
.switch-row small { grid-column: 1; font-size: 13px; line-height: 18px; color: ${LINE}; text-wrap: balance; }
.switch-row input { appearance: none; -webkit-appearance: none; grid-column: 2; grid-row: 1 / span 2; box-sizing: border-box; flex: none;
  width: 40px; height: 22px; margin: 0; padding: 0; border: 1px solid ${LINE}; border-radius: 11px; background: transparent; cursor: inherit; }
.switch-row input::before { content: ''; display: block; width: 14px; height: 14px; margin: 3px; border-radius: 50%; background: ${LINE};
  transition: transform 150ms ease-out; }
.switch-row input:checked { background: ${INK}; border-color: ${INK}; }
.switch-row input:checked::before { background: ${NIGHT}; transform: translateX(18px); }
.switch-row:has(:disabled) { cursor: default; }
.switch-row input:disabled { border-color: ${fade(LINE, 0.4)}; }
.switch-row input:disabled::before { background: ${fade(LINE, 0.4)}; }
@media (prefers-reduced-motion: reduce) { .switch-row input::before { transition: none; } }
`

let rows = 0

export function switchRow(label: string, note: string, onChange?: (on: boolean) => void): { row: HTMLElement; input: HTMLInputElement } {
  const row = document.createElement('label')
  row.className = 'switch-row'
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.setAttribute('role', 'switch')
  if (onChange) input.addEventListener('change', () => onChange(input.checked))
  else input.disabled = true
  const name = document.createElement('span')
  name.textContent = label
  name.id = `switch-${++rows}`
  const small = document.createElement('small')
  small.textContent = note
  small.id = `${name.id}-note`
  // Or the note would be part of its name.
  input.setAttribute('aria-labelledby', name.id)
  input.setAttribute('aria-describedby', small.id)
  row.append(name, input, small)
  return { row, input }
}

export const calmSwitch = (settings: Settings = shared) =>
  switchRow('Reduce intensity', 'Softer scare, calmer lamps, no blood.', (on) => (settings.reduceIntensity = on))

export const VOICE_NOTE = 'Players near you hear you.'
let voiceNote = VOICE_NOTE

/** What to say under the switch for voice, wherever it is. */
export function setVoiceNote(text: string): void {
  voiceNote = text
  for (const row of document.querySelectorAll('.voice-row small')) row.textContent = text
}

export function voiceSwitch(settings: Settings = shared, label = 'Voice'): ReturnType<typeof switchRow> {
  const voice = switchRow(label, voiceNote, (on) => (settings.mic = on))
  voice.row.classList.add('voice-row')
  return voice
}

export const WARNING = 'Contains flashing lights, loud sounds and blood.'
/** For how long that has to have been up before a click is an answer to it. */
export const WARNING_MS = 300

/** What everybody is told before going in, and the switch for it. `voice` where the microphone is about to be used. */
export function contentWarning(voice = false): HTMLElement[] {
  const warning = document.createElement('p')
  warning.textContent = WARNING
  const calm = calmSwitch()
  calm.input.checked = shared.reduceIntensity
  if (!voice || !shared.mic) return [warning, calm.row]
  const mic = document.createElement('p')
  mic.textContent = 'Voice chat uses the microphone.'
  return [warning, mic, calm.row]
}
