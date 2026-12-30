// @vitest-environment jsdom
// The multiplayer loop itself, with everything real but the picture, the network and the player's hands.
import maze11 from '@shared/map/maze-11.json'
import maze9 from '@shared/map/maze-9.json'
import { FogExp2, PerspectiveCamera, Scene } from 'three/webgpu'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CatchScene } from '../src/game/catchDriver'
import { startOnline } from '../src/game/online'
import { settings } from '../src/game/settings'
import { DesktopInput, DRAG_HINT } from '../src/input/desktop'
import type { InputSource } from '../src/input/source'
import { TouchInput } from '../src/input/touch'
import { ClockSync } from '../src/net/clock'
import { PF_ALIVE, PF_CAUGHT, PF_CONNECTED, PF_HELD, type ServerMsg } from '../src/net/codec'
import { Actors } from '../src/render/actors'
import { MallLights } from '../src/render/lights'
import { TIERS } from '../src/render/tiers'
import { World } from '../src/render/world'
import { MallMap } from '../src/sim/map'
import { mapParts, playerSnap, snapshot } from './fakeNet'
import { FakePointer, type LockMode } from './fakePointer'

const map = MallMap.parse(maze9)
const net = vi.hoisted(() => ({ link: null as any, frame: (_: number) => {}, ended: () => {}, assets: null as any }))

vi.mock('../src/net/socket', () => ({
  GameSocket: class {
    onMessage = () => {}
    onStatus = () => {}
    status = 'open'
    reconnect() {}
    closeReason = null
    clock = new ClockSync()
    send = vi.fn()
    close() {}
    reopen() {}
    constructor() {
      net.link = this
    }
  },
}))
vi.mock('../src/render/assets', async (real) => ({ ...(await real<object>()), loadAssets: () => net.assets }))
vi.mock('../src/render/renderer', async (real) => ({
  ...(await real<object>()),
  createRenderer: async () => {
    const scene = new Scene()
    scene.fog = new FogExp2(0, 0.06)
    return {
      scene, camera: new PerspectiveCamera(75, 16 / 9, 0.05, 200), lights: new MallLights(scene, TIERS.low), tier: 'low', focalPx: 500,
      fog: { update() {} }, post: { setThreat() {}, setDark() {}, lens: null, compile: async () => {} },
      start: (frame: (now: number) => void, ended: () => void) => ((net.frame = frame), (net.ended = ended)), stop() {}, dispose() {},
    }
  },
}))

const at = map.spawns[0]!
let tick: number
let game: { dispose(): void }
let sampled: number
/** What the game does when the player comes in. */
const entered: ((active: boolean) => void)[] = []
/** What the game does when the player asks for the menu. */
let askPause: () => void
const input = {
  sample: (seq: number, viewTick: number) => (sampled++, { seq, viewTick, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 }),
  look: { yaw: 0, pitch: 0 }, active: false, enterPrompt: '', face() {}, dispose() {}, standBack() {},
  onActiveChange: (cb: (active: boolean) => void) => void entered.push(cb),
  onPause: (cb: () => void) => (askPause = cb), onMap() {}, onUnpause() {}, setPaused() {}, setMapShown() {}, resume() {}, setStruggling() {}, onStruggle() {},
} as unknown as { -readonly [K in keyof InputSource]: InputSource[K] }

const tell = (m: ServerMsg) => net.link.onMessage(m)
const welcome = (from = 0) => tell({ t: 'welcome', ver: 2, playerId: 0, tick: from, tickHz: 30, snapHz: 15, phase: 2, seedLo: 1, flickerSeed: 5 })
const sendMap = (m: MallMap) => mapParts(m).forEach((data) => tell({ t: 'mapData', data }))
const snap = (flags = PF_ALIVE | PF_CONNECTED) =>
  tell({ t: 'snapshot', snap: snapshot((tick += 2), [playerSnap(0, at.x, at.z, { flags }), playerSnap(1, at.x + 3, at.z)], {
    entity: { state: 3, floor: 0, x: at.x + 1, z: at.z, yaw: 0, feeding: false },
  }) })
const frame = (ms = 16) => {
  vi.advanceTimersByTime(ms)
  net.frame(performance.now())
}

const startGame = async (createInput: () => InputSource) => {
  tick = 0
  game = await startOnline({ canvas: document.createElement('canvas'), createInput })
  welcome()
  sendMap(map)
  frame()
  // Long enough for the warning to have been read.
  for (let i = 0; i < 24; i++) {
    snap()
    frame()
  }
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'], now: 0 })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  localStorage.setItem('mall-name', 'ana')
  // As after a reload in the middle of the game, which asks nothing.
  sessionStorage.setItem('mall-playing', '1')
  sampled = 0
  input.active = false
  entered.length = 0
  await startGame(() => input)
  input.active = true
  for (const tellIt of entered) tellIt(true)
  frame()
})
afterEach(() => {
  game.dispose()
  vi.restoreAllMocks()
  vi.useRealTimers()
  document.body.replaceChildren()
})

describe('the loop while the player is being caught', () => {
  it('takes the controls, the hand, the torch and the entity away for the scene, and gives them back after', () => {
    const hands = vi.spyOn(Actors.prototype, 'setHands')
    const entity = vi.spyOn(Actors.prototype, 'setEntity')
    const torch = vi.spyOn(MallLights.prototype, 'aimFlashlight')
    const playing = vi.spyOn(CatchScene.prototype, 'active', 'get')
    frame()
    expect(hands.mock.lastCall![1]).toBe(true)
    expect([entity, torch].map((s) => s.mock.calls.length)).toEqual([1, 1])

    tell({ t: 'event', ev: { kind: 'caught', player: 0 } })
    for (const spy of [hands, entity, torch]) spy.mockClear()
    // The very frame that hears of it.
    frame()
    expect(playing.mock.results.at(-1)!.value).toBe(true)
    expect(hands.mock.lastCall![1]).toBe(false)
    const [before, sent] = [sampled, net.link.send.mock.calls.length]
    for (let ms = 0; ms < 2300; ms += 20) {
      if (ms % 60 === 0) snap(PF_CAUGHT | PF_CONNECTED)
      frame(20)
    }
    expect(sampled).toBe(before)
    expect(net.link.send.mock.calls.length).toBe(sent)
    expect(hands.mock.calls.every((c) => c[1] === false)).toBe(true)
    expect([entity, torch].map((s) => s.mock.calls.length)).toEqual([0, 0])
    expect(document.querySelector('.screen')).toBeNull()

    for (let i = 0; i < 15; i++) frame(20)
    expect(entity).toHaveBeenCalled()
    expect(torch).toHaveBeenCalled()
    // Only one is still inside to be watched, so there is nothing to say about others.
    expect(document.querySelector('.screen')).toBeNull()
    expect(document.getElementById('red-edge')).toBeNull()
  })

  // Neither would be over by its own time: it is 0.2 s old, and the frame takes 1.2 s.
  it.each([[true, 'a long frame', false], [false, 'as long out of sight', true]])('is still playing (%s) after %s', (still, _, away) => {
    tell({ t: 'event', ev: { kind: 'caught', player: 0 } })
    snap(PF_CAUGHT | PF_CONNECTED)
    for (let i = 0; i < 12; i++) frame()
    expect(document.getElementById('red-edge')).not.toBeNull()
    if (away) {
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      document.dispatchEvent(new Event('visibilitychange'))
      hidden.mockReturnValue(false)
    }
    frame(1200)
    expect(document.getElementById('red-edge') !== null).toBe(still)
  })
})

