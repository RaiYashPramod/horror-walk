// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { settings } from '../src/game/settings'
import { formatTime, Hud, type HudView } from '../src/ui/hud'
import { BLOOD } from '../src/ui/theme'

let hud: Hud
let view: HudView
const get = (id: string) => document.getElementById(id) as HTMLElement
const hidden = (id: string) => get(id).hidden
const show = (part: Partial<HudView> = {}) => hud.update(Object.assign(view, part))
const width = () => Number(/scaleX\((.*)\)/.exec(get('hud-fill').style.transform)![1])

beforeEach(() => {
  hud = new Hud()
  view = { now: 0, timeLeftS: 300, stamina: 1, winded: false, sprinting: false, needed: 3, thrown: 0, exitOpen: false, mates: [], hold: null }
  show()
})
afterEach(() => hud.dispose())

describe('stamina', () => {
  it('is as wide as what is left, and there even when full', () => {
    expect([hidden('hud-stamina'), width()]).toEqual([false, 1])
    show({ stamina: 0.24 })
    expect(width()).toBe(0.24)
    show({ stamina: null })
    expect(hidden('hud-stamina')).toBe(true)
  })

  it('is red below 25 %', () => {
    const low = () => get('hud-stamina').classList.contains('low')
    show({ stamina: 0.25 })
    expect(low()).toBe(false)
    show({ stamina: 0.24 })
    expect(low()).toBe(true)
    // Not rounded up to a quarter.
    show({ stamina: 0.249 })
    expect(low()).toBe(true)
  })

  it('holds back only while full and not in use', () => {
    const resting = () => get('hud-stamina').classList.contains('full')
    expect(resting()).toBe(true)
    show({ sprinting: true })
    expect(resting()).toBe(false)
    show({ sprinting: false, stamina: 0.8 })
    expect(resting()).toBe(false)
    show({ stamina: 1 })
    expect(resting()).toBe(true)
  })

  it('is outlined for as long as sprinting is out', () => {
    show({ stamina: 0, winded: true })
    expect(get('hud-stamina').classList).toContain('winded')
    show({ stamina: 0.21, winded: false })
    expect(get('hud-stamina').classList).not.toContain('winded')
  })

  it('pulses once when winded, but not for whoever asked for less motion', () => {
    const rules = [...document.querySelector<HTMLStyleElement>('#hud style')!.sheet!.cssRules]
    const animation = (list: CSSRule[]) =>
      list.filter((r): r is CSSStyleRule => r instanceof CSSStyleRule && r.selectorText === '#hud-stamina.winded').map((r) => r.style.animation).join()
    expect(animation(rules)).toMatch(/300ms/)
    expect(animation(rules)).not.toMatch(/infinite/)
    const calm = rules.find((r): r is CSSMediaRule => r instanceof CSSMediaRule && r.media.mediaText.includes('prefers-reduced-motion'))!
    expect(animation([...calm.cssRules])).toBe('none')
  })
})

describe('noise', () => {
  const lit = (what: string) => [...document.querySelectorAll(`#hud-noise ${what}`)].map((p) => p.classList.contains('on'))
  const meter = () => [get('hud-metres').textContent, lit('i').filter(Boolean).length, lit('path').filter(Boolean).length, get('hud-noise').classList.contains('loud')]

  it('has a step for each way of moving, its reach in metres, and stands out only where that would wake it', () => {
    expect(hidden('hud-noise')).toBe(true)
    const shown = [0, 2, 6, 14, 30].map((noise) => (show({ noise }), meter()))
    expect(shown).toEqual([['0 m', 0, 0, false], ['2 m', 1, 1, false], ['6 m', 2, 2, false], ['14 m', 3, 3, true], ['30 m', 3, 3, true]])
    expect(get('hud-noise').getAttribute('aria-label')).toBe('Running: heard from 30 m')
    show({ noise: null })
    expect(hidden('hud-noise')).toBe(true)
  })
})

describe('being held', () => {
  it('leaves a mark for every escape there still is, filled', () => {
    const marks = () => [...get('hud-escapes').children].map((m) => m.className)
    expect([2, 1, 0].map((escapes) => (show({ escapes }), marks()))).toEqual([['left', 'left'], ['left', ''], ['', '']])
  })

  it('says who else is, before anything else there is to say, and for as long as they are', () => {
    const line = () => (hidden('hud-line') ? null : get('hud-line').textContent)
    hud.roundStarted(0)
    show({ now: 100 })
    expect(line()).toBe('Find the breakers. Power the exit.')
    show({ held: 'Asha' })
    expect(line()).toBe('Asha is held')
    show({ now: 60000 })
    expect(line()).toBe('Asha is held')
    show({ held: null })
    expect(line()).toBeNull()
  })
})

