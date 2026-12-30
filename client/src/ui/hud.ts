/** What is on screen during play: the time and the objective, the others, stamina, and the ring while holding on to something. */
import { settings } from '../game/settings'
import { ESCAPES } from '../net/codec'
import { CROUCH_NOISE, SPRINT_NOISE, WAKE_RADIUS, WALK_NOISE } from '../sim/noise'
import { NOISE_SIDE, rule, STAMINA } from './layout'
import { BLOOD, EXIT_SIGN, fade, FONT, INK, LAST_SECONDS, LINE, NIGHT, Z } from './theme'

const LOW_STAMINA = 0.25
const EXIT_WORD_MS = 3000
const OBJECTIVE_MS = 6000
/** How long the objective then takes to shrink into the pips. */
const OBJECTIVE_GOES_MS = 400
const LINES = { objective: 'Find the breakers. Power the exit.', exit: 'EXIT OPEN — find the green sign' }
/** How long news is up. */
export const NOTICE_MS = 5000
/** Not a line, but the objective on its way out. */
const GOING = ''
/** How long the full ring takes to go once the breaker is thrown. */
const HOLD_DONE_MS = 400
/** Steps in which the bar and the ring move. */
const STEPS = 200
const RING = 100
/** The noise meter's bar ends at a run's reach, and is cut where the quieter steps end. */
const REACH = [CROUCH_NOISE, WALK_NOISE, SPRINT_NOISE] as const
const NOISE_WORDS = ['Silent', 'Quiet', 'Walking', 'Running'] as const

const SHADE = fade(NIGHT, 0.6)

