// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Settings } from '../src/game/settings'
import { claimModal, releaseModal } from '../src/ui/modal'
import { PauseMenu } from '../src/ui/pause'
import { setVoiceNote, VOICE_NOTE } from '../src/ui/switchRow'

let menu: PauseMenu
let settings: Settings
let before: HTMLButtonElement
const sheet = () => document.querySelector<HTMLElement>('#pause')!
const button = (text: string) => [...sheet().querySelectorAll('button')].find((b) => b.textContent === text && !b.closest('[hidden]'))
const field = (label: string) => {
  const found = [...sheet().querySelectorAll('label')].find((l) => l.textContent!.startsWith(label))!
  return found.control as HTMLInputElement
}
const key = (code: string, shiftKey = false) => {
  const e = new KeyboardEvent('keydown', { code, key: code, shiftKey, bubbles: true, cancelable: true })
  ;(document.activeElement ?? document.body).dispatchEvent(e)
  return e
}
const slide = (input: HTMLInputElement, value: string) => {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  settings = new Settings(() => localStorage, false)
  before = document.createElement('button')
  document.body.append(before)
  before.focus()
  menu = new PauseMenu(settings)
})
afterEach(() => {
  menu.dispose()
  before.remove()
  vi.useRealTimers()
})
const open = () => {
  menu.open()
  vi.advanceTimersByTime(1000)
}

describe('PauseMenu', () => {
  it('opens as a labelled dialog that says the game goes on, and closes', () => {
    expect([menu.isOpen, sheet().inert]).toEqual([false, true])
    menu.onToggle = vi.fn()
    open()
    expect([menu.isOpen, sheet().inert, sheet().getAttribute('role')]).toEqual([true, false, 'dialog'])
    expect(document.getElementById(sheet().getAttribute('aria-labelledby')!)!.textContent).toBe('The game does not pause.')
    menu.close()
    expect([menu.isOpen, sheet().inert]).toEqual([false, true])
    expect(vi.mocked(menu.onToggle).mock.calls).toEqual([[true], [false]])
  })

  it('takes the focus, keeps it, and gives it back', () => {
    open()
    expect(document.activeElement).toBe(button('Resume'))
    key('Tab', true)
    expect(document.activeElement).toBe(button('Leave game'))
    key('Tab')
    expect(document.activeElement).toBe(button('Resume'))
    // In between, the browser moves it.
    expect(key('Tab').defaultPrevented).toBe(false)
    menu.close()
    expect(document.activeElement).toBe(before)
    expect(key('Tab').defaultPrevented).toBe(false)
  })

  it.each([['Resume', () => button('Resume')!.click()], ['Escape', () => key('Escape')]])('resumes on %s', (_, go) => {
    menu.onResume = vi.fn()
    open()
    const heard = vi.fn()
    window.addEventListener('keydown', heard)
    go()
    window.removeEventListener('keydown', heard)
    expect(menu.isOpen).toBe(false)
    expect(menu.onResume).toHaveBeenCalledOnce()
    // Or the same press would open it again.
    expect(heard).not.toHaveBeenCalled()
  })

  it('is not closed by the very press that opened it', () => {
    menu.open()
    key('Escape')
    expect(menu.isOpen).toBe(true)
  })

  it('changes the settings, and follows them', () => {
    open()
    slide(field('Sound'), '35')
    slide(field('Look sensitivity'), '1.5')
    field('Reduce intensity').click()
    field('Low').click()
    expect([settings.volume, settings.sensitivity, settings.reduceIntensity, settings.tier]).toEqual([0.35, 1.5, true, 'low'])
    settings.volume = 0.6
    settings.reduceIntensity = false
    expect([field('Sound').value, field('Reduce intensity').checked]).toEqual(['60', false])
  })

  it('names a switch by its label and describes it by the line below', () => {
    const calm = field('Reduce intensity')
    const text = (attribute: string) => document.getElementById(calm.getAttribute(attribute)!)!.textContent
    expect([text('aria-labelledby'), text('aria-describedby')]).toEqual(['Reduce intensity', 'Softer scare, calmer lamps, no blood.'])
  })

  it('puts what matters first', () => {
    const order = ['Resume', 'Reduce intensity', 'Sound', 'Look sensitivity', 'Quality', 'Voice', 'Leave game']
    const places = order.map((name) => sheet().textContent!.indexOf(name))
    expect(places).toEqual([...places].sort((a, b) => a - b))
    expect(places).not.toContain(-1)
  })

  it('goes on showing the time, red in the last minute', () => {
    const time = document.querySelector<HTMLElement>('#pause-time')!
    menu.showTime(61)
    expect([time.textContent, time.classList.contains('last')]).toEqual(['01:01', false])
    menu.showTime(60)
    expect([time.textContent, time.classList.contains('last')]).toEqual(['01:00', true])
    menu.showTime(null)
    expect(time.hidden).toBe(true)
  })

  it('does not take the tap that opened it for one on Resume', () => {
    menu.open()
    button('Resume')!.click()
    expect(menu.isOpen).toBe(true)
  })

  it('stays away while something else has the player', () => {
    const form = {}
    claimModal(form)
    menu.open()
    expect(menu.isOpen).toBe(false)
    releaseModal(form)
    menu.open()
    expect(menu.isOpen).toBe(true)
  })

  it('has voice on until the player turns it off, and its volume apart from the rest', () => {
    const voice = field('Voice')
    expect([voice.checked, voice.disabled, voice.getAttribute('role')]).toEqual([true, false, 'switch'])
    voice.click()
    slide(field('Voice volume'), '40')
    expect([settings.mic, settings.voiceVolume, settings.volume]).toEqual([false, 0.4, 0.8])
    settings.mic = true
    expect(voice.checked).toBe(true)
  })

  it('says under the switch why there is no microphone', () => {
    setVoiceNote('Mic blocked.')
    expect(field('Voice').closest('label')!.textContent).toBe('VoiceMic blocked.')
    setVoiceNote(VOICE_NOTE)
    expect(field('Voice').closest('label')!.textContent).toContain(VOICE_NOTE)
  })

  it('leaves only after a second yes', () => {
    menu.onLeave = vi.fn()
    open()
    button('Leave game')!.click()
    expect(button('Leave game')).toBeUndefined()
    expect(sheet().textContent).toContain('Leave the game?')
    expect(document.activeElement).toBe(button('No'))
    button('No')!.click()
    expect(document.activeElement).toBe(button('Leave game'))
    expect(menu.onLeave).not.toHaveBeenCalled()
    button('Leave game')!.click()
    button('Yes')!.click()
    expect(menu.onLeave).toHaveBeenCalledOnce()
  })

  it('asks again next time', () => {
    open()
    button('Leave game')!.click()
    menu.close()
    open()
    expect(button('Leave game')).toBeDefined()
  })
})

it('hides what is hidden, whatever else its style says', () => {
  // `display: flex` on the question would otherwise win over the attribute.
  const spare = new PauseMenu(new Settings(() => localStorage, false))
  const rules = [...[...document.querySelectorAll('style')].at(-1)!.sheet!.cssRules].filter((r): r is CSSStyleRule => r instanceof CSSStyleRule)
  const last = (match: (s: string) => boolean) => rules.findLastIndex((r) => match(r.selectorText) && r.style.display !== '')
  expect(last((s) => s === '#pause [hidden]')).toBeGreaterThan(last((s) => s === '#pause .sure'))
  spare.dispose()
})
