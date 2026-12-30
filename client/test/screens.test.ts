// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { browserId, defaultName, forgetName, rememberedName, rememberName, serverUrl, sessionToken } from '../src/game/identity'
import { cleanName, tellApart } from '../src/game/names'
import { settings } from '../src/game/settings'
import { modalTaken } from '../src/ui/modal'
import { setEnterPrompt } from '../src/ui/overlay'
import { Screens, type Screen } from '../src/ui/screens'

let screens: Screens
beforeEach(() => (screens = new Screens()))
afterEach(() => screens.dispose())
const visible = () => [...document.querySelectorAll('.screen')]

const cases: [Screen, string][] = [
  [{ kind: 'connecting' }, 'Connecting…'],
  [{ kind: 'lobby', prompt: 'Press E at the shutter to enter the mall', names: ['ana', '<b>bo</b>'] }, 'ana<b>bo</b>Change namePress E at the shutter to enter the mall'],
  [{ kind: 'countdown', seconds: 4 }, '4'],
  [{ kind: 'escaped', secondsLeft: 12 }, 'You got out with 12 seconds left.'],
  [{ kind: 'escaped', secondsLeft: null }, 'You got out.'],
  [{ kind: 'roundOver' }, 'Round over — next round starting soon'],
  [{ kind: 'spectating', text: 'Round in progress' }, 'Round in progress'],
  [{ kind: 'entering' }, 'Entering…'],
  [{ kind: 'reconnecting' }, 'Reconnecting…'],
  [{ kind: 'reconnecting', text: 'Could not load the maze. Reconnecting…' }, 'Could not load the maze. Reconnecting…'],
  [{ kind: 'rejected', text: 'Playing in another tab' }, 'Horror WalkPlaying in another tab'],
  [{ kind: 'rejected', text: 'The game is full.', note: 'Wait.', action: 'Check now' }, 'Horror WalkThe game is full.Wait.Check now'],
  [{ kind: 'connecting', front: true }, 'Horror WalkConnecting…This is taking longer than usual. Still trying.'],
  [{ kind: 'entering', front: true }, 'Horror WalkEntering the mall…This is taking longer than usual. Still trying.'],
  [{ kind: 'reconnecting', front: true }, 'Horror WalkCan’t reach the game.Check your connection. Trying again every few seconds.Reload the page'],
]