const CSS = `
#hud { position: fixed; inset: 0; z-index: ${Z.hud}; pointer-events: none; color: ${LINE}; font: 14px/20px ${FONT};
  user-select: none; -webkit-user-select: none; }
#hud [hidden] { display: none; }
#hud > div { position: absolute; transition: opacity 150ms ease-out; }
${rule('#hud-strip', 'strip')}
#hud-strip { display: flex; align-items: center; gap: 8px; }
/* Dark backing: nothing in the dark, and in a lit room what keeps thin lines apart from it. */
#hud-strip i:not(.escaped), #hud-goal i { box-shadow: 0 0 0 1px ${SHADE}; }
#hud-goal svg, #hud-stamina svg, #hud-hold svg, #hud-strip .escaped { filter: drop-shadow(0 0 1px ${NIGHT}) drop-shadow(0 0 2px ${NIGHT}); }
#hud-strip i { box-sizing: border-box; width: 10px; height: 10px; border: 1px solid currentColor; border-radius: 50%; background: currentColor; }
#hud-strip .out { background: none; opacity: 0.7; }
#hud-strip .escaped { position: relative; border: 0; background: none; }
#hud-strip .escaped::after { content: ''; position: absolute; left: 3px; top: -1px; width: 4px; height: 8px;
  border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); }
/* Speaking. */
#hud-strip i.speaking { box-shadow: 0 0 0 1px ${SHADE}, 0 0 0 2.5px currentColor; }
${rule('#hud-voice', 'voice')}
#hud-voice { display: flex; align-items: center; gap: 6px; font-size: 13px; text-shadow: 0 0 2px ${NIGHT}, 0 0 4px ${NIGHT}, 0 0 8px ${NIGHT}; opacity: 0.7; }
#hud-voice svg { filter: drop-shadow(0 0 1px ${NIGHT}) drop-shadow(0 0 2px ${NIGHT}); }
#hud-voice.live .slash { display: none; }
#hud-voice.speaking { color: ${INK}; opacity: 1; }
${rule('#hud-top', 'timer')}
#hud-top { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; text-shadow: 0 0 2px ${NIGHT}, 0 0 4px ${NIGHT}, 0 0 8px ${NIGHT}; }
#hud-time { grid-column: 2; font-variant-numeric: tabular-nums; opacity: 0.85; }
#hud-time.last { color: ${BLOOD}; opacity: 1; }
#hud-goal { padding-left: 12px; display: flex; align-items: center; }
#hud-goal span { display: flex; gap: 5px; }
#hud-goal span { align-items: center; }
#hud-goal i { box-sizing: border-box; width: 8px; height: 8px; border: 1px solid currentColor; background: ${SHADE}; }
#hud-goal .on { background: currentColor; }
${rule('#hud-line', 'line')}
#hud-line { color: ${INK}; text-align: center; white-space: nowrap; text-shadow: 0 0 2px ${NIGHT}, 0 0 4px ${NIGHT}, 0 0 8px ${NIGHT}; }
#hud-line.going { opacity: 0; transform: translate(40px, -24px) scale(0.2); transition: transform ${OBJECTIVE_GOES_MS}ms ease-in, opacity ${OBJECTIVE_GOES_MS}ms ease-in; }
/* Under the line, and between the names or the marks for the others and the map. */
#hud-controls { top: 92px; left: 50%; width: max-content; max-width: calc(100vw - 344px); transform: translateX(-50%); color: ${INK}; text-align: center; text-wrap: balance;
  text-shadow: 0 0 2px ${NIGHT}, 0 0 4px ${NIGHT}, 0 0 8px ${NIGHT}; }
${rule('#hud-stamina', 'stamina')}
#hud-stamina { display: grid; grid-template-columns: ${STAMINA.sign}px ${STAMINA.bar}px ${STAMINA.sign}px; gap: ${STAMINA.gap}px; align-items: center; }
#hud-stamina svg { opacity: 0.7; }
/* Escapes left. No pips, which are breakers, and no dots, which are people. */
#hud-escapes { display: flex; gap: 4px; }
#hud-escapes i { box-sizing: border-box; width: 5px; height: 12px; border: 1px solid currentColor; transform: skewX(-14deg); box-shadow: 0 0 0 1px ${SHADE}; opacity: 0.5; }
#hud-escapes .left { background: currentColor; opacity: 0.85; }
#hud-track { position: relative; height: 6px; background: ${fade(NIGHT, 0.85)}; outline: 1px solid ${fade(LINE, 0.4)};
  box-shadow: 0 0 0 3px ${SHADE}; }
#hud-track::before, #hud-track::after { content: ''; position: absolute; top: -4px; bottom: -4px; width: 1px; background: currentColor; opacity: 0.7; }
#hud-track::before { left: -1px; }
#hud-track::after { right: -1px; }
#hud-fill { height: 100%; background: ${INK}; opacity: 0.85; transform-origin: left; transition: opacity 200ms ease-out; }
#hud-stamina.full #hud-fill { opacity: 0.45; }
#hud-stamina.low #hud-fill, #hud-stamina.winded #hud-fill { background: ${BLOOD}; opacity: 1; }
#hud-stamina.winded #hud-track { color: ${BLOOD}; outline-color: ${BLOOD}; }
#hud-stamina.winded svg { color: ${BLOOD}; opacity: 1; }
#hud-stamina.winded { animation: hud-winded 300ms ease-out; }
@keyframes hud-winded { 0%, 100% { opacity: 1; } 40% { opacity: 0.25; } }
${rule('#hud-noise', 'noise')}
#hud-noise { display: grid; grid-template-columns: ${NOISE_SIDE}px ${STAMINA.bar}px ${NOISE_SIDE}px; gap: ${STAMINA.gap}px; align-items: center; }
#hud-noise svg { justify-self: end; opacity: 0.7; filter: drop-shadow(0 0 1px ${NIGHT}) drop-shadow(0 0 2px ${NIGHT}); }
#hud-noise path { opacity: 0.25; transition: opacity 120ms ease-out; }
#hud-noise path.on { opacity: 1; }
#hud-reach { display: grid; grid-template-columns: ${REACH.map((r, i) => `${r - (REACH[i - 1] ?? 0)}fr`).join(' ')}; gap: 3px; }
#hud-reach i { height: 4px; background: ${fade(NIGHT, 0.85)}; outline: 1px solid ${fade(LINE, 0.4)}; box-shadow: 0 0 0 3px ${SHADE}; transition: background-color 120ms ease-out; }
#hud-reach .on { background: ${fade(LINE, 0.7)}; }
#hud-metres { font-size: 13px; line-height: 14px; white-space: nowrap; font-variant-numeric: tabular-nums; opacity: 0.7;
  text-shadow: 0 0 2px ${NIGHT}, 0 0 4px ${NIGHT}, 0 0 8px ${NIGHT}; }
/* Far enough to wake it: brighter, bolder and boxed in. */
#hud-noise.loud { color: ${INK}; }
#hud-noise.loud svg { opacity: 1; }
#hud-noise.loud #hud-reach { outline: 1px solid ${INK}; outline-offset: 3px; }
#hud-noise.loud .on { background: ${INK}; }
#hud-noise.loud #hud-metres { opacity: 1; font-weight: 600; }
${rule('#hud-hold', 'hold')}
#hud-hold { text-align: center; color: ${INK}; text-shadow: 0 0 2px ${NIGHT}, 0 0 4px ${NIGHT}, 0 0 8px ${NIGHT}; }
#hud-hold.done { opacity: 0; transition: opacity ${HOLD_DONE_MS - 100}ms ease-out 100ms; }
#hud-hold svg { display: block; margin: 0 auto 2px; transform: rotate(-90deg); }
#hud-hint { left: calc(50% - 13px); top: 56%; width: 24px; height: 24px; line-height: 24px; text-align: center;
  border: 1px solid currentColor; border-radius: 4px; font-size: 13px; opacity: 0.8; }
/* Where the pause sheet would cut through them. The time is on the sheet as well. */
@media (max-width: 940px) { #hud.paused > div:not(#hud-strip) { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { #hud-stamina.winded { animation: none; } #hud > div, #hud-line.going, #hud-fill, #hud-noise path, #hud-reach i { transition: none; } #hud-hold.done { opacity: 1; transition: none; } }
`