describe('the catch and the rest of the game', () => {
  const OUT = PF_CAUGHT | PF_CONNECTED
  const redEdge = () => document.getElementById('red-edge') !== null
  const black = () => Number(document.getElementById('black')!.style.opacity)
  const hudShows = () => ['hud-top', 'hud-stamina', 'hud-hold', 'hud-hint'].filter((id) => !document.getElementById(id)!.hidden)
  const mapShows = () => !document.getElementById('minimap')!.classList.contains('gone')
  let start: ReturnType<typeof vi.spyOn>
  let end: ReturnType<typeof vi.spyOn>
  /** Of the scenes that were started, which were the softer form. */
  const soft = () => start.mock.contexts.map((c: unknown) => (c as unknown as { soft: boolean }).soft)
  const catchMe = () => {
    tell({ t: 'event', ev: { kind: 'caught', player: 0 } })
    snap(OUT)
    frame()
  }
  const play = (ms: number, each = () => {}) => {
    for (let t = 0; t < ms; t += 20) {
      if (t % 60 === 0) snap(OUT)
      frame(20)
      each()
    }
  }
  beforeEach(() => {
    start = vi.spyOn(CatchScene.prototype, 'start')
    end = vi.spyOn(CatchScene.prototype, 'end')
    settings.reduceIntensity = false
  })
  afterEach(() => (settings.reduceIntensity = false))

  it('has the whole screen: no HUD and no map from its first frame, and the time again after', () => {
    frame()
    expect([hudShows(), mapShows()]).toEqual([['hud-top', 'hud-stamina'], true])
    expect(document.getElementById('hud-strip')!.childElementCount).toBe(1)
    catchMe()
    expect(document.getElementById('minimap')!.classList.contains('cut')).toBe(true)
    play(2300, () => {
      expect([hudShows(), mapShows()]).toEqual([[], false])
      expect(document.getElementById('hud-strip')!.childElementCount).toBe(0)
    })
    play(400)
    expect([redEdge(), hudShows(), mapShows()]).toEqual([false, ['hud-top'], false])
  })

  it('takes its softer form from the switch on the pause sheet, and the loop leaves its fade alone', () => {
    const levels: number[] = []
    askPause()
    const calm = [...document.querySelectorAll<HTMLInputElement>('#pause .switch-row input')].find((i) => !i.disabled)!
    calm.click()
    expect(settings.reduceIntensity).toBe(true)
    catchMe()
    levels.push(black())
    play(300, () => levels.push(black()))
    expect(soft()).toEqual([true])
    expect(levels[0]).toBeGreaterThan(0.5)
    expect(levels.some((v) => v > 0 && v < 0.9)).toBe(true)
    expect(levels.at(-1)).toBe(0)
    // Never back up: nothing else has its hands on it.
    for (let i = 1; i < levels.length; i++) expect(levels[i]!).toBeLessThanOrEqual(levels[i - 1]!)
  })

  it('goes on under the pause sheet, ends when it would have, and does not come again when that closes', () => {
    catchMe()
    play(600)
    const from = performance.now()
    askPause()
    frame()
    expect(document.getElementById('pause')!.classList.contains('open')).toBe(true)
    expect(redEdge()).toBe(true)
    let over = 0
    play(2400, () => (over ||= redEdge() ? 0 : performance.now() - from))
    expect(over).toBeGreaterThan(1700)
    expect(over).toBeLessThan(2000)
    document.querySelector<HTMLButtonElement>('#pause button')!.click()
    play(500)
    expect(document.getElementById('pause')!.classList.contains('open')).toBe(false)
    expect([start.mock.calls.length, redEdge()]).toEqual([1, false])
  })

  it('leaves nothing over the words when the player leaves in the middle of it', () => {
    catchMe()
    play(900)
    expect(document.getElementById('lens-blood')).not.toBeNull()
    askPause()
    const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('#pause button')].find((b) => b.textContent === text)!
    button('Leave game').click()
    button('Yes').click()
    expect([redEdge(), document.getElementById('lens-blood'), black()]).toEqual([false, null, 0])
    expect(document.querySelector('.screen')?.textContent).toContain('You left the game.')
    expect(start).toHaveBeenCalledOnce()
  })

  it('is over before a new maze is put up, leaves nothing in it, and plays again when one is caught there', () => {
    const install = vi.spyOn(World.prototype, 'install')
    const cast = vi.spyOn(Actors.prototype, 'stageCatches')
    catchMe()
    play(900)
    expect(redEdge()).toBe(true)
    end.mockClear()
    const next = MallMap.parse(maze11)
    sendMap(next)
    frame()
    expect(install).toHaveBeenCalledOnce()
    expect(end.mock.invocationCallOrder[0]!).toBeLessThan(install.mock.invocationCallOrder[0]!)
    expect([redEdge(), document.getElementById('lens-blood')]).toEqual([false, null])
    // Until the server has said where in it we are.
    expect(black()).toBe(1)
    expect(cast.mock.lastCall![0]).toEqual([])
    const fallen = (cast.mock.contexts.at(-1) as unknown as { fallen: { lying: boolean; torch: { group: { visible: boolean } } }[] }).fallen
    expect(fallen.some((f) => f.lying || f.torch.group.visible)).toBe(false)
    // Where there is room is asked of the maze we are in now.
    const blocked = cast.mock.lastCall![5]
    const differ = (m: MallMap) => m.spawns.concat(m.lights).map((p) => blocked({ x: p.x, z: -p.z }))
    expect(differ(next).some(Boolean)).toBe(false)
    expect(differ(map).some(Boolean)).toBe(true)

    for (let i = 0; i < 6; i++) {
      snap()
      frame()
    }
    expect([black(), start.mock.calls.length]).toEqual([0, 1])
    catchMe()
    expect([start.mock.calls.length, redEdge()]).toEqual([2, true])
  })
})

