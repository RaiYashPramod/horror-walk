/**
 * `?huddemo=1`: the HUD over a dark placeholder, in every state, one after another. The keys 1–9 choose one and stay
 * there, 0 asks for another name; so does `&state=`. Add `&touch=1` for the phone's controls.
 */
import { PlayerHud } from '../game/playerHud'
import type { InputSource } from '../input/source'
import { TouchInput } from '../input/touch'
import { MallMap } from '../sim/map'
import type { HudView } from './hud'
import type { MinimapView } from './minimap'
import { Screens } from './screens'

const MAZE = MallMap.parse({
  id: 0, cell: 0.5, w: 40, h: 40, rows: [
    '########################################',
    '#......##......##......##......##......#',
    '#......##..............................#',
    '#..P...##..............................#',
    '#......##..............................#',
    '#......##..............................#',
    '#......##......##......##......##......#',
    '##....############....############....##',
    '##....############....############....##',
    '#......##......##......##......##......#',
    '#......##..............##......##......#',
    '#......##..............##......##......#',
    '#......##..............##......##......#',
    '#......##..............##......##......#',
    '#......##......##......##......##......#',
    '##....####....############....####....##',
    '##....####....############....####....##',
    '#......##......##......##......##......#',
    '#......##..............##......##......#',
    '#......##..............##......##......#',
    '#......##..............##......##......#',
    '#......##..............##......##......#',
    '#......##......##......##......##......#',
    '##....############....####....####....##',
    '##....############....####....####....##',
    '#......##......##......##......##......#',
    '#......................##..............#',
    '#......................##..............#',
    '#......................##..............#',
    '#......................##..............#',
    '#......##......##......##......##......#',
    '##################....####....##########',
    '##################....####....##########',
    '#......##......##......##......##......#',
    '#.....................................EE',
    '#.....................................EE',
    '#.....................................EE',
    '#.....................................EE',
    '#......##......##......##......##......#',
    '########################################',
  ],
})
/** The middles of the 4 m blocks walked through, in order. */
const WALK = [
  [0, 0], [0, 1], [0, 2], [0, 3], [1, 3], [2, 3], [2, 4], [3, 4], [4, 4], [3, 4], [3, 3], [4, 3], [4, 2], [4, 1], [4, 0],
  [3, 0], [2, 0], [2, 1], [1, 1], [1, 2], [2, 2],
] as const
const middle = ([i, j]: readonly [number, number]) => ({ x: i * 4 + 2, z: j * 4 + 2 })
const BLOCK_MS = 1800
const STATE_MS = 5000

type Mate = MinimapView['mates'][number]
const mate = (i: number, j: number, state: Mate['state']): Mate => ({ pos: middle([i, j]), state })
const breakers = (thrown: number) =>
  [middle([0, 2]), middle([4, 3]), middle([2, 0])].map((pos, i) => ({ pos, thrown: i < thrown, seen: false }))

interface State {
  /** How many blocks of the walk are behind the player. */
  from: number
  view: Partial<HudView & MinimapView>
  exitOpen?: true
  begins?: true
  /** What moves, `t` being the seconds since the state began. */
  move?: (view: HudView, t: number) => void
  open?: 'map' | 'pause'
}

const three = () => [mate(0, 1, 'alive'), mate(1, 3, 'alive'), mate(0, 3, 'alive')]
const STATES: Record<string, () => State> = {
  1: () => ({ from: 1, view: { noise: 0, timeLeftS: 462, stamina: 1, breakers: breakers(0), mates: three().map((m, i) => ({ ...m, speaking: i === 0 })) }, begins: true }),
  2: () => ({
    from: 5, view: { noise: 14, escapes: 1, timeLeftS: 341, sprinting: true, breakers: breakers(1), mates: [mate(0, 3, 'alive'), mate(1, 3, 'out'), mate(4, 4, 'escaped')] },
    move: (v, t) => (v.stamina = Math.max(0.8 - t / 12, 0.3)),
  }),
  3: () => ({ from: 9, view: { noise: 6, escapes: 0, voice: 'muted', timeLeftS: 47, stamina: 0.18, breakers: breakers(2), mates: [mate(3, 3, 'alive'), mate(1, 3, 'out')] } }),
  4: () => ({ from: 9, view: { noise: 2, held: 'Asha', voice: 'off', timeLeftS: 188, stamina: 0.06, winded: true, breakers: breakers(1), mates: [mate(3, 3, 'alive')] } }),
  5: () => ({
    from: 2, view: { noise: 0, timeLeftS: 402, stamina: 1, breakers: breakers(0), mates: three() },
    move: (v, t) => (v.hold = Math.min(((t + 1.2) % 2.6) / 2, 59 / 60)),
  }),
  6: () => ({ from: 14, view: { noise: 30, voice: 'speaking', timeLeftS: 131, stamina: 0.7, breakers: breakers(3), mates: [mate(4, 1, 'alive'), mate(4, 4, 'escaped')] }, exitOpen: true }),
  7: () => ({ from: 4, view: { timeLeftS: 377, stamina: 0.9, needed: 2, breakers: breakers(1) } }),
  8: () => ({ from: 13, view: { timeLeftS: 240, stamina: 1, breakers: breakers(2), mates: [mate(3, 3, 'alive'), mate(1, 3, 'out')] }, open: 'map' }),
  9: () => ({ from: 9, view: { timeLeftS: 275, stamina: 1, breakers: breakers(1), mates: three() }, open: 'pause' }),
}