describe('Screens', () => {
  it('shows each one alone, with its text', () => {
    for (const [screen, text] of cases) {
      screens.show(screen)
      expect(visible()).toHaveLength(1)
      expect(visible()[0]!.textContent).toBe(text)
      expect(visible()[0]!.classList).toContain(`screen-${screen.kind}`)
    }
    screens.show({ kind: 'none' })
    expect(visible()).toHaveLength(0)
  })

  it('leaves a screen alone when told to show the same again', () => {
    screens.show({ kind: 'roundOver' })
    const before = visible()[0]
    screens.show({ kind: 'roundOver' })
    expect(visible()[0]).toBe(before)
  })

  it('lists the results', () => {
    screens.show({
      kind: 'results',
      rows: [
        { id: 0, name: 'ana', secondsLeft: 75, outcome: 2 }, { id: 1, name: '—', secondsLeft: 0, outcome: 3 }, { id: 2, name: 'cy', secondsLeft: 0, outcome: 4 },
      ],
      teamScore: 175,
    })
    const rows = [...document.querySelectorAll('tr')].map((r) => [...r.children].map((c) => c.textContent))
    expect(rows).toEqual([['ana', 'Got out', '75 s left'], ['—', 'Caught', ''], ['cy', 'Watched', ''], ['Team', '', '175']])
  })

  it('acts on a tap or a key while there is something to try again, and not after', () => {
    screens.onAction = vi.fn()
    const press = (repeat = false) => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', repeat }))
    screens.show({ kind: 'rejected', text: 'Playing in another tab' })
    ;(visible()[0] as HTMLElement).click()
    press()
    expect(screens.onAction).not.toHaveBeenCalled()
    screens.show({ kind: 'rejected', text: 'Lobby is full', action: 'Try again' })
    press(true)
    expect(screens.onAction).not.toHaveBeenCalled()
    press()
    document.querySelector<HTMLElement>('.screen button')!.click()
    expect(screens.onAction).toHaveBeenCalledTimes(2)
    screens.show({ kind: 'connecting' })
    press()
    expect(screens.onAction).toHaveBeenCalledTimes(2)
  })

  it('offers another name in the lobby, and says when it counts', async () => {
    screens.onRename = vi.fn()
    screens.show({ kind: 'lobby', prompt: '', names: [] })
    document.querySelector<HTMLElement>('.screen button')!.click()
    expect(screens.onRename).toHaveBeenCalledOnce()
    void screens.askName('ana', 'Save', 'Later.')
    const form = document.querySelector('form')!
    expect([form.querySelector('button')!.textContent, form.querySelector('p')!.textContent]).toEqual(['Save', 'Later.'])
  })

  it('takes the form away unanswered when the game needs the screen, and says what was typed', async () => {
    const answer = screens.askName('ana', 'Save', 'Later.')
    document.querySelector('input')!.value = 'an'
    screens.dropName()
    expect(await answer).toEqual({ typed: 'an', sent: false })
    expect(document.querySelector('#name-form')).toBeNull()
    expect(modalTaken()).toBe(false)
    screens.dropName()
  })

  it('takes nothing but its button for an answer once the game is over in this tab', () => {
    screens.onAction = vi.fn()
    screens.show({ kind: 'rejected', text: 'Playing in another tab', action: 'Play here', over: true })
    ;(visible()[0] as HTMLElement).click()
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
    expect(screens.onAction).not.toHaveBeenCalled()
    const button = document.querySelector<HTMLElement>('.screen button')!
    expect(button.textContent).toBe('Play here')
    button.click()
    expect(screens.onAction).toHaveBeenCalledOnce()
  })

  it('keeps the menu away while it asks', async () => {
    const answer = screens.askName('ana', 'Save', 'Later.')
    expect(modalTaken()).toBe(true)
    document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await answer
    expect(modalTaken()).toBe(false)
    void screens.askName('ana', 'Save', 'Later.')
    screens.dispose()
    expect(modalTaken()).toBe(false)
  })

  it('reloads for a server out of reach only by the button', () => {
    screens.onAction = vi.fn()
    screens.show({ kind: 'reconnecting', front: true })
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
    ;(visible()[0] as HTMLElement).click()
    expect(screens.onAction).not.toHaveBeenCalled()
    document.querySelector<HTMLElement>('.screen button')!.click()
    expect(screens.onAction).toHaveBeenCalledOnce()
  })

  it('asks for a name on the start page', async () => {
    const answer = screens.askStart({ name: 'Player', touch: false }).then(({ typed }) => typed)
    expect(modalTaken()).toBe(true)
    const input = document.querySelector('input')!
    // Nobody presses Play without having been told.
    expect(document.querySelector('#start .before p')!.textContent).toBe('Contains flashing lights, loud sounds and blood.')
    const calm = document.querySelector<HTMLInputElement>('#start [role="switch"]')!
    calm.click()
    expect([calm.checked, settings.reduceIntensity]).toEqual([true, true])
    expect(input.value).toBe('Player')
    input.value = 'ana'
    document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    expect(await answer).toBe('ana')
    expect(document.querySelector('form')).toBeNull()
    expect(modalTaken()).toBe(false)
  })
})

describe('the way in', () => {
  afterEach(() => setEnterPrompt(false))

  it('keeps the switch in the lower third, where nobody taps to enter', () => {
    setEnterPrompt(true, 'Tap to enter')
    const prompt = document.getElementById('enter-prompt')!
    const warning = document.getElementById('enter-warning')!
    expect(getComputedStyle(prompt).pointerEvents).toBe('none')
    expect(getComputedStyle(warning).position).toBe('absolute')
    expect(parseFloat(getComputedStyle(warning).top)).toBeGreaterThanOrEqual(67)
    expect(warning.contains(prompt.querySelector('.switch-row'))).toBe(true)
  })

  it('warns every time, and lets the player tone it down', () => {
    settings.reduceIntensity = false
    setEnterPrompt(true, 'Tap to enter')
    const prompt = document.getElementById('enter-prompt')!
    expect(prompt.textContent).toContain('Contains flashing lights, loud sounds and blood.')
    prompt.querySelector<HTMLInputElement>('[role="switch"]')!.click()
    expect(settings.reduceIntensity).toBe(true)
    // Told again on any change in the game, it must not lose the switch from under the player's finger.
    setEnterPrompt(true, 'Tap to enter')
    expect(document.getElementById('enter-prompt')).toBe(prompt)
    setEnterPrompt(false)
    expect(document.getElementById('enter-prompt')).toBeNull()
  })
})

describe('the way in after the start page', () => {
  afterEach(() => setEnterPrompt(false))

  it('repeats neither the warning nor the keys', () => {
    setEnterPrompt(true, 'Click to enter\nEsc for the menu', true, true)
    const prompt = document.getElementById('enter-prompt')!
    expect([...prompt.querySelectorAll('div')].map((d) => d.textContent)).toEqual(['Click to enter'])
    expect(prompt.querySelector('input')).toBeNull()
  })
})