describe('the catch on a phone', () => {
  const OUT = PF_CAUGHT | PF_CONNECTED
  const pauseButton = () => document.querySelector<HTMLElement>('[data-role="pause"]')!
  const seen = (el: Element) => getComputedStyle(el).visibility
  const touch = (type: string, id: number, target: Element = document.querySelector('#touch-layer')!) =>
    target.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: 700, clientY: 200, bubbles: true }))
  const menu = () => document.querySelector('#pause')!.classList.contains('open')
  const play = (ms: number) => {
    for (let t = 0; t < ms; t += 20) {
      if (t % 60 === 0) snap(OUT)
      frame(20)
    }
  }

  beforeEach(async () => {
    game.dispose()
    const [w, h] = [800, 360]
    vi.stubGlobal('innerWidth', w)
    vi.stubGlobal('innerHeight', h)
    await startGame(() => new TouchInput(document.body))
    touch('pointerdown', 1)
    touch('pointerup', 1)
    frame()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('takes every button away for the scene, that of the menu too, and brings that back after', () => {
    expect(seen(pauseButton())).toBe('visible')
    // A thumb on its way to the menu when it happens.
    touch('pointerdown', 2, pauseButton())
    tell({ t: 'event', ev: { kind: 'caught', player: 0 } })
    snap(OUT)
    frame()
    expect(document.getElementById('red-edge')).not.toBeNull()
    for (const el of document.querySelectorAll('#touch-controls [data-role]')) expect(seen(el), el.outerHTML.slice(0, 40)).toBe('hidden')
    touch('pointerup', 2, pauseButton())
    expect(menu()).toBe(false)
    play(2300)
    expect(seen(pauseButton())).toBe('hidden')
    play(400)
    expect(document.getElementById('red-edge')).toBeNull()
    expect(seen(pauseButton())).toBe('visible')
    touch('pointerdown', 3, pauseButton())
    touch('pointerup', 3, pauseButton())
    expect(menu()).toBe(true)
  })

  it('brings it back when a new maze cuts the scene short', () => {
    tell({ t: 'event', ev: { kind: 'caught', player: 0 } })
    snap(OUT)
    frame()
    expect(seen(pauseButton())).toBe('hidden')
    sendMap(MallMap.parse(maze11))
    frame()
    expect(seen(pauseButton())).toBe('visible')
  })
})

describe('the lamps', () => {
  it.each([['at its end', 2600], ['cut short', 600]])('do not flicker for it during the scene, and do again %s', (_, ms) => {
    const update = vi.spyOn(MallLights.prototype, 'update')
    /** What the lamps are told is near, in the last frame. */
    const threat = () => update.mock.lastCall![2]
    frame()
    expect(threat()).not.toBeNull()
    tell({ t: 'event', ev: { kind: 'caught', player: 0 } })
    snap(PF_CAUGHT | PF_CONNECTED)
    frame()
    expect(threat()).toBeNull()
    const playing = () => document.getElementById('red-edge') !== null
    for (let t = 0; t < ms && playing(); t += 20) {
      if (t % 60 === 0) snap(PF_CAUGHT | PF_CONNECTED)
      frame(20)
      if (playing()) expect(threat()).toBeNull()
    }
    // A new connection: the scene is not shown any more.
    if (playing()) welcome(tick)
    snap(PF_CAUGHT | PF_CONNECTED)
    frame()
    expect(playing()).toBe(false)
    snap(PF_CAUGHT | PF_CONNECTED)
    frame()
    expect(threat()).not.toBeNull()
  })
})

describe('the lamps in a maze', () => {
  it('stay the server’s to light: a scene changes neither the stage nor the rooms with power', () => {
    const update = vi.spyOn(MallLights.prototype, 'update')
    const powered = vi.spyOn(MallLights.prototype, 'setPowered')
    const told = (flags: number) => tell({ t: 'snapshot', snap: snapshot((tick += 2), [playerSnap(0, at.x, at.z, { flags })], {
      breakers: 0b010, lightStage: 1, entity: { state: 3, floor: 0, x: at.x + 1, z: at.z, yaw: 0, feeding: false },
    }) })
    told(PF_ALIVE | PF_CONNECTED)
    frame()
    expect(powered.mock.calls).toEqual([[0b010]])
    tell({ t: 'event', ev: { kind: 'caught', player: 0 } })
    for (let t = 0; t < 1000; t += 20) {
      told(PF_CAUGHT | PF_CONNECTED)
      frame(20)
      expect(update.mock.lastCall!.slice(2, 4)).toEqual([null, 1])
    }
    expect(powered).toHaveBeenCalledOnce()
  })
})

describe('the loop for somebody who only watches', () => {
  const OUT = PF_CAUGHT | PF_CONNECTED
  const IN = PF_ALIVE | PF_CONNECTED
  /** Me out since before I looked, and two others 6 m apart. */
  const round = (one = IN, two = IN) =>
    tell({ t: 'snapshot', snap: snapshot((tick += 2), [
      playerSnap(0, at.x, at.z, { flags: OUT }), playerSnap(1, at.x + 2, at.z, { flags: one }), playerSnap(2, at.x + 2, at.z + 6, { flags: two }),
    ], { entity: { state: 3, floor: 0, x: at.x + 3, z: at.z, yaw: 0, feeding: false } }) })
  let scene: ReturnType<typeof vi.spyOn>
  let sound: ReturnType<typeof vi.spyOn>
  let camera: () => { x: number; z: number }

  beforeEach(() => {
    scene = vi.spyOn(CatchScene.prototype, 'start')
    const hands = vi.spyOn(Actors.prototype, 'setHands')
    sound = vi.spyOn(Actors.prototype, 'stageCatches')
    camera = () => (hands.mock.lastCall![0] as PerspectiveCamera).position
    // Welcomed again, so that being out is nothing new.
    welcome()
    for (let i = 0; i < 12; i++) {
      round()
      frame()
    }
  })
  const catches = () => sound.mock.lastCall![0] as { player: number; own: boolean }[]
  const play = (ms: number, one = OUT) => {
    for (let t = 0; t < ms; t += 20) {
      if (t % 60 === 0) round(one)
      frame(20)
    }
  }

  it('has whoever is watched caught before one’s own eyes, and then goes on to the next', () => {
    expect(camera().x).toBeCloseTo(at.x + 2, 1)
    expect(camera().z).toBeCloseTo(-at.z, 1)
    tell({ t: 'event', ev: { kind: 'caught', player: 1 } })
    round(OUT)
    frame()
    expect(scene).toHaveBeenCalledOnce()
    expect(catches()).toMatchObject([{ player: 1, own: true }])
    play(2300)
    expect(document.getElementById('red-edge')).not.toBeNull()
    play(400)
    expect(document.getElementById('red-edge')).toBeNull()
    // Nobody is left to turn to.
    expect(document.querySelector('.screen')).toBeNull()
    expect(camera().z).toBeCloseTo(-(at.z + 6), 1)
    expect(scene).toHaveBeenCalledOnce()
  })

  it('sees it from outside through anybody else', () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE' }))
    play(100, IN)
    expect(camera().z).toBeCloseTo(-(at.z + 6), 1)
    tell({ t: 'event', ev: { kind: 'caught', player: 1 } })
    round(OUT)
    frame()
    expect(catches()).toMatchObject([{ player: 1, own: false }])
    play(600)
    expect(scene).not.toHaveBeenCalled()
    expect(document.getElementById('red-edge')).toBeNull()
    expect(camera().z).toBeCloseTo(-(at.z + 6), 1)
  })
})