it('says what has just happened for 5 s in place of the objective, which then has its time', () => {
  const line = () => (hidden('hud-line') ? null : get('hud-line').textContent)
  hud.notice('Asha joined', 1000)
  hud.roundStarted(6000)
  const said = [1000, 5999, 6000, 11999].map((now) => (show({ now }), line()))
  expect(said).toEqual(['Asha joined', 'Asha joined', 'Find the breakers. Power the exit.', 'Find the breakers. Power the exit.'])
  show({ now: 20000 })
  expect(line()).toBeNull()
  hud.notice('bo joined', 21000)
  show({ now: 21000, exitOpen: true, thrown: 3 })
  expect(line()).toBe('bo joined')
})

describe('time and objective', () => {
  const pips = () => [...document.querySelectorAll('#hud-pips i')].map((p) => p.className)

  it('formats time', () => {
    expect([0, 59, 720].map(formatTime)).toEqual(['00:00', '00:59', '12:00'])
  })

  it('turns red for the last minute', () => {
    const last = () => [get('hud-time').textContent, get('hud-time').classList.contains('last')]
    show({ timeLeftS: 61 })
    expect(last()).toEqual(['01:01', false])
    show({ timeLeftS: 60 })
    expect(last()).toEqual(['01:00', true])
    show({ timeLeftS: null })
    expect(hidden('hud-top')).toBe(true)
  })

  it('has as many pips as breakers are needed, filled as they are thrown, and none without an objective', () => {
    expect([hidden('hud-pips'), pips()]).toEqual([false, ['', '', '']])
    show({ thrown: 1 })
    expect(pips()).toEqual(['on', '', ''])
    // Alone, two of the three in the maze will do.
    show({ needed: 2, thrown: 2 })
    expect(pips()).toEqual(['on', 'on'])
    show({ thrown: 3 })
    expect(pips()).toEqual(['on', 'on'])
    show({ needed: 0 })
    expect(hidden('hud-pips')).toBe(true)
  })

  it('says what the pips count, with a sign that is no pip', () => {
    const signs = document.querySelectorAll('#hud-pips svg')
    expect(signs).toHaveLength(1)
    // A solid bolt, with no box around it.
    expect([signs[0]!.getAttribute('fill'), signs[0]!.getAttribute('stroke'), signs[0]!.children.length]).toEqual(['currentColor', null, 1])
    expect(pips()).toHaveLength(3)
  })

  const goal = () => [hidden('hud-pips'), hidden('hud-exit-sign')]
  const line = () => (hidden('hud-line') ? null : get('hud-line').textContent)
  const EXIT = 'EXIT OPEN — find the green sign'

  it('says for 3 s that the exit is open and what to look for, and shows its sign', () => {
    show({ now: 1000, thrown: 3 })
    expect([goal(), line()]).toEqual([[false, true], null])
    // The event comes before the snapshot that has the door open.
    hud.exitOpened(1990)
    show({ now: 1990 })
    show({ now: 2000, exitOpen: true })
    expect([goal(), line()]).toEqual([[true, false], EXIT])
    show({ now: 4989 })
    expect(line()).toBe(EXIT)
    show({ now: 4990 })
    expect([goal(), line()]).toEqual([[true, false], null])
    show({ now: 6000, thrown: 0, exitOpen: false })
    expect(goal()).toEqual([false, true])
  })

  it('shows the sign alone to whoever comes when the exit is open already', () => {
    show({ now: 1000, thrown: 3, exitOpen: true })
    expect([goal(), line()]).toEqual([[true, false], null])
  })

  it('says what there is to do for 6 s as a round begins, and then shrinks that into the pips', () => {
    const going = () => get('hud-line').classList.contains('going')
    show({ now: 500 })
    expect(line()).toBeNull()
    hud.roundStarted(1000)
    show({ now: 1000 })
    expect(line()).toBe('Find the breakers. Power the exit.')
    show({ now: 6999 })
    expect([line() !== null, going()]).toEqual([true, false])
    show({ now: 7000 })
    expect([line() !== null, going()]).toEqual([true, true])
    show({ now: 7400 })
    expect([line(), going()]).toEqual([null, false])
  })

  it('has it go at once for whoever asked for less, and gone with the rest of the HUD in a scene', () => {
    hud.roundStarted(1000)
    show({ now: 2000, timeLeftS: null })
    expect(line()).toBeNull()
    settings.reduceIntensity = true
    try {
      show({ now: 6999, timeLeftS: 300 })
      expect(line()).not.toBeNull()
      show({ now: 7000 })
      expect(line()).toBeNull()
    } finally {
      settings.reduceIntensity = false
    }
    const calm = [...document.querySelector<HTMLStyleElement>('#hud style')!.sheet!.cssRules]
      .find((r): r is CSSMediaRule => r instanceof CSSMediaRule && r.media.mediaText.includes('prefers-reduced-motion'))!
    expect(calm.cssText).toContain('#hud-line.going')
  })
})

