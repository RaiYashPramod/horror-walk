/**
 * `?startdemo=1`: the start page and all that stands in its place, without a server. `&state=` chooses, and so do the
 * arrow keys left and right. Add `&touch=1` for a phone's.
 */
import { REJECT_FULL, screenFor, type Situation } from '../game/director'
import type { GameStatus } from '../net/status'
import { setEnterPrompt } from './overlay'
import { Screens, type Screen } from './screens'

const lobby = (players: number): GameStatus => ({ phase: 'lobby', players, seats: 4, free: 4 - players, joinable: true })
const round = (players: number, joinable = true): GameStatus => ({ ...lobby(players), phase: 'round', joinable })

/** As the game itself would word it. */
const said = (over: Partial<Situation>): Screen =>
  screenFor({
    now: 0, status: 'open', closeReason: null, rejectReason: null, badMap: false, joined: false, entered: false, fresh: true, scene: null, phase: 0,
    outcome: 'lobby', countdown: 0, names: [], results: null, touch: false, choice: false, ...over,
  })

interface State {
  name?: string
  status?: GameStatus
  /** In place of the page. */
  screen?: Screen
  help?: true
  upright?: true
  /** The soft keyboard is up. */
  typing?: true
  veil?: true
}

const STATES: Record<string, State> = {
  'first visit': { status: lobby(0) },
  'returning player, 2 in the lobby': { name: 'Asha', status: lobby(2) },
  'round in progress': { name: 'Asha', status: round(3) },
  'round that only can be watched': { name: 'Asha', status: round(2, false) },
  full: { name: 'Asha', status: { ...round(4, false), free: 0 } },
  'the server does not say': { name: 'Asha' },
  connecting: { screen: said({}) },
  'cannot connect': { screen: said({ status: 'reconnecting' }) },
  'phone held upright': { upright: true },
  'how to play, open': { status: lobby(1), help: true },
  'typing on a phone': { status: lobby(1), typing: true },
  'full, after Play': { screen: said({ status: 'rejected', rejectReason: REJECT_FULL }) },
  'another tab': { screen: said({ closeReason: 'takenOver' }) },
  'out of date': { screen: said({ status: 'rejected', rejectReason: 2 }) },
  'left the game': { screen: { kind: 'rejected', text: 'You left the game.', action: 'Play again', over: true } },
  'the way in, after the page': { veil: true, screen: said({ joined: true, entered: true, names: ['Asha', 'Player-042'] }) },
}

export function startStartDemo(app: HTMLElement, touch: boolean): void {
  app.replaceChildren()
  const states = Object.values(STATES)
  let screens = new Screens()
  const show = (n: number) => {
    screens.dispose()
    screens = new Screens()
    const { name = 'Player-042', status = null, screen, help, upright, typing, veil } = states[n]!
    document.title = `${n + 1} ${Object.keys(STATES)[n]}`
    setEnterPrompt(veil ?? false, touch ? 'Tap to enter' : 'Click to enter', true, true)
    if (screen) return screens.show(screen)
    void screens.askStart({ name, touch: touch || upright === true }).then(() => {
      if (states[at] === states[n]) screens.show(said({}))
    })
    screens.setStatus(status)
    const page = screens.startPage!
    if (help) page.showHelp(true)
    if (upright) page.setUpright(true)
    if (typing) {
      page.root.querySelector('input')!.focus()
      page.fit(120, 0)
    }
  }
  const asked = Number(new URLSearchParams(location.search).get('state') ?? 1) - 1
  let at = states[asked] ? asked : 0
  show(at)
  window.addEventListener('keydown', (e) => {
    const by = e.code === 'ArrowRight' ? 1 : e.code === 'ArrowLeft' ? -1 : 0
    if (!by || e.target instanceof HTMLInputElement) return
    show((at = (at + by + states.length) % states.length))
  })
}
