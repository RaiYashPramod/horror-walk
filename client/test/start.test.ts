// @vitest-environment jsdom
// The start page: what it makes of how the game stands, and what it answers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settings } from '../src/game/settings'
import { parseStatus, statusUrl, watchStatus, type GameStatus } from '../src/net/status'
import { StartPage } from '../src/ui/start'
import { startView } from '../src/ui/startView'

const LOBBY: GameStatus = { phase: 'lobby', players: 2, seats: 4, free: 2, joinable: true }

describe('the status', () => {
  it('is taken as the server sends it, and without what it does not know', () => {
    expect(parseStatus({ ...LOBBY, more: 1 })).toEqual(LOBBY)
  })

  it.each([
    null, 'lobby', [], {}, { ...LOBBY, phase: 'toString' }, { ...LOBBY, players: -1 }, { ...LOBBY, players: 5 }, { ...LOBBY, players: 1.5 },
    { ...LOBBY, seats: 1e9 }, { ...LOBBY, free: '2' }, { ...LOBBY, free: undefined }, { ...LOBBY, joinable: 'yes' },
  ])('is nothing if it is anything else (%#)', (body) => {
    expect(parseStatus(body)).toBeNull()
  })

  it('is asked for beside the game', () => {
    expect(statusUrl('wss://play.example.com/ws')).toBe('https://play.example.com/status')
    expect(statusUrl('ws://127.0.0.1:8850/ws')).toBe('http://127.0.0.1:8850/status')
  })
})

describe('asking for it', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  const answer = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response
  const settle = () => vi.advanceTimersByTimeAsync(0)

  it('goes on every 5 s, says when there is no telling, and ends when told to', async () => {
    const get = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(answer(LOBBY)).mockRejectedValueOnce(new Error('gone')).mockResolvedValueOnce(answer(LOBBY, false)).mockResolvedValue(answer(LOBBY))
    const on = vi.fn()
    const stop = watchStatus('http://x/status', on, get)
    await settle()
    for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(5000)
    expect(on.mock.calls.map(([s]) => s)).toEqual([LOBBY, null, null, LOBBY])
    stop()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(get).toHaveBeenCalledTimes(4)
  })

  it('says nothing of an answer that comes after the end', async () => {
    let come = (_: Response) => {}
    const on = vi.fn()
    const stop = watchStatus('http://x/status', on, () => new Promise((done) => (come = done)))
    stop()
    come(answer(LOBBY))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(on).not.toHaveBeenCalled()
  })

  it('leaves the server alone while nobody looks at the page', async () => {
    const get = vi.fn(async () => answer(LOBBY))
    const stop = watchStatus('http://x/status', () => {}, get)
    await settle()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(get).toHaveBeenCalledTimes(1)
    hidden.mockReturnValue(false)
    await vi.advanceTimersByTimeAsync(5000)
    expect(get).toHaveBeenCalledTimes(2)
    hidden.mockRestore()
    stop()
  })
})

describe('what the page makes of it', () => {
  it.each<[GameStatus | null, string, string]>([
    [null, 'For 1 to 4 players.', 'Play'],
    [{ ...LOBBY, players: 0, free: 4 }, 'Nobody is here yet. You can play alone.', 'Play'],
    [{ ...LOBBY, players: 1, free: 3 }, '1 player in the lobby.', 'Play'],
    [LOBBY, '2 players in the lobby.', 'Play'],
    [{ ...LOBBY, phase: 'countdown' }, '2 players in the lobby. The round is about to start.', 'Play'],
    [{ ...LOBBY, phase: 'round', players: 3, free: 1 }, 'Round in progress: 3 playing. New players can still join.', 'Join round'],
    [{ ...LOBBY, phase: 'round', joinable: false }, 'Round in progress: 2 playing. You’ll watch until the next one.', 'Watch'],
    [{ ...LOBBY, phase: 'round', players: 0 }, 'Round in progress, with nobody in it right now. New players can still join.', 'Join round'],
    [{ ...LOBBY, phase: 'countdown', players: 0 }, 'A round is about to start.', 'Play'],
    [{ ...LOBBY, phase: 'results', joinable: false }, 'A round has just ended. The next one starts soon.', 'Play'],
    [{ ...LOBBY, phase: 'round', players: 4, free: 0, joinable: false }, 'Full: all 4 seats are taken.', 'Wait for a seat'],
    // One of them has lost the connection, and the seat is kept.
    [{ ...LOBBY, players: 3, free: 0, joinable: false }, 'Full: all 4 seats are taken.', 'Wait for a seat'],
  ])('%j', (status, line, play) => {
    expect(startView(status)).toEqual({ line, play })
  })
})