describe('team and hands', () => {
  it('marks each of the others by how they are', () => {
    const marks = () => [...document.querySelectorAll('#hud-strip i')].map((m) => m.className)
    show({ mates: [{ state: 'alive' }, { state: 'out' }, { state: 'escaped' }] })
    expect(marks()).toEqual(['alive', 'out', 'escaped'])
    show({ mates: [{ state: 'out' }] })
    expect(marks()).toEqual(['out'])
  })

  it('fills the ring while holding, and takes it away after', () => {
    expect(hidden('hud-hold')).toBe(true)
    show({ hold: 0 })
    expect([hidden('hud-hold'), get('hud-hold').textContent]).toEqual([false, 'Hold E'])
    show({ hold: 0.5 })
    expect(get('hud-ring').getAttribute('stroke-dashoffset')).toBe('50')
    show({ hold: null })
    expect(hidden('hud-hold')).toBe(true)
  })

  it('fills the ring when the breaker is thrown, and lets it fade', () => {
    const ring = () => [hidden('hud-hold'), get('hud-hold').classList.contains('done'), get('hud-ring').getAttribute('stroke-dashoffset')]
    show({ now: 1000, hold: 59 / 60 })
    expect(ring()).toEqual([false, false, '2'])
    hud.completeHold(1010)
    show({ now: 1010, hold: null })
    expect(ring()).toEqual([false, true, '0'])
    show({ now: 1409 })
    expect(ring()).toEqual([false, true, '0'])
    show({ now: 1410 })
    expect(ring().slice(0, 2)).toEqual([true, false])
  })

  it('shows the key for a single press when asked to', () => {
    expect(hidden('hud-hint')).toBe(true)
    hud.setHint(true)
    expect([hidden('hud-hint'), get('hud-hint').textContent]).toEqual([false, 'E'])
    hud.setHint(false)
    expect(hidden('hud-hint')).toBe(true)
  })

  it('names no key on a phone', () => {
    hud.dispose()
    hud = new Hud({ touch: true })
    show({ hold: 0 })
    expect(get('hud-hold').textContent).toBe('Hold')
  })
})

it('leaves the page alone while nothing changes', async () => {
  show({ thrown: 1, mates: [{ state: 'alive' }], hold: 0.2, now: 9000 })
  show({ now: 20000 })
  const watch = new MutationObserver(() => {})
  watch.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
  for (let i = 0; i < 100; i++) show({ now: 20000 + i })
  expect(watch.takeRecords()).toHaveLength(0)
  watch.disconnect()
})

it('uses red for the body and the last minute only', () => {
  const red = [...document.querySelector<HTMLStyleElement>('#hud style')!.textContent!.matchAll(/([^{}]+)\{[^{}]*\}/g)]
    .filter((m) => m[0].includes(BLOOD)).map((m) => m[1]!.trim())
  expect(red).toEqual(['#hud-time.last', '#hud-stamina.low #hud-fill, #hud-stamina.winded #hud-fill', '#hud-stamina.winded #hud-track', '#hud-stamina.winded svg'])
})

describe('voice', () => {
  it('shows how the microphone is, in a word unless it is on', () => {
    expect(hidden('hud-voice')).toBe(true)
    const looks = (['off', 'muted', 'live', 'speaking'] as const).map((voice) => {
      show({ voice })
      return [hidden('hud-voice'), get('hud-voice').className, get('hud-voice').textContent]
    })
    expect(looks).toEqual([[false, 'off', 'Mic off'], [false, 'muted', 'Muted'], [false, 'live', ''], [false, 'live speaking', '']])
    show({ voice: null })
    expect(hidden('hud-voice')).toBe(true)
  })

  it('marks whoever speaks', () => {
    show({ mates: [{ state: 'alive', speaking: true }, { state: 'out' }] })
    expect([...get('hud-strip').children].map((c) => c.className)).toEqual(['alive speaking', 'out'])
    show({ mates: [{ state: 'alive' }, { state: 'out', speaking: true }] })
    expect([...get('hud-strip').children].map((c) => c.className)).toEqual(['alive', 'out speaking'])
  })
})
