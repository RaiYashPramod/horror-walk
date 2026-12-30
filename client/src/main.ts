import { startOffline } from './game/offline'
import { startOnline } from './game/online'
import { DesktopInput } from './input/desktop'
import type { InputSource } from './input/source'
import { isTouchDevice, TouchInput } from './input/touch'
import { MallMap } from './sim/map'
import { showError } from './ui/overlay'

/** Touch controls on phones and tablets, keyboard and mouse otherwise. `?touch=1` forces the former. */
const picksTouch = (query: string): boolean =>
  new URLSearchParams(query).get('touch') === '1' ||
  isTouchDevice({
    maxTouchPoints: navigator.maxTouchPoints,
    coarse: window.matchMedia?.('(pointer: coarse)').matches ?? false,
  })

export const pickInput = (root: HTMLElement, canvas: HTMLElement, query: string): InputSource =>
  picksTouch(query) ? new TouchInput(root) : new DesktopInput(canvas)

/** The mazes that `?maze=` can choose from for a walk without a server. */
const sample11 = (): Promise<{ default: unknown }> => import('@shared/map/maze-11.json')
const SAMPLES = new Map([
  ['9', () => import('@shared/map/maze-9.json')],
  ['11', sample11],
  ['13', () => import('@shared/map/maze-13.json')],
])

/** For `?offline=1`. Fetched only then: a game with a server gets its mazes from there. */
export async function sampleMaze(query: string): Promise<MallMap> {
  const load = SAMPLES.get(new URLSearchParams(query).get('maze') ?? '') ?? sample11
  return MallMap.parse((await load()).default)
}

async function startGame(app: HTMLElement): Promise<void> {
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:block;touch-action:none'
  app.replaceChildren(canvas)
  const createInput = () => pickInput(app, canvas, location.search)
  // `?offline=1`: a walk through an empty maze, with the debug keys.
  if (new URLSearchParams(location.search).get('offline') === '1') {
    await startOffline({ map: await sampleMaze(location.search), canvas, createInput })
  } else await startOnline({ canvas, createInput, touch: picksTouch(location.search) })
}

export async function boot(app: HTMLElement, start: (app: HTMLElement) => Promise<void> | void = startGame): Promise<void> {
  try {
    await start(app)
  } catch (e) {
    showError(`Could not start the game.\n${message(e)}`)
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

// Absent under test, where `boot` is called directly.
const app = document.getElementById('app')
const asks = (demo: string) => new URLSearchParams(location.search).get(demo) === '1'
if (app && asks('startdemo')) {
  // `?startdemo=1`: every state of the start page, without a server.
  void import('./ui/startDemo').then(({ startStartDemo }) => startStartDemo(app, picksTouch(location.search)))
} else if (app && asks('huddemo')) {
  // `?huddemo=1`: every state of the HUD, with neither a server nor a mall.
  void import('./ui/hudDemo').then(({ startHudDemo }) => startHudDemo(app, (canvas) => pickInput(app, canvas, location.search)))
} else if (app) void boot(app)