describe.each([['at a desk', false], ['on a phone', true]])('somebody who joins a round and has not entered, %s', (_, phone) => {
  const IN = PF_ALIVE | PF_CONNECTED
  const OUT = PF_CAUGHT | PF_CONNECTED
  let scene: ReturnType<typeof vi.spyOn>
  let staged: ReturnType<typeof vi.spyOn>
  let camera: () => { x: number; y: number; z: number }
  /** Me watching, and players 1 to 3. */
  const round = (...flags: number[]) =>
    tell({ t: 'snapshot', snap: snapshot((tick += 2), [
      playerSnap(0, at.x, at.z, { flags: PF_CONNECTED }),
      ...flags.map((f, i) => playerSnap(i + 1, at.x + 2, at.z + 3 * i, { flags: f })),
    ], { entity: { state: 3, floor: 0, x: at.x + 3, z: at.z + 1, yaw: 0, feeding: false } }) })
  const play = (ms: number, ...flags: number[]) => {
    for (let t = 0; t < ms; t += 20) {
      if (t % 60 === 0) round(...flags)
      frame(20)
    }
  }
  const veil = () => document.getElementById('enter-prompt')
  const enter = () => {
    if (!phone) return document.querySelector<HTMLElement>('#desk')!.click()
    for (const type of ['pointerdown', 'pointerup']) {
      document.querySelector('#touch-layer')!.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: 400, clientY: 200, bubbles: true }))
    }
  }
  const lockTo = (target: Element | null) => {
    Object.defineProperty(document, 'pointerLockElement', { value: target, configurable: true })
    document.dispatchEvent(new Event('pointerlockchange'))
  }

  beforeEach(async () => {
    game.dispose()
    vi.stubGlobal('innerWidth', 844)
    vi.stubGlobal('innerHeight', 390)
    const desk = document.body.appendChild(document.createElement('div'))
    desk.id = 'desk'
    desk.requestPointerLock = vi.fn(async () => lockTo(desk))
    document.exitPointerLock = vi.fn(() => lockTo(null))
    scene = vi.spyOn(CatchScene.prototype, 'start')
    staged = vi.spyOn(Actors.prototype, 'stageCatches')
    const hands = vi.spyOn(Actors.prototype, 'setHands')
    camera = () => (hands.mock.lastCall![0] as PerspectiveCamera).position
    tick = 0
    game = await startOnline({ canvas: document.createElement('canvas'), createInput: () => (phone ? new TouchInput(document.body) : new DesktopInput(desk)) })
    welcome()
    sendMap(map)
    frame()
    play(400, IN, IN, IN)
  })
  afterEach(() => {
    lockTo(null)
    vi.unstubAllGlobals()
  })

  const warnedStill = () => {
    expect(veil()!.textContent).toContain('Contains flashing lights, loud sounds and blood.')
    expect(veil()!.querySelector('input[role="switch"]')).not.toBeNull()
  }
  const catchThem = (player: number, ...flags: number[]) => {
    tell({ t: 'event', ev: { kind: 'caught', player } })
    round(...flags)
    frame()
  }

  it('is warned, told why there is nothing to do, and looks on from where nobody is', () => {
    warnedStill()
    expect(document.querySelector('.screen')!.textContent).toBe('Round in progress — you’ll join the next one')
    for (const id of [0, 1, 2]) expect(Math.hypot(camera().x - (at.x + 2), camera().z + at.z + 3 * id)).toBeGreaterThan(0.5)
    expect(camera().y).toBeGreaterThan(2)
  })

  it('is shown nothing of a catch and keeps the warning; once in, sees the next one and not that one', () => {
    catchThem(1, OUT, IN, IN)
    for (let i = 0; i < 160; i++) {
      warnedStill()
      play(20, OUT, IN, IN)
      expect(document.getElementById('red-edge')).toBeNull()
      expect(staged.mock.lastCall![0]).toEqual([])
    }
    expect(scene).not.toHaveBeenCalled()
    enter()
    play(400, OUT, IN, IN)
    expect(veil()).toBeNull()
    expect(scene).not.toHaveBeenCalled()
    // Now in the eyes of player 2.
    expect(camera().z).toBeCloseTo(-(at.z + 3), 1)
    catchThem(2, OUT, OUT, IN)
    expect(scene).toHaveBeenCalledOnce()
    expect(document.getElementById('red-edge')).not.toBeNull()
    expect(staged.mock.lastCall![0]).toMatchObject([{ player: 2, own: true }])
  })
})