describe('the page', () => {
  let page: StartPage
  let now: number
  beforeEach(() => {
    now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    vi.stubGlobal('innerWidth', 640)
    vi.stubGlobal('innerHeight', 360)
  })
  afterEach(() => {
    page.dispose()
    settings.mic = true
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
  const open = (touch = false, onTurn = () => {}) => (page = new StartPage(document.body, { name: 'Asha', touch, onTurn }))
  const find = <T extends HTMLElement = HTMLElement>(what: string) => page.root.querySelector<T>(what)!
  const send = () => find('form').dispatchEvent(new Event('submit', { cancelable: true }))

  it('has the name ready, labelled, and one button that sends it', async () => {
    open()
    const input = find<HTMLInputElement>('input')
    expect([input.value, input.labels![0]!.textContent, document.activeElement === input]).toEqual(['Asha', 'Your name', true])
    const senders = [...page.root.querySelectorAll('button')].filter((b) => b.type === 'submit')
    expect(senders.map((b) => b.textContent)).toEqual(['Play'])
    input.value = 'Bo'
    now += 5000
    send()
    expect(await page.answer).toEqual({ typed: 'Bo', told: true })
  })

  it('takes over what the server says without losing what was typed', () => {
    open()
    find<HTMLInputElement>('input').value = 'Bo'
    page.setStatus({ ...LOBBY, phase: 'round' })
    expect([find('.status').textContent, find('.primary').textContent, find<HTMLInputElement>('input').value])
      .toEqual(['Round in progress: 2 playing. New players can still join.', 'Join round', 'Bo'])
  })

  it('has not told anybody who was quicker than the eye', async () => {
    open()
    now += 299
    send()
    expect((await page.answer).told).toBe(false)
  })

  it('counts the time only while the warning is in view', async () => {
    open(true)
    find('.toggle').click()
    now += 5000
    send()
    expect((await page.answer).told).toBe(false)
  })

  it('remembers that it was read before the help came in its place', async () => {
    open(true)
    now += 300
    find('.toggle').click()
    send()
    expect((await page.answer).told).toBe(true)
  })

  it('opens and closes how to play, also by Esc, and says which', () => {
    open(true)
    const { toggle } = { toggle: find('.toggle') }
    expect([toggle.textContent, toggle.getAttribute('aria-expanded')]).toEqual(['How to play', 'false'])
    toggle.click()
    expect([toggle.textContent, toggle.getAttribute('aria-expanded')]).toEqual(['Close how to play', 'true'])
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }))
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })

  it('names the controls of this device only', () => {
    open()
    expect(find('.how').textContent).toContain('W A S D')
    expect(find('.how').textContent).toContain('hammer Space')
    page.dispose()
    open(true)
    expect(find('.how').textContent).not.toMatch(/W A S D|Space|Shift|Tab/)
    expect(find('.how').textContent).toContain('tap the ring')
    // Its own icons are the game's, and the keyboard stays down.
    expect(find('.keys').querySelectorAll('svg')).toHaveLength(8)
    expect(document.activeElement).not.toBe(find('input'))
  })

  it('lets the player refuse voice before the browser asks for the microphone', () => {
    open()
    const voice = find<HTMLInputElement>('.voice-row input')
    expect([voice.checked, find('.voice-row').textContent]).toEqual([true, 'Voice chat, uses your microphonePlayers near you hear you.'])
    voice.click()
    expect(settings.mic).toBe(false)
  })

  it('asks for the phone to be turned, and is back once it is', () => {
    vi.stubGlobal('innerWidth', 360)
    vi.stubGlobal('innerHeight', 640)
    const turn = vi.fn()
    open(true, turn)
    expect(page.root.classList).toContain('upright')
    find('.turn').click()
    expect(turn).toHaveBeenCalledOnce()
    vi.stubGlobal('innerWidth', 640)
    vi.stubGlobal('innerHeight', 360)
    window.dispatchEvent(new Event('resize'))
    expect(page.root.classList).not.toContain('upright')
  })

  it('makes room for the soft keyboard, and moves nothing before that is gone', () => {
    open(true)
    page.fit(140, 60)
    expect(page.root.classList).not.toContain('typing')
    find('input').focus()
    page.fit(140, 60)
    expect(page.root.classList).toContain('typing')
    expect([page.root.style.top, page.root.style.height]).toEqual(['60px', '140px'])
    // The tap on Play takes the focus first.
    find('input').blur()
    page.fit(140, 60)
    expect(page.root.classList).toContain('typing')
    page.fit(360, 0)
    expect(page.root.classList).not.toContain('typing')
    expect(page.root.style.height).toBe('')
  })
})