const SIGN = EXIT_SIGN.map((line) => `<polyline points="${line.join(' ')}"/>`).join('')
/** A bolt, solid and without a box so that it is no pip, and someone running. */
const BREAKER = '<svg viewBox="0 0 10 14" width="10" height="14" fill="currentColor"><path d="M6.8 0L.8 8h3.4L3 14l6.2-8.4H5.6z"/></svg>'
const RUNNER = `<svg viewBox="0 0 14 14" width="${STAMINA.sign}" height="${STAMINA.sign}" fill="none" stroke="currentColor" stroke-width="1.4"
 stroke-linecap="round" stroke-linejoin="round"><circle cx="9.6" cy="2" r="1.1"/><path d="M3 6l2.2-1.8 2.8.4 1.6 2.2 2.4-.4M8 4.6L6 8.2l2.8 1.6-.6 3.2M6 8.2l-1.4 2.4-3.2.2"/></svg>`
/** A step, and how far it goes. */
const SOUND = `<svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4"
 stroke-linecap="round"><circle cx="2" cy="7" r="1.2" fill="currentColor" stroke="none"/><path d="M5 5a3.4 3.4 0 010 4"/><path d="M8 3.2a6.6 6.6 0 010 7.6"/><path d="M11 1.4a10 10 0 010 11.2"/></svg>`
const MIC = `<svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.25"
 stroke-linecap="round" stroke-linejoin="round"><path d="M7 1a2 2 0 012 2v3a2 2 0 01-4 0V3a2 2 0 012-2zM3 6.2a4 4 0 008 0M7 10.2V13"/><path class="slash" d="M2 1.5l10 11"/></svg>`
const HTML = `<style>${CSS}</style>
<div id="hud-strip"></div>
<div id="hud-top" hidden><span id="hud-time"></span><div id="hud-goal"><span id="hud-pips" hidden>${BREAKER}<span id="hud-row"></span></span>
<span id="hud-exit-sign" hidden><svg viewBox="0 0 14 14" width="14" height="14"
 fill="none" stroke="currentColor" stroke-width="1.25">${SIGN}</svg></span></div></div>
<div id="hud-line" hidden></div>
<div id="hud-controls" hidden></div>
<div id="hud-hold" hidden><svg viewBox="0 0 44 44" width="44" height="44" fill="none" stroke="currentColor"><circle cx="22" cy="22" r="20.5" opacity="0.35"/><circle id="hud-ring" cx="22" cy="22" r="20.5" stroke-width="3" pathLength="${RING}" stroke-dasharray="${RING}" stroke-dashoffset="${RING}"/></svg></div>
<div id="hud-hint" hidden>E</div>
<div id="hud-voice" hidden>${MIC}<span id="hud-voice-word"></span></div>
<div id="hud-noise" role="img" hidden>${SOUND}<div id="hud-reach"><i></i><i></i><i></i></div><span id="hud-metres"></span></div>
<div id="hud-stamina" hidden>${RUNNER}<div id="hud-track"><div id="hud-fill"></div></div><div id="hud-escapes"></div></div>`

export type MateState = 'alive' | 'out' | 'escaped'
export type VoiceState = 'off' | 'live' | 'muted' | 'speaking'
const VOICE_WORDS: Record<VoiceState, string> = { off: 'Mic off', muted: 'Muted', live: '', speaking: '' }