describe.each([['at a desk', false], ['on a phone', true]])('entering before there was a warning to read, %s', (_, phone) => {
  const RESULTS = 3
  let scene: ReturnType<typeof vi.spyOn>
  const veil = () => document.getElementById('enter-prompt')
  const lockTo = (target: Element | null) => {
    Object.defineProperty(document, 'pointerLockElement', { value: target, configurable: true })
    document.dispatchEvent(new Event('pointerlockchange'))
  }
  const enter = () => {
    if (!phone) return document.querySelector<HTMLElement>('#desk')!.click()
    for (const type of ['pointerdown', 'pointerup']) {
      document.querySelector('#touch-layer')!.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: 400, clientY: 200, bubbles: true }))
    }
  }
  const catchMe = () => {
    tell({ t: 'event', ev: { kind: 'caught', player: 0 } })
    snap(PF_CAUGHT | PF_CONNECTED)
    frame()
  }
  const play = (ms: number, phase = 2) => {
    for (let t = 0; t < ms; t += 20) {
      tell({ t: 'snapshot', snap: snapshot((tick += 2), [playerSnap(0, at.x, at.z, { flags: phase === 2 ? PF_ALIVE | PF_CONNECTED : PF_CONNECTED })], { phase }) })
      frame(20)
    }
  }

  beforeEach(async () => {
    game.dispose()
    vi.stubGlobal('innerWidth', 844)
    vi.stubGlobal('innerHeight', 390)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const desk = document.body.appendChild(document.createElement('div'))
    desk.id = 'desk'
    desk.requestPointerLock = vi.fn(async () => lockTo(desk))
    document.exitPointerLock = vi.fn(() => lockTo(null))
    scene = vi.spyOn(CatchScene.prototype, 'start')
    tick = 0
    game = await startOnline({ canvas: document.createElement('canvas'), createInput: () => (phone ? new TouchInput(document.body) : new DesktopInput(desk)) })
  })
  afterEach(() => {
    lockTo(null)
    vi.unstubAllGlobals()
  })

  const stillToBeWarned = () => {
    play(400)
    expect(veil()!.textContent).toContain('Contains flashing lights, loud sounds and blood.')
    expect(document.getElementById('pause')!.classList.contains('open')).toBe(false)
    catchMe()
    expect(scene).not.toHaveBeenCalled()
  }

  it('does not count while connecting', () => {
    frame()
    enter()
    frame()
    welcome()
    sendMap(map)
    stillToBeWarned()
  })

  it('does not count while waiting for the maze', () => {
    welcome()
    frame()
    enter()
    frame()
    sendMap(map)
    stillToBeWarned()
  })

  it('does not count over the results', () => {
    welcome()
    sendMap(map)
    play(400, RESULTS)
    expect(veil()).toBeNull()
    enter()
    play(100, RESULTS)
    stillToBeWarned()
  })

  it('does not count in the instant in which the warning comes up, but does once it could be read', () => {
    welcome()
    sendMap(map)
    play(40)
    expect(veil()).not.toBeNull()
    enter()
    play(400)
    expect(veil()).not.toBeNull()
    enter()
    play(40)
    expect(veil()).toBeNull()
    catchMe()
    expect(scene).toHaveBeenCalledOnce()
  })
})

describe('the start page', () => {
  const veil = () => document.getElementById('enter-prompt')
  const page = () => document.getElementById('start')
  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  /** As in a new tab, up to the page. What it returns presses Play after so long. */
  const visit = async () => {
    game.dispose()
    sessionStorage.removeItem('mall-playing')
    input.active = false
    entered.length = 0
    tick = 0
    net.link = null
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ phase: 'round', players: 1, seats: 4, free: 3, joinable: true }) })))
    const starting = startOnline({ canvas: document.createElement('canvas'), createInput: () => input })
    await settle()
    return async (ms: number) => {
      vi.advanceTimersByTime(ms)
      document.querySelector('#start form')!.dispatchEvent(new Event('submit', { cancelable: true }))
      game = await starting
    }
  }
  const comeIn = () => {
    welcome()
    sendMap(map)
    frame()
    snap()
    frame()
  }
  const enter = () => {
    input.active = true
    for (const tellIt of entered) tellIt(true)
    frame()
  }
  afterEach(() => vi.unstubAllGlobals())

  it('comes first for whoever is new to this tab, known name or not, and joins nothing before Play', async () => {
    const play = await visit()
    expect(page()!.querySelector('input')!.value).toBe('ana')
    expect(page()!.querySelector('.status')!.textContent).toBe('Round in progress: 1 playing. New players can still join.')
    expect([net.link, veil()]).toEqual([null, null])
    await play(1000)
    expect(page()).toBeNull()
    expect(document.querySelector('.screen')!.textContent).toContain('Connecting…')
    expect(net.link).not.toBeNull()
  })

  it('leaves the veil only the click, which counts as ever once that could be read', async () => {
    const scene = vi.spyOn(CatchScene.prototype, 'start')
    const catchMe = () => {
      tell({ t: 'event', ev: { kind: 'caught', player: 0 } })
      snap(PF_CAUGHT | PF_CONNECTED)
      frame()
    }
    const play = await visit()
    await play(1000)
    comeIn()
    expect(veil()).not.toBeNull()
    expect(veil()!.querySelector('input')).toBeNull()
    expect(veil()!.textContent).not.toContain('Contains')
    // Not entered yet, so shown nothing.
    catchMe()
    expect(scene).not.toHaveBeenCalled()
  })

  it('has the veil warn whoever was through too soon to have read it', async () => {
    const play = await visit()
    await play(100)
    comeIn()
    expect(veil()!.textContent).toContain('Contains flashing lights, loud sounds and blood.')
  })

  it('stays away on a reload in the middle of the game, and is back once they have left', async () => {
    const play = await visit()
    await play(1000)
    expect(sessionStorage.getItem('mall-playing')).toBeNull()
    comeIn()
    enter()
    expect(sessionStorage.getItem('mall-playing')).toBe('1')
    askPause()
    const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('#pause button')].find((b) => b.textContent === text)!
    button('Leave game').click()
    button('Yes').click()
    expect(sessionStorage.getItem('mall-playing')).toBeNull()
  })

  it('asks for the microphone with the click on Play, and not if voice is off', async () => {
    const getUserMedia = vi.fn(() => new Promise(() => {}))
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true })
    try {
      let play = await visit()
      expect(getUserMedia).not.toHaveBeenCalled()
      await play(1000)
      expect(getUserMedia).toHaveBeenCalledOnce()
      play = await visit()
      document.querySelector<HTMLInputElement>('#start .voice-row input')!.click()
      await play(1000)
      comeIn()
      enter()
      expect(getUserMedia).toHaveBeenCalledOnce()
    } finally {
      settings.mic = true
      Reflect.deleteProperty(navigator, 'mediaDevices')
    }
  })
})

describe('what ends the game in this tab, or its picture', () => {
  it('leaves the server when the picture is lost for good, and takes the HUD away', () => {
    const close = vi.spyOn(net.link, 'close')
    net.ended()
    expect(close).toHaveBeenCalledOnce()
    for (const id of ['hud-top', 'hud-stamina', 'hud-hold', 'hud-line']) expect(document.getElementById(id)!.hidden).toBe(true)
    expect(document.getElementById('minimap')!.classList.contains('gone')).toBe(true)
    expect(document.getElementById('enter-prompt')).toBeNull()
  })

  it('offers to take the session back from another tab, by loading the page anew', async () => {
    game.dispose()
    const reload = vi.fn()
    input.active = false
    game = await startOnline({ canvas: document.createElement('canvas'), createInput: () => input, reload })
    welcome()
    sendMap(map)
    frame()
    const close = vi.spyOn(net.link, 'close')
    Object.assign(net.link, { status: 'closed', closeReason: 'takenOver' })
    net.link.onStatus('closed')
    frame()
    expect(close).toHaveBeenCalled()
    expect(document.querySelector('.screen')!.textContent).toContain('Playing in another tab')
    // Not by itself, and not by a key meant for the other tab.
    vi.advanceTimersByTime(60_000)
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }))
    expect(reload).not.toHaveBeenCalled()
    document.querySelector<HTMLElement>('.screen button')!.click()
    expect(reload).toHaveBeenCalledOnce()
  })
})