/** Where someone is who set off `blocks` ago, and which way they face. */
function walk(blocks: number, me: MinimapView['me']): void {
  const at = Math.min(blocks, WALK.length - 1.001)
  const [a, b] = [middle(WALK[Math.floor(at)]!), middle(WALK[Math.floor(at) + 1]!)]
  me.pos = { x: a.x + (b.x - a.x) * (at % 1), z: a.z + (b.z - a.z) * (at % 1) }
  const turn = Math.atan2(b.x - a.x, b.z - a.z) - me.yaw
  me.yaw += Math.atan2(Math.sin(turn), Math.cos(turn)) * 0.15
}

export function startHudDemo(app: HTMLElement, createInput: (canvas: HTMLElement) => InputSource): void {
  // About as bright as a floor in the torch's light, in the middle, and as black as the rest of the mall outside.
  const scene = document.createElement('div')
  scene.style.cssText = 'position:fixed;inset:0;background:radial-gradient(circle at 50% 60%,#4a4740,#15181a 35%,#05090a 65%)'
  app.replaceChildren(scene)
  const input = createInput(scene)
  if (input instanceof TouchInput) input.setInteractVisible(true)
  const hud = new PlayerHud(input)
  const screens = new Screens()
  hud.pause.onLeave = () => location.reload()

  const { view } = hud
  let state: State
  let since = 0
  let pinned = false

  const closeForm = () => document.querySelector<HTMLFormElement>('#name-form')?.requestSubmit()
  const enter = (key: string, now: number) => {
    since = now
    if (key === '0') {
      closeForm()
      hud.pause.close()
      void screens.askName('Player-042', 'Save', 'Others see it the next time you connect.')
      return
    }
    closeForm()
    state = STATES[key]!()
    hud.newMaze(MAZE)
    Object.assign(view, { needed: 3, hold: null, winded: false, sprinting: false, mates: [], voice: 'live', noise: 6, escapes: 2, held: null }, state.view)
    if (input instanceof TouchInput) input.setMic(view.voice === 'off' ? null : view.voice !== 'muted')
    for (let blocks = 0; blocks < state.from; blocks += 0.25) {
      walk(blocks, view.me)
      view.explored.see(view.me.pos, view.doors)
    }
    view.doors.exit = state.exitOpen ?? false
    if (state.exitOpen) hud.hud.exitOpened(now)
    hud.hud.roundStarted(state.begins ? now : -Infinity)
    hud.setLarge(state.open === 'map')
    if (state.open === 'pause') hud.pause.open()
    else hud.pause.close()
  }

  window.addEventListener('keydown', (e) => {
    if (!/^[0-9]$/.test(e.key) || e.target instanceof HTMLInputElement) return
    pinned = true
    enter(e.key, performance.now())
  })

  const asked = new URLSearchParams(location.search).get('state') ?? ''
  pinned = /^[0-9]$/.test(asked)
  let current = 1
  enter('1', performance.now())
  if (pinned) enter(asked, performance.now())

  const frame = (now: number) => {
    if (!pinned && now - since > STATE_MS) enter(String((current = (current % 9) + 1)), now)
    const t = Math.max(now - since, 0)
    walk(Math.min(state.from + t / BLOCK_MS, state.from + 3), view.me)
    state.move?.(view, t / 1000)
    view.now = now
    hud.update(true)
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}