export interface HudView {
  now: number
  /** Null hides the time and the objective. */
  timeLeftS: number | null
  /** 0..1; null hides the bar. */
  stamina: number | null
  /** Whether sprinting is out until some of it is back. */
  winded: boolean
  sprinting: boolean
  /** Metres that the player's own noise carries; null hides the meter. */
  noise?: number | null
  /** How often they can still break free of it this round. */
  escapes?: number
  /** Whom it has hold of, if it is somebody else. */
  held?: string | null
  /** How many breakers open the exit, 0 for no objective, and how many are thrown. */
  needed: number
  thrown: number
  exitOpen: boolean
  /** The other players. */
  mates: readonly { state: MateState; speaking?: boolean }[]
  /** This player's microphone; null hides it. */
  voice?: VoiceState | null
  /** 0..1, how far the hold has got; null while there is nothing to hold. */
  hold: number | null
}

export const formatTime = (s: number): string => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`

function build(): HTMLElement {
  const root = document.createElement('div')
  root.id = 'hud'
  root.innerHTML = HTML
  return root
}

/** As many `<i>` in `parent` as asked for. */
function count(parent: HTMLElement, n: number): void {
  while (parent.childElementCount < n) parent.append(document.createElement('i'))
  while (parent.childElementCount > n) parent.lastElementChild!.remove()
}

export class Hud {
  private readonly root = build()
  private readonly top = this.part('hud-top')
  private readonly time = this.part('hud-time')
  private readonly pips = this.part('hud-pips')
  private readonly row = this.part('hud-row')
  private readonly line = this.part('hud-line')
  private readonly controls = this.part('hud-controls')
  private readonly sign = this.part('hud-exit-sign')
  private readonly strip = this.part('hud-strip')
  private readonly stamina = this.part('hud-stamina')
  private readonly fill = this.part('hud-fill')
  private readonly noise = this.part('hud-noise')
  private readonly metres = this.part('hud-metres')
  private readonly escapes = this.part('hud-escapes')
  private readonly hold = this.part('hud-hold')
  private readonly ring = this.root.querySelector('#hud-ring')!
  private readonly hint = this.part('hud-hint')
  private readonly voice = this.part('hud-voice')
  private readonly voiceWord = this.part('hud-voice-word')
  // Last values shown, so that the page is only touched when one changes.
  private seconds: number | null = null
  private left: number | null = null
  /** Whether each part of the stamina bar's look is on, as bits. */
  private look = 0
  private reach: number | null = null
  private lives = 0
  private needed = 0
  private thrown = 0
  /** How the others are, as one number. */
  private team = 0
  private mic: VoiceState | null = null
  private goal: 'pips' | 'sign' | null = null
  private said: string | null = null
  private startedAt = -Infinity
  private news = ''
  private newsAt = -Infinity
  private openedAt = -Infinity
  private doneAt = -Infinity
  /** Steps of the ring, or 'done' while it goes. */
  private held: number | 'done' | null = null

  constructor(opts: { touch?: boolean } = {}) {
    // On a phone the button to hold is right there.
    this.hold.append(opts.touch ? 'Hold' : 'Hold E')
    document.body.append(this.root)
  }

  update(v: HudView): void {
    this.showTime(v.timeLeftS)
    this.showGoal(v)
    this.showLine(v)
    this.showTeam(v.mates)
    this.showStamina(v)
    this.showNoise(v.noise ?? null)
    this.showEscapes(v.escapes ?? 0)
    this.showHold(v)
    this.showVoice(v.voice ?? null)
  }

  /** Call when the shutter opens on a new round: it says what there is to do. */
  roundStarted(now: number): void {
    this.startedAt = now
  }

  /** Something that has just happened, said in place of the objective for a while. */
  notice(text: string, now: number): void {
    this.news = text
    this.newsAt = now
  }

  /** Call when the exit opens before the player's eyes. One that is open already gets its sign without the words. */
  exitOpened(now: number): void {
    this.openedAt = now
  }

  /** What was held on to is done. The server never says that it got all the way. */
  completeHold(now: number): void {
    this.doneAt = now
  }

  /** The key for something that takes one press. */
  setHint(visible: boolean): void {
    if (this.hint.hidden === visible) this.hint.hidden = !visible
  }

  /** What there is to know about the controls; null for nothing. */
  setControls(text: string | null): void {
    if (this.controls.hidden === (text === null)) return
    this.controls.hidden = text === null
    this.controls.textContent = text
  }

  /** While the pause sheet is open. */
  setPaused(paused: boolean): void {
    this.root.classList.toggle('paused', paused)
  }

  dispose(): void {
    this.root.remove()
  }

  private showTime(seconds: number | null): void {
    if (seconds === this.seconds) return
    this.seconds = seconds
    this.top.hidden = seconds === null
    if (seconds === null) return
    this.time.textContent = formatTime(seconds)
    this.time.classList.toggle('last', seconds <= LAST_SECONDS)
  }

  private showGoal({ needed, thrown, exitOpen }: HudView): void {
    if (needed !== this.needed || thrown !== this.thrown) {
      this.needed = needed
      this.thrown = thrown
      count(this.row, needed)
      for (let i = 0; i < needed; i++) this.row.children[i]!.className = i < thrown ? 'on' : ''
    }
    const goal = !needed ? null : exitOpen ? 'sign' : 'pips'
    if (goal === this.goal) return
    this.goal = goal
    this.pips.hidden = goal !== 'pips'
    this.sign.hidden = goal !== 'sign'
  }

  private showLine({ now, timeLeftS, needed, exitOpen, held }: HudView): void {
    const age = now - this.startedAt
    const said = timeLeftS === null || !needed ? null
      : held ? `${held} is held`
      : exitOpen && now - this.openedAt < EXIT_WORD_MS ? LINES.exit
      : now - this.newsAt < NOTICE_MS ? this.news
      : exitOpen ? null
      : age < OBJECTIVE_MS ? LINES.objective
      : age < OBJECTIVE_MS + OBJECTIVE_GOES_MS && !settings.reduceIntensity ? GOING : null
    if (said === this.said) return
    this.said = said
    this.line.hidden = said === null
    this.line.classList.toggle('going', said === GOING)
    if (said && said !== GOING) this.line.textContent = said
  }

  private showTeam(mates: HudView['mates']): void {
    let team = 0
    for (let i = 0; i < mates.length; i++) team = team * 8 + (mates[i]!.speaking ? 4 : 0) + (mates[i]!.state === 'alive' ? 1 : mates[i]!.state === 'out' ? 2 : 3)
    if (team === this.team) return
    this.team = team
    count(this.strip, mates.length)
    for (let i = 0; i < mates.length; i++) this.strip.children[i]!.className = mates[i]!.state + (mates[i]!.speaking ? ' speaking' : '')
  }

  private showVoice(mic: VoiceState | null): void {
    if (mic === this.mic) return
    this.mic = mic
    this.voice.hidden = mic === null
    if (mic === null) return
    this.voice.className = mic === 'speaking' ? 'live speaking' : mic
    this.voiceWord.textContent = VOICE_WORDS[mic]
  }

  private showStamina({ stamina, winded, sprinting }: HudView): void {
    const left = stamina === null ? null : Math.round(stamina * STEPS) / STEPS
    if (left !== this.left) {
      if ((left === null) !== (this.left === null)) this.stamina.hidden = left === null
      this.left = left
      if (left !== null) this.fill.style.transform = `scaleX(${left})`
    }
    if (stamina === null) return
    const look = Number(stamina < LOW_STAMINA) + 2 * Number(winded) + 4 * Number(stamina >= 1 && !sprinting)
    if (look === this.look) return
    this.look = look
    this.stamina.classList.toggle('low', (look & 1) !== 0)
    this.stamina.classList.toggle('winded', winded)
    this.stamina.classList.toggle('full', (look & 4) !== 0)
  }

  private showNoise(metres: number | null): void {
    if (metres === this.reach) return
    this.reach = metres
    this.noise.hidden = metres === null
    if (metres === null) return
    const step = REACH.filter((r) => metres >= r).length
    for (const list of [this.noise.querySelectorAll('path'), this.noise.querySelectorAll('i')]) list.forEach((part, i) => part.classList.toggle('on', i < step))
    this.noise.classList.toggle('loud', metres > WAKE_RADIUS)
    this.metres.textContent = `${metres} m`
    this.noise.setAttribute('aria-label', `${NOISE_WORDS[step]}: heard from ${metres} m`)
  }

  private showEscapes(left: number): void {
    if (left === this.lives && this.escapes.childElementCount) return
    this.lives = left
    count(this.escapes, ESCAPES)
    for (let i = 0; i < ESCAPES; i++) this.escapes.children[i]!.className = i < left ? 'left' : ''
  }

  private showHold({ hold, timeLeftS, now }: HudView): void {
    const done = hold === null && timeLeftS !== null && now - this.doneAt < HOLD_DONE_MS
    const held = done ? 'done' : hold === null ? null : Math.round(hold * RING)
    if (held === this.held) return
    this.held = held
    this.hold.hidden = held === null
    this.hold.classList.toggle('done', done)
    if (held !== null) this.ring.setAttribute('stroke-dashoffset', String(held === 'done' ? 0 : RING - held))
  }

  private part(id: string): HTMLElement {
    return this.root.querySelector<HTMLElement>(`#${id}`)!
  }
}