describe('the start of a round', () => {
  const inPhase = (phase: number) => {
    tell({ t: 'snapshot', snap: snapshot((tick += 2), [playerSnap(0, at.x, at.z, { flags: (phase === 2 ? PF_ALIVE : 0) | PF_CONNECTED })], { phase, needed: 3, doors: { gate: phase === 2, exit: false } }) })
    frame()
  }
  const line = () => (document.getElementById('hud-line')!.hidden ? null : document.getElementById('hud-line')!.textContent)

  it('says what there is to do as the shutter opens, but not to whoever comes back in the middle', () => {
    welcome()
    inPhase(2)
    expect(line()).toBeNull()
    for (const phase of [3, 0, 1]) inPhase(phase)
    expect(line()).toBeNull()
    inPhase(2)
    expect(line()).toBe('Find the breakers. Power the exit.')
    // Not over the catch scene.
    tell({ t: 'event', ev: { kind: 'caught', player: 0 } })
    snap(PF_CAUGHT | PF_CONNECTED)
    frame()
    expect(line()).toBeNull()
  })

  it('takes the form for another name away, and has what was typed in it again next time', async () => {
    inPhase(0)
    const rename = () => [...document.querySelectorAll<HTMLButtonElement>('.screen button')].find((b) => b.textContent === 'Change name')!.click()
    const field = () => document.querySelector<HTMLInputElement>('#name-form > input')
    rename()
    expect(field()!.value).toBe('ana')
    field()!.value = 'anan'
    inPhase(0)
    expect(field()).not.toBeNull()
    inPhase(1)
    expect(field()).toBeNull()
    await Promise.resolve()
    expect(localStorage.getItem('mall-name')).toBe('ana')
    inPhase(0)
    rename()
    expect(field()!.value).toBe('anan')
    document.querySelector('#name-form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await Promise.resolve()
    expect(localStorage.getItem('mall-name')).toBe('anan')
  })
})

describe('art that did not come in time', () => {
  it('is asked for again with every new maze, and put to use when it comes', async () => {
    game.dispose()
    const lib = { failed: ['kit', 'characters'], retry: vi.fn(async () => ['kit', 'characters']), dispose() {} }
    net.assets = Promise.resolve(lib)
    const maze = vi.spyOn(World.prototype, 'adopt').mockImplementation(() => {})
    const figures = vi.spyOn(Actors.prototype, 'adopt').mockImplementation(() => {})
    try {
      input.active = false
      await startGame(() => input)
      expect(lib.retry).toHaveBeenCalledTimes(1)
      sendMap(MallMap.parse(maze11))
      frame()
      expect(lib.retry).toHaveBeenCalledTimes(2)
      for (let i = 0; i < 10; i++) frame()
      expect(lib.retry).toHaveBeenCalledTimes(2)
      await Promise.resolve()
      frame()
      expect(maze).toHaveBeenLastCalledWith(lib)
      expect(figures).toHaveBeenLastCalledWith(lib)
    } finally {
      net.assets = null
    }
  })
})

it('has a scene leave the prompt that was up when it began', async () => {
  game.dispose()
  const desk = document.body.appendChild(document.createElement('div'))
  const lockTo = (target: Element | null) => {
    Object.defineProperty(document, 'pointerLockElement', { value: target, configurable: true })
    document.dispatchEvent(new Event('pointerlockchange'))
  }
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  document.exitPointerLock = vi.fn(() => lockTo(null))
  await startGame(() => new DesktopInput(desk))
  lockTo(desk)
  frame()
  expect(document.getElementById('enter-prompt')).toBeNull()
  // To another window and back, without a click.
  lockTo(null)
  frame()
  expect(document.getElementById('enter-prompt')).not.toBeNull()
  tell({ t: 'event', ev: { kind: 'caught', player: 0 } })
  snap(PF_CAUGHT | PF_CONNECTED)
  frame()
  expect(document.getElementById('red-edge')).not.toBeNull()
  expect(document.getElementById('enter-prompt')).not.toBeNull()
})

it('keeps the first click for the question about the microphone, and locks the pointer on the next', async () => {
  game.dispose()
  const desk = document.body.appendChild(document.createElement('canvas'))
  desk.requestPointerLock = vi.fn(async () => {})
  const getUserMedia = vi.fn(() => new Promise(() => {}))
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true })
  try {
    await startGame(() => new DesktopInput(desk))
    desk.click()
    expect([getUserMedia.mock.calls.length, vi.mocked(desk.requestPointerLock).mock.calls.length]).toEqual([1, 0])
    frame(600)
    // Still told what to do.
    expect(document.getElementById('enter-prompt')!.textContent).toContain('Click to enter')
    desk.click()
    expect([getUserMedia.mock.calls.length, vi.mocked(desk.requestPointerLock).mock.calls.length]).toEqual([1, 1])
  } finally {
    Reflect.deleteProperty(navigator, 'mediaDevices')
  }
})