describe('identity', () => {
  it('cuts names to 16 bytes between characters', () => {
    expect(cleanName('  ana ', 'x')).toBe('ana')
    expect(cleanName('   ', 'Player-007')).toBe('Player-007')
    expect(cleanName('abcdefghijklmnopqrst', 'x')).toBe('abcdefghijklmnop')
    // Three bytes each.
    expect(cleanName('राहुलराहुल', 'x')).toBe('राहुल')
    expect(cleanName('👻👻👻👻👻', 'x')).toBe('👻👻👻👻')
    // Sixteen characters, however few bytes.
    expect(cleanName('a'.repeat(15) + 'é', 'x')).toBe('a'.repeat(15))
    // What cannot be seen, or turns the text about, goes; every kind of space is one space.
    expect(cleanName('a\0s\u202eh\u2066a\u200f\u200b', 'x')).toBe('asha')
    expect(cleanName(' a\n\t b\u00a0\u3000c ', 'x')).toBe('a b c')
    expect(cleanName('\u202e\0 \u200e\n', 'Player-1')).toBe('Player-1')
    // Those that join letters are part of how some names are written.
    expect(cleanName('क्\u200dष', 'x')).toBe('क्\u200dष')
  })

  it('tells players who type no name apart', () => {
    expect(defaultName(() => 0.0423)).toBe('Player-042')
    expect(defaultName(() => 0.9999)).toBe('Player-999')
  })

  it('remembers a name until told to forget it', () => {
    rememberName('ana')
    expect(rememberedName()).toBe('ana')
    forgetName()
    expect(rememberedName()).toBeNull()
  })

  it('keeps one token per tab', () => {
    const token = sessionToken()
    expect(token).toHaveLength(16)
    expect(sessionToken()).toEqual(token)
  })

  it('is another session in every tab, but the same browser', () => {
    const [token, browser] = [sessionToken(), browserId()]
    expect(browser).toHaveLength(16)
    expect(browser).not.toEqual(token)
    // What a new tab has: nothing of the session, all of the browser.
    sessionStorage.clear()
    expect(sessionToken()).not.toEqual(token)
    expect(browserId()).toEqual(browser)
    localStorage.clear()
    expect(browserId()).not.toEqual(browser)
  })

  it('finds the server', () => {
    const page = { protocol: 'http:', host: '100.1.2.3:5173', search: '' }
    expect(serverUrl(page)).toBe('ws://100.1.2.3:5173/ws')
    expect(serverUrl({ ...page, protocol: 'https:' })).toBe('wss://100.1.2.3:5173/ws')
  })

  it('lets a link choose another server only in development or on this machine', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ask = (server: string, dev: boolean) =>
      serverUrl({ protocol: 'https:', host: 'play.example.com', search: `?server=${encodeURIComponent(server)}` }, dev)
    expect(ask('ws://10.0.0.1:8787/ws', true)).toBe('ws://10.0.0.1:8787/ws')
    expect(ask('ws://127.0.0.1:9000/ws', false)).toBe('ws://127.0.0.1:9000/ws')
    expect(ask('ws://localhost:9000/ws', false)).toBe('ws://localhost:9000/ws')
    expect(warn).not.toHaveBeenCalled()
    for (const bad of ['wss://evil.example/ws', 'ws://localhost@evil.example/ws', 'ws://127.0.0.1.evil.example/', 'nonsense', '']) {
      warn.mockClear()
      expect(ask(bad, false)).toBe('wss://play.example.com/ws')
      expect(warn).toHaveBeenCalledOnce()
    }
    warn.mockRestore()
  })
})

describe('tellApart', () => {
  it('numbers whoever has a name that is taken, also by such a number', () => {
    expect(tellApart(['Asha', 'Bo', 'Asha', 'Asha'])).toEqual(['Asha', 'Bo', 'Asha (2)', 'Asha (3)'])
    expect(tellApart(['Asha', 'Asha (2)', 'Asha'])).toEqual(['Asha', 'Asha (2)', 'Asha (3)'])
  })
})

describe('voice', () => {
  it('marks who speaks among the names, also when the list is made anew', () => {
    const screens = new Screens()
    const marked = () => [...document.querySelectorAll('.names li')].map((li) => li.classList.contains('speaking'))
    screens.setSpeaking(0b10)
    screens.show({ kind: 'lobby', prompt: '', names: ['ana', 'bo'] })
    expect(marked()).toEqual([false, true])
    screens.setSpeaking(0b01)
    expect(marked()).toEqual([true, false])
    screens.show({ kind: 'lobby', prompt: '', names: ['ana', 'bo', 'cy'] })
    expect(marked()).toEqual([true, false, false])
    screens.dispose()
  })

  it('is announced before the microphone is used, and only then', () => {
    const said = () => document.getElementById('enter-prompt')!.textContent!.includes('Voice chat uses the microphone.')
    setEnterPrompt(true, 'Click to enter', true)
    expect(said()).toBe(true)
    setEnterPrompt(false)
    settings.mic = false
    setEnterPrompt(true, 'Click to enter', true)
    expect(said()).toBe(false)
    setEnterPrompt(false)
    settings.mic = true
    // A walk without a server has nobody to talk to.
    setEnterPrompt(true, 'Click to enter')
    expect(said()).toBe(false)
    setEnterPrompt(false)
  })
})