describe('being held', () => {
  const IN = PF_ALIVE | PF_CONNECTED
  const HELD = IN | PF_HELD
  const shows = (id: string) => !document.getElementById(id)!.hidden
  const line = () => (shows('hud-line') ? document.getElementById('hud-line')!.textContent : null)
  /** One snapshot of me, player 1 and it, which holds whoever is held. */
  const told = (me: number, one = IN, struggle = 0.5) => tell({ t: 'snapshot', snap: snapshot((tick += 2), [
    playerSnap(0, at.x, at.z, { flags: me, grabs: me & PF_HELD ? 1 : 0, struggle, struggleLeft: 0.75 }),
    playerSnap(1, at.x + 3, at.z, { flags: one, grabs: 1, struggle, struggleLeft: 0.75 }),
  ], { entity: { state: (me | one) & PF_HELD ? 7 : 8, floor: 0, x: at.x + 1, z: at.z, yaw: 0, feeding: false } }) })
  const play = (ms: number, me: number, one = IN) => {
    for (let t = 0; t < ms; t += 20) {
      if (t % 60 === 0) told(me, one)
      frame(20)
    }
  }
  const spies = () => ({
    hold: vi.spyOn(CatchScene.prototype, 'hold'), letGo: vi.spyOn(CatchScene.prototype, 'letGo'), start: vi.spyOn(CatchScene.prototype, 'start'),
    struggling: vi.spyOn(input, 'setStruggling'), face: vi.spyOn(input, 'face'),
  })

  beforeEach(() => {
    tell({ t: 'roster', players: [{ id: 0, name: 'ana' }, { id: 1, name: 'Asha' }] })
    told(IN)
    frame()
  })

  it('shows its face and what to hammer on in place of the HUD, goes on sending inputs, and gives it all back', () => {
    const { hold, struggling, face } = spies()
    const sent = () => net.link.send.mock.calls.filter(([m]: [{ t: string }]) => m.t === 'input').length
    play(60, HELD)
    expect(hold).toHaveBeenCalledOnce()
    expect(struggling.mock.calls).toEqual([[true]])
    // Turned to it: it is at +x.
    expect(face.mock.lastCall![0]).toBeCloseTo(16384, -2)
    expect(['struggle', 'hud-top', 'hud-stamina', 'hud-noise'].map(shows)).toEqual([true, false, false, false])
    expect(document.getElementById('minimap')!.classList.contains('gone')).toBe(true)
    expect(document.getElementById('struggle-progress')!.getAttribute('stroke-dashoffset')).toBe('50')
    const before = sent()
    play(1000, HELD)
    expect(sent() - before).toBeGreaterThan(25)
    expect(hold).toHaveBeenCalledOnce()
    play(60, IN)
    expect(struggling.mock.lastCall).toEqual([false])
    expect(['struggle', 'hud-top', 'hud-stamina', 'hud-noise'].map(shows)).toEqual([false, true, true, true])
    expect(document.getElementById('red-edge')).toBeNull()
  })

  it('goes over into the catch when that is how it ends', () => {
    const { start, struggling } = spies()
    play(500, HELD)
    tell({ t: 'event', ev: { kind: 'caught', player: 0 } })
    frame()
    expect(start).toHaveBeenCalledOnce()
    expect(struggling.mock.lastCall).toEqual([false])
    expect(shows('struggle')).toBe(false)
    play(2700, PF_CAUGHT | PF_CONNECTED)
    expect(document.getElementById('red-edge')).toBeNull()
  })

  it('closes the menu, and is over with a new connection', () => {
    askPause()
    const { struggling } = spies()
    play(60, HELD)
    expect(document.getElementById('pause')!.classList.contains('open')).toBe(false)
    welcome(tick)
    frame()
    expect(struggling.mock.lastCall).toEqual([false])
    expect(shows('struggle')).toBe(false)
  })

  it('of somebody else is said by name, for as long as it lasts, and is not one’s own scene', () => {
    const { hold } = spies()
    play(200, IN, HELD)
    expect([line(), shows('struggle'), shows('hud-stamina')]).toEqual(['Asha is held', false, true])
    play(60, IN, IN)
    expect(line()).toBeNull()
    expect(hold).not.toHaveBeenCalled()
  })

  it('is seen through the eyes of whoever a spectator watches, and named', () => {
    welcome(tick)
    play(200, PF_CAUGHT | PF_CONNECTED, IN)
    const { hold, struggling } = spies()
    play(200, PF_CAUGHT | PF_CONNECTED, HELD)
    expect(hold).toHaveBeenCalledOnce()
    expect(struggling).not.toHaveBeenCalled()
    expect([line(), shows('struggle')]).toEqual(['Asha is held', false])
    play(60, PF_CAUGHT | PF_CONNECTED, IN)
    expect(document.getElementById('red-edge')).toBeNull()
  })

  it('leaves the marks for the escapes there still are', () => {
    const left = () => [...document.getElementById('hud-escapes')!.children].filter((m) => m.className === 'left').length
    expect(left()).toBe(2)
    tell({ t: 'snapshot', snap: snapshot((tick += 2), [playerSnap(0, at.x, at.z, { grabs: 1 })]) })
    frame()
    expect(left()).toBe(1)
  })
})

it('shows a breaker thrown by oneself on the noise meter, and not one by somebody else', () => {
  const metres = () => document.getElementById('hud-metres')!.textContent
  frame()
  expect(metres()).toBe('0 m')
  tell({ t: 'event', ev: { kind: 'breakerThrown', breaker: 0, player: 1 } })
  frame(120)
  expect(metres()).toBe('0 m')
  tell({ t: 'event', ev: { kind: 'breakerThrown', breaker: 1, player: 0 } })
  frame(120)
  expect(metres()).toBe('30 m')
  for (let i = 0; i < 12; i++) frame(100)
  expect(metres()).toBe('0 m')
})

describe('coming into a round that is on', () => {
  const line = () => (document.getElementById('hud-line')!.hidden ? null : document.getElementById('hud-line')!.textContent)
  const joined = (player: number) => tell({ t: 'event', ev: { kind: 'joined', player } })

  const shut = () => tell({ t: 'snapshot', snap: snapshot((tick += 2), [playerSnap(0, at.x, at.z), playerSnap(1, at.x + 3, at.z)], { doors: { gate: true, exit: false } }) })

  it('tells the others who has come', () => {
    tell({ t: 'roster', players: [{ id: 0, name: 'ana' }, { id: 1, name: 'Asha' }] })
    joined(1)
    snap()
    frame()
    expect(line()).toBe('Asha joined')
  })

  it('puts the newcomer in the maze, and tells them what is going on once they have clicked', async () => {
    game.dispose()
    entered.length = 0
    input.active = false
    tick = 0
    game = await startOnline({ canvas: document.createElement('canvas'), createInput: () => input })
    welcome()
    sendMap(map)
    joined(0)
    for (let i = 0; i < 24; i++) {
      shut()
      frame()
    }
    expect([line(), document.getElementById('hud-stamina')!.hidden, document.getElementById('enter-prompt') !== null]).toEqual([null, false, true])
    input.active = true
    for (const tellIt of entered) tellIt(true)
    shut()
    frame()
    expect(line()).toBe('Round in progress — find the others')
    for (let i = 0; i < 60; i++) {
      shut()
      frame(100)
    }
    expect(line()).toBe('Find the breakers. Power the exit.')
  })
})

it.each([['at a desk', false], ['on a phone', true]])('lets whoever is held before they have entered break free, in place of the warning, %s', async (_, phone) => {
  const HELD = PF_ALIVE | PF_CONNECTED | PF_HELD
  const veil = () => document.getElementById('enter-prompt') !== null
  const struggle = () => !document.getElementById('struggle')!.hidden
  game.dispose()
  vi.stubGlobal('innerWidth', 800)
  vi.stubGlobal('innerHeight', 360)
  try {
    const desk = document.body.appendChild(document.createElement('canvas'))
    await startGame(() => (phone ? new TouchInput(document.body) : new DesktopInput(desk)))
    let pressed = 0
    net.link.send.mockImplementation((m: { t: string; inp?: { buttons: number } }) => void (m.t === 'input' && m.inp!.buttons & 16 && pressed++))
    expect(veil()).toBe(true)
    snap(HELD)
    frame()
    snap(HELD)
    frame()
    expect([veil(), struggle()]).toEqual([false, true])
    for (let i = 0; i < 5; i++) {
      if (phone) document.querySelector('#touch-layer')!.dispatchEvent(new PointerEvent('pointerdown', { pointerId: i + 1, clientX: 400, clientY: 200, bubbles: true }))
      else window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
      for (let k = 0; k < 5; k++) {
        snap(HELD)
        frame(20)
      }
    }
    expect(pressed).toBe(5)
    for (let i = 0; i < 4; i++) {
      snap()
      frame(20)
    }
    // And then they are warned as ever.
    expect([veil(), struggle()]).toEqual([true, false])
  } finally {
    vi.unstubAllGlobals()
  }
})

it('opens no menu for an Esc in the middle of a struggle, and runs the time down without news', () => {
  const HELD = PF_ALIVE | PF_CONNECTED | PF_HELD
  const painted = () => document.getElementById('struggle-time')!.getAttribute('stroke-dasharray')!.split(' ').length
  const told = () => tell({ t: 'snapshot', snap: snapshot((tick += 2), [playerSnap(0, at.x, at.z, { flags: HELD, grabs: 1, struggleLeft: 1 })]) })
  told()
  frame()
  frame()
  const full = painted()
  askPause()
  expect(document.getElementById('pause')!.classList.contains('open')).toBe(false)
  for (let i = 0; i < 20; i++) frame(100)
  expect(painted()).toBeLessThan(0.65 * full)
  expect(painted()).toBeGreaterThan(0.35 * full)
})

describe('a player at a desk', () => {
  let desk: HTMLElement
  let hands: DesktopInput
  let pointer: FakePointer
  const veil = () => document.getElementById('enter-prompt')?.textContent ?? null
  const menu = () => document.getElementById('pause')!.classList.contains('open')
  const resume = () => document.querySelector<HTMLButtonElement>('#pause button')!.click()
  const inTheLobby = () =>
    tell({ t: 'snapshot', snap: snapshot((tick += 2), [playerSnap(0, at.x, at.z, { flags: PF_CONNECTED })], { phase: 0 }) })
  /** As the player lives it: at 50 Hz, with whatever the browser has promised coming true in between. */
  const wait = async (ms: number) => {
    for (let t = 0; t < ms; t += 20) {
      if (t % 60 === 0) inTheLobby()
      frame(20)
      for (let i = 0; i < 4; i++) await Promise.resolve()
      // What must hold after every single frame.
      frame(0)
      if (!menu() && !document.getElementById('name-form')) expect([hands.active, veil() !== null], `after ${t} ms`).toContain(true)
    }
  }
  const walks = () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }))
    const { mz } = hands.sample(1)
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }))
    return mz > 0
  }
  const visit = async (mode: LockMode) => {
    game.dispose()
    desk = document.body.appendChild(document.createElement('canvas'))
    pointer = new FakePointer(desk, mode)
    tick = 0
    game = await startOnline({ canvas: document.createElement('canvas'), createInput: () => (hands = new DesktopInput(desk)) })
    welcome()
    sendMap(map)
    await wait(500)
    expect(veil()).toContain('Click to enter')
  }
  afterEach(() => {
    pointer.dispose()
    Reflect.deleteProperty(navigator, 'mediaDevices')
    Reflect.deleteProperty(navigator, 'permissions')
  })

  const MODES: LockMode[] = [
    'grants', 'missing', 'throws', 'silent', 'hangs', 'errorEvent', 'changeOnly', 'releases', 'blurs',
    'NotSupportedError', 'SecurityError', 'NotAllowedError', 'WrongDocumentError',
  ]
  it.each(MODES)('is in half a second after the click, where the pointer: %s', async (mode) => {
    await visit(mode)
    desk.click()
    await wait(500)
    expect({ walks: walks(), menu: menu(), veil: veil() }).toEqual({ walks: true, menu: false, veil: null })
  })

  it.each(MODES)('is back half a second after Resume, where the pointer: %s', async (mode) => {
    await visit(mode)
    pointer.esc()
    await wait(2000)
    expect(menu()).toBe(true)
    resume()
    await wait(500)
    // Whoever has not been warned yet has that to click away.
    if (veil()) desk.click()
    await wait(500)
    const hint = document.getElementById('hud-controls')!
    expect(hint.hidden ? null : hint.textContent).toBe(mode === 'grants' ? null : DRAG_HINT)
    expect({ walks: walks(), menu: menu(), veil: veil() }).toEqual({ walks: true, menu: false, veil: null })
    pointer.esc()
    await wait(2000)
    expect({ walks: walks(), menu: menu() }).toEqual({ walks: false, menu: true })
    resume()
    await wait(500)
    expect({ walks: walks(), menu: menu(), veil: veil() }).toEqual({ walks: true, menu: false, veil: null })
  })

  it('is told to click where Resume comes too soon after Esc, and then is in, with the pointer', async () => {
    await visit('grants')
    desk.click()
    await wait(1000)
    pointer.esc()
    await wait(400)
    resume()
    await wait(200)
    expect([pointer.locked, menu(), veil()]).toEqual([false, false, expect.stringContaining('Click to enter')])
    await wait(1000)
    desk.click()
    await wait(100)
    expect([pointer.locked, walks(), veil()]).toEqual([true, true, null])
  })

  it('is not kept out by a question about the microphone that nobody answers', async () => {
    const getUserMedia = vi.fn(() => new Promise(() => {}))
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true })
    Object.defineProperty(navigator, 'permissions', { value: { query: () => new Promise(() => {}) }, configurable: true })
    await visit('grants')
    // The first is spent on the question; the second is not, however quick.
    desk.click()
    await wait(100)
    desk.click()
    await wait(100)
    expect([walks(), veil(), getUserMedia.mock.calls.length]).toEqual([true, null, 1])
    expect(document.getElementById('hud-voice')!.textContent).toBe('Mic off')
  })

  it('shows how the controls stand only if the address asks for it', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    await visit('SecurityError')
    expect(document.getElementById('input-debug')).toBeNull()
    history.replaceState(null, '', '?inputdebug=1')
    try {
      await visit('SecurityError')
      desk.click()
      await wait(100)
      const text = document.getElementById('input-debug')!.textContent
      for (const part of ['free pointer: yes', 'last lock error: SecurityError', 'mic permission: no microphone here']) expect(text).toContain(part)
    } finally {
      history.replaceState(null, '', '/')
    }
  })

  it('is in again after another name, and nothing keeps the click', async () => {
    await visit('missing')
    desk.click()
    await wait(100)
    const rename = [...document.querySelectorAll<HTMLButtonElement>('.screen button')].find((b) => b.textContent === 'Change name')!
    rename.click()
    expect(walks()).toBe(false)
    document.querySelector('#name-form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await wait(100)
    expect([walks(), veil()]).toEqual([true, null])
  })
})
