// The multiplayer game: ties the session, the scene, the controls and the screens together, once per frame.
import { AudioScene, playCues } from '../audio/scene'
import { Sound } from '../audio/sound'
import { onSideTap } from '../input/sideTap'
import { InputDebug } from '../input/debug'
import { DesktopInput } from '../input/desktop'
import type { InputSource } from '../input/source'
import { TouchInput, turnScreen } from '../input/touch'
import { ENTITY_HOLDING, ESCAPES, PF_ALIVE, PF_CROUCHED, PF_FLASHLIGHT, PF_HELD, STRUGGLE_TICKS, pitchToRad, yawToRad, type EntitySnap, type PlayerSnap } from '../net/codec'
import { TICK_MS } from '../net/clock'
import { GameSocket } from '../net/socket'
import type { View } from '../net/snapshots'
import { statusUrl, watchStatus } from '../net/status'
import { Actors } from '../render/actors'
import { CHARACTERS, KIT, loadAssets, type AssetLibrary } from '../render/assets'
import { aimCamera, EYE_STAND, toScene } from '../render/coords'
import type { LightStage } from '../render/lightPlan'
import { createRenderer } from '../render/renderer'
import { TIERS } from '../render/tiers'
import { World } from '../render/world'
import { BREAKER_NOISE, NoiseLevel, noiseRadius } from '../sim/noise'
import { nearest, type Opening, openings } from '../sim/openings'
import { BTN_INTERACT, RADIUS, type Input, type Vec2 } from '../sim/types'
import { NOTICE_MS } from '../ui/hud'
import { setEnterPrompt } from '../ui/overlay'
import { Screens, type Screen } from '../ui/screens'
import { WARNING_MS } from '../ui/switchRow'
import { CatchScene } from './catchDriver'
import { Cutscene, wordsShown, type CameraPose } from './cutscene'
import { direct, exitRaised, isFinal, OPENING, retryDue, screenFor, shutterRaised } from './director'
import { PlayerHud } from './playerHud'
import { browserId, defaultName, forgetName, rememberedName, rememberName, serverUrl, sessionToken, setPlaying, wasPlaying } from './identity'
import { cleanName } from './names'
import { easeEye, yawToward } from './offline'
import { iceUrl } from '../voice/ice'
import { VoiceChat, type VoiceView } from '../voice/voiceChat'
import { Session } from './session'
import { settings } from './settings'
import { canTurn, exitView, keepSpectateTarget, lobbyCentre, orbit, pickSpectateTarget } from './spectator'
import { dread, PHASE_COUNTDOWN, PHASE_LOBBY, PHASE_ROUND } from './state'

const GATE_REACH = 3
/** How long after it was last seen it is still taken to be there, to turn to when it catches the player. */
const CAUGHT_HOLD_MS = 2000
/** As long, for judging who was where when somebody else is caught. */
const GHOST_HOLD_MS = 500
/** How fast the picture's unease follows the entity. */
const DREAD_MS = 250
/** Longest to keep the screen black while a new maze is made ready. */
const COVER_MS = 2000
/** The view is thrown back for this long as the player breaks free, by so many radians at first. */
const SHOVE_MS = 110
const SHOVE_PITCH = 0.3
const NOBODY: readonly PlayerSnap[] = []

export async function startOnline(opts: {
  canvas: HTMLCanvasElement
  /** Called once the renderer is up. */
  createInput: () => InputSource
  /** Whether that will be the controls of a phone. */
  touch?: boolean
  reload?: () => void
}): Promise<{ dispose(): void }> {
  const { canvas, reload = () => location.reload() } = opts
  const screens = new Screens()
  screens.setBlack(1)
  const voice = new VoiceChat({ iceUrl: iceUrl(serverUrl(location)), tone: new URLSearchParams(location.search).get('voice') === 'tone' })
  // The renderer starts behind the question.
  // The art is not waited for, as the game starts without it; but it may as well come while the player reads.
  const loading = createRenderer(canvas).then((view) => ({ view, assets: loadAssets(location.search) }))
  // Without a picture there is no game to talk in.
  loading.catch(() => voice.dispose())
  let name = rememberedName() ?? ''
  /** Whether the start page has said what the veil would. */
  let told = false
  // Whoever only reloads the page is still in the game, and it does not wait.
  if (!name || !wasPlaying()) {
    // If the renderer fails now, that has to wait for the answer; the error is still thrown below.
    loading.catch(() => {})
    const suggestion = name || defaultName()
    const asked = screens.askStart({ name: suggestion, touch: opts.touch ?? false, onTurn: () => void turnScreen() })
    const enough = watchStatus(statusUrl(serverUrl(location)), (status) => screens.setStatus(status))
    const answer = await asked
    enough()
    told = answer.told
    rememberName((name = cleanName(answer.typed, suggestion)))
    // Still part of the click on Play.
    voice.askMic()
  }
  screens.show({ kind: 'connecting', front: true })
  const { view, assets } = await loading
  // Two swaps, neither waiting on the other: the maze's as soon as there is one, the figures' between two frames.
  const world = new World(view, assets)
  let arrived: AssetLibrary | null = null
  let library: AssetLibrary | null = null
  void assets?.then((lib) => (arrived = library = lib))
  const actors = new Actors(view.scene, TIERS[view.tier])
  const input = opts.createInput()
  const hud = new PlayerHud(input)
  const touch = input instanceof TouchInput ? input : null
  const phone = touch !== null
  const sound = new Sound({ panning: phone || view.tier === 'low' ? 'equalpower' : 'HRTF', small: phone })
  const heard = new AudioScene()

  const socket = new GameSocket({
    url: serverUrl(location),
    makeWs: (url) => new WebSocket(url),
    token: sessionToken(),
    browser: browserId(),
    get name() {
      return name
    },
    now: () => performance.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
  })
  /** Whether the page was out of sight since the last frame. */
  let unseen = document.hidden
  const session = new Session(socket, () => {
    const was = unseen
    unseen = document.hidden
    return was
  })
  const { state } = session
  session.onPeers = voice.receive
  voice.send = (to, data) => socket.send({ t: 'signal', to, data })
  sound.onStart = (ctx, out) => voice.start(ctx, out)
  if (touch) touch.onMic = () => voice.toggleMute()
  if (input instanceof DesktopInput) input.beforeLock = () => voice.askFirst()
  // `?inputdebug=1`: what the browser makes of the mouse and the microphone, in the corner and in the console.
  const inputDebug =
    input instanceof DesktopInput && new URLSearchParams(location.search).get('inputdebug') === '1' ? new InputDebug(input, () => voice.report) : null
  hud.view.doors = state.doors
  /** Whether nobody could stand at a place in the scene, which is simulation space with z turned about. */
  const blocked = (at: Vec2) => state.map?.circleBlocked({ x: at.x, z: -at.z }, RADIUS, state.doors) ?? true
  const catching = new CatchScene({
    scene: view.scene, camera: view.camera, entity: actors.entity, lights: view.lights, post: view.post,
    setBlack: (level) => screens.setBlack(level),
    showCover: (shown) => world.showCover(shown),
    play: sound.oneShot,
    blocked,
  })
  /** What follows being caught. Whatever ends the scene ends in this, once, with the camera still on the floor. */
  const afterCaught = () => {
    session.frozen = false
    changed = true
  }

  let changed = true
  let phase = PHASE_LOBBY
  let controlled = false
  /** Whether the player has been past the warning since the page was loaded. Until then nobody is caught before their eyes. */
  let warned = false
  /** Whether that warning is up, and since when. */
  let prompted = false
  let promptedAt = 0
  /** Whether a spectator is told how to turn to somebody else. */
  let choice = false
  /** Whether to turn the view for the player when they next get control. */
  let turnView = true
  let cutscene: Cutscene | null = null
  /** Whom a spectator is watching. */
  let target: number | null = null
  /** Whose eyes the camera is in, if anybody's. */
  let eyes: number | null = null
  let stage = OPENING
  /** How loud the player is. */
  const noise = new NoiseLevel()
  /** Whom it holds, a bit for each, as of the last frame. */
  let gripped = 0
  /** Through whose eyes that is seen: the player's own, or whoever's they are in. */
  let heldThrough: number | null = null
  /** Whether it is the player, who then hammers instead of walking. */
  let struggling = false
  let shovedAt = -Infinity
  /** The time they have left, 0..1, as the server last told it, and when that was. */
  let toldLeft = 0
  let toldAt = 0
  /** The player has come into a round that is on, and has not been told so yet. */
  let late = false
  /** Whether the hand button is there. */
  let offered = false
  let interactWas = 0
  let unease = 0
  let last: number | null = null
  let rehearsed = false
  let wordsWere = false
  let shown: Screen = { kind: 'connecting', front: true }
  /** Until there has been something to see. */
  let fresh = true
  let shownFrom = 0

  /** `state.mapSeq` of the maze in the scene, 0 for none, and when it was put there. */
  let installed = 0
  let installedAt = 0
  let gates: Opening[] = []
  /** Where things are in this maze, for the ear and the camera. */
  const places = { breakers: state.breakers, gate: { x: 0, z: 0 } as Vec2, exit: { x: 0, z: 0 } as Vec2 }
  let atrium: Vec2 = { x: 0, z: 0 }
  let exitPose: CameraPose | null = null
  /** How far the exit's shutter is up; null until a snapshot has told how it stands in this maze. */
  let exitUp: number | null = null

  const cam: CameraPose = { x: 0, z: 0, height: EYE_STAND, yaw: 0, pitch: 0 }
  /** Where it was last seen: it leaves the snapshots with the round, which may end the moment it catches someone. */
  const seen: EntitySnap = { state: 0, floor: 0, x: 0, z: 0, yaw: 0, feeding: false }
  let seenAt = -Infinity

  const gateInReach = (at: Vec2) => {
    for (let i = 0; i < gates.length; i++) {
      const { centre, length, along } = gates[i]!
      const half = (length * state.map!.cell) / 2
      const dx = Math.max(Math.abs(at.x - centre.x) - half * along[0], 0)
      const dz = Math.max(Math.abs(at.z - centre.z) - half * along[1], 0)
      if (Math.hypot(dx, dz) <= GATE_REACH) return true
    }
    return false
  }
  const sample = (seq: number, viewTick: number): Input => input.sample(seq, viewTick)

  session.onChange = () => {
    changed = true
    // No frame is drawn yet to say it.
    if (!rehearsed && session.joined) screens.show({ kind: 'entering', front: true })
    if (session.joined) setPlaying(true)
  }
  session.onInput = (inp) => {
    const pressed = inp.buttons & BTN_INTERACT
    if (pressed && !interactWas && state.phase === PHASE_LOBBY && gateInReach(session.self!.pos)) socket.send({ t: 'start' })
    interactWas = pressed
    if (state.phase === PHASE_ROUND) noise.add(noiseRadius(session.self!, session.moved), performance.now())
  }
  input.onStruggle(() => catching.strain())
  input.onActiveChange((active) => {
    // Whoever tapped before there was anything to read has answered nothing.
    warned ||= active && prompted && performance.now() - promptedAt >= WARNING_MS
    changed = true
  })

  const abort = new AbortController()
  const { signal } = abort
  const watching = () => session.joined && !session.controlling && !cutscene && !catching.active && state.phase === PHASE_ROUND
  sound.startWith(input, canvas, watching)
  document.addEventListener('visibilitychange', () => (unseen ||= document.hidden), { signal })
  const cycle = (dir: 1 | -1) => {
    if (warned && watching()) target = pickSpectateTarget(state.players, target, dir)
  }
  window.addEventListener('keydown', (e) => {
    if (e.repeat || hud.pause.isOpen) return
    if (e.code === 'KeyQ') cycle(-1)
    else if (e.code === 'KeyE') cycle(1)
  }, { signal })
  if (touch) onSideTap(() => touch.active && !hud.pause.isOpen, cycle, signal)

  const retry = () => {
    shownFrom = performance.now()
    socket.reopen()
  }
  /** What the player was typing when the round began, for when they come back to it. */
  let draft = ''
  screens.onRename = () => {
    hud.pause.close()
    const old = name
    forgetName()
    void screens.askName(draft || old, 'Save', 'Others see it the next time you connect.').then(({ typed, sent }) => {
      draft = sent ? '' : typed
      rememberName((name = sent ? cleanName(typed, old) : old))
    })
  }

  /** Moves the game into the maze that has just arrived. */
  function enterMap(now: number): void {
    // First, while the camera is still where the scene had it, and before anything it borrowed is moved.
    catching.end()
    actors.stageCatches([], now, null, false, view.lights, blocked)
    const map = state.map!
    installed = state.mapSeq
    installedAt = now
    world.install(map, state.flickerSeed)
    void library?.retry().then((came) => {
      if (came.includes(KIT)) world.adopt(library!)
      if (came.includes(CHARACTERS)) arrived = library
    })
    hud.newMaze(map)
    gates = openings(map, 'G')
    const exit = openings(map, 'E')[0]
    atrium = lobbyCentre(map)
    places.breakers = state.breakers
    places.gate = nearest(gates, atrium)?.centre ?? atrium
    places.exit = exit?.centre ?? atrium
    exitPose = exit ? exitView(map, exit, EYE_STAND) : null
    exitUp = null
    noise.reset()
    late = false
    gripped = 0
    grip(null)
    // Everything remembered of the old maze is about somewhere else.
    target = eyes = null
    seenAt = -Infinity
    actors.entity.vanish()
    cam.x = atrium.x
    cam.z = atrium.z
    cam.height = EYE_STAND
    turnView = true
  }

  /** Black until the maze is there, looks as it should, and the server has said where in it we are. */
  function covered(now: number): boolean {
    if (!installed || !session.entered && socket.status === 'open') return true
    if (state.players.length === 0 && session.entered) return true
    return !world.ready && now - installedAt < COVER_MS
  }

  /** Nothing more will happen in this tab: `shown` says why. */
  function end(): void {
    view.stop()
    letGo()
    world.dispose()
  }

  /** Leaves the server and the player's hands alone, whatever has become of the picture. */
  function letGo(): void {
    voice.stop()
    // Before the rest, or a player nobody plays would hold up the round.
    socket.close()
    catching.end()
    sound.stop()
    input.dispose()
    hud.off()
    screens.dropName()
    setEnterPrompt(false)
  }

  // ---- HUD: the pause menu.
  const toggled = hud.pause.onToggle
  hud.pause.onToggle = (open) => {
    toggled(open)
    changed = true
  }
  hud.pause.onLeave = () => {
    setPlaying(false)
    end()
    screens.onAction = reload
    screens.show({ kind: 'rejected', text: 'You left the game.', action: 'Play again' })
  }

  const from = (now: number) => ({
    eye: toScene(cam, cam.height), yaw: cam.yaw, ghost: now - seenAt < CAUGHT_HOLD_MS ? toScene(seen, 0) : null,
  })

  /** The player is held, or no longer. Null as well once they are out of the round. */
  function grip(by: Vec2 | null): void {
    if (struggling === (by !== null)) return
    struggling = by !== null
    input.setStruggling(struggling)
    if (!by) return
    hud.pause.close()
    // Eye to eye with it, for others to see and for when they are loose again.
    input.face(yawToward(session.self!.pos, by))
  }

  /** Whoever it has hold of, as of the newest snapshot: what the player sees, hears and can do about it. */
  function updateGrip(now: number): void {
    let bits = 0
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i]!
      const bit = 1 << p.id
      if (p.flags & PF_HELD) bits |= bit
      // One's own is part of the picture.
      if (p.id === state.me || !warned || cutscene || catching.active) continue
      if (p.flags & PF_HELD && !(gripped & bit) && p.id !== eyes) sound.oneShot(settings.reduceIntensity ? 'grabSoft' : 'grab', p)
      if (!(p.flags & PF_HELD) && gripped & bit && p.flags & PF_ALIVE) sound.oneShot(settings.reduceIntensity ? 'shoveSoft' : 'shove', p)
    }
    const flags = state.self()?.flags ?? 0
    const mine = session.controlling && (flags & PF_HELD) !== 0
    // The word that they are caught may come before the snapshot in which they are.
    if (struggling && !catching.active && flags & PF_ALIVE && !(flags & PF_HELD)) {
      shovedAt = now
      sound.oneShot(settings.reduceIntensity ? 'shoveSoft' : 'shove')
    }
    gripped = bits
    if (mine !== struggling) {
      grip(mine ? (seenAt > -Infinity ? seen : session.self!.pos) : null)
      changed = true
    }
    const through = !warned || catching.active ? null : mine ? state.me : eyes !== null && eyes !== state.me && bits & (1 << eyes) ? eyes : null
    if (through === heldThrough) return
    catching.letGo()
    heldThrough = through
    // Theirs is the camera's place already; `place` has put it there in the frame before.
    if (through !== null) catching.hold(from(now))
  }

  /** Starts or ends the picture of a scene to match `stage`. */
  function stageScene(now: number): void {
    const { scene } = stage
    catching.cue(scene?.kind === 'caught' ? scene.since : null, () => from(now), afterCaught)
    const escape = scene?.kind === 'escaped' ? scene : null
    if (escape?.since !== cutscene?.since) cutscene = escape && new Cutscene(escape.since)
    session.frozen = catching.active || cutscene !== null
    touch?.setStaged(catching.active)
  }

  const screen = (now: number): Screen => {
    fresh &&= !session.entered
    return screenFor({
      now, fresh, touch: touch !== null, scene: stage.scene, joined: session.joined, entered: session.entered,
      status: socket.status, closeReason: socket.closeReason, rejectReason: session.rejectReason, badMap: state.badMap,
      phase: state.phase, outcome: state.myOutcome(), countdown: state.countdown, results: state.results,
      choice, names: Array.from(state.roster.values(), (r) => r.name),
    })
  }

  function refresh(now: number): void {
    changed = false
    if (state.phase !== phase) {
      if (phase === PHASE_COUNTDOWN && state.phase === PHASE_ROUND) hud.hud.roundStarted(now)
      phase = state.phase
      if (phase === PHASE_LOBBY) turnView = true
      // Or the player would walk blind behind it.
      else screens.dropName()
    }
    if (session.entered) world.setLightSeed(state.flickerSeed)
    if (session.controlling && turnView) {
      turnView = false
      const { pos, yaw, pitch } = session.self!
      // Whoever reloads the page mid-round carries on looking where they were.
      if (phase === PHASE_ROUND && !late) input.face(yaw, pitch)
      else input.face(yawToward(pos, nearest(gates, pos)?.centre ?? atrium))
    }
    controlled = session.controlling
    if (!controlled) hudOff()
    touch?.setControlsVisible(controlled)
    const next = screen(now)
    if (next.kind !== shown.kind) shownFrom = now
    shown = next
    // Only a refusal is asked about again; a lost connection is retried by itself.
    screens.onAction = shown.kind === 'reconnecting' ? reload : retry
    screens.show(shown)
    const was = prompted
    prompted = lost()
    if (prompted && !was) promptedAt = now
    setEnterPrompt(prompted, input.enterPrompt, true, told)
  }

  /**
   * Whether the player could play, or has yet to come in, but the controls are dead and no menu says why: then the veil
   * has to tell them what to do. Asked anew every frame, so that whatever becomes of the controls, one of the two is there.
   */
  function lost(): boolean {
    // Watching needs no pointer lock, but nobody watches unwarned, and on a phone a tap also goes back into fullscreen.
    // A scene leaves the prompt as it finds it.
    const due = catching.active ? prompted : controlled || ((touch !== null || !warned) && watching())
    return due && !struggling && !input.active && !hud.pause.isOpen
  }

  function offerInteract(on: boolean): void {
    if (on === offered) return
    offered = on
    touch?.setInteractVisible(on)
  }

  function hudOff(): void {
    hud.hud.setHint(false)
    offerInteract(false)
  }

  const find = (players: readonly PlayerSnap[], id: number | null): PlayerSnap | null => {
    for (let i = 0; i < players.length; i++) if (players[i]!.id === id) return players[i]!
    return null
  }

  /** Puts `cam` where this frame is seen from. Returns whose eyes that is, or null for nobody's. */
  function place(now: number, dt: number, others: View | null): number | null {
    if (cutscene) {
      if (cutscene.atExit && exitPose) {
        Object.assign(cam, exitPose)
        return null
      }
      return eyes
    }
    // Lost connections freeze the picture on one's own eyes, wherever those were.
    if (session.controlling || !session.joined || state.phase === PHASE_LOBBY || state.phase === PHASE_COUNTDOWN) {
      if (!session.self || !session.controlling) return eyes
      const at = session.predictor!.renderPos(session.alpha())
      // Straight from the mouse or finger, not from the last step.
      const { look } = input
      cam.x = at.x
      cam.z = at.z
      cam.height = easeEye(cam.height, session.self.crouched, dt)
      cam.yaw = look.yaw
      cam.pitch = look.pitch
      if (!settings.reduceIntensity) cam.pitch += SHOVE_PITCH * Math.exp(-(now - shovedAt) / SHOVE_MS)
      return state.me
    }
    // Waiting for the snapshot that puts one's own feet back on the ground.
    if (state.phase === PHASE_ROUND && state.myOutcome() === 'inside') return eyes

    // From where nothing comes near, until they have been warned of it.
    target = state.phase === PHASE_ROUND && warned ? keepSpectateTarget(state.players, target) : null
    const watched = others && find(others.players, target)
    if (!watched) {
      orbit(atrium, now, cam)
      return null
    }
    cam.x = watched.x
    cam.z = watched.z
    cam.height = easeEye(Math.min(cam.height, EYE_STAND), (watched.flags & PF_CROUCHED) !== 0, dt)
    cam.yaw = yawToRad(watched.yaw)
    cam.pitch = pitchToRad(watched.pitch)
    return target
  }

  function torchOn(others: View | null): boolean {
    if (eyes === null) return false
    if (eyes === state.me) return session.self?.flashlight ?? false
    return (((others && find(others.players, eyes)?.flags) ?? 0) & PF_FLASHLIGHT) !== 0
  }

  function updateHud(now: number, players: readonly PlayerSnap[]): void {
    // Until a snapshot has told how it stands, nothing is known about this round but that it is on. While a scene
    // plays there is nothing on the screen but the scene.
    const inRound = state.phase === PHASE_ROUND && session.entered && state.self() !== null && !cutscene && !catching.active && !struggling
    const playing = inRound && session.controlling
    const { view: shows } = hud
    shows.now = now
    shows.timeLeftS = inRound ? state.timeLeftS : null
    shows.stamina = playing ? session.self!.stamina : null
    shows.winded = playing && session.self!.winded
    shows.sprinting = playing && session.self!.sprinting
    shows.noise = playing ? noise.update(now) : null
    shows.escapes = Math.max(ESCAPES - (state.self()?.grabs ?? 0), 0)
    shows.held = heldName()
    // Not before they can read it: whoever has just come has yet to click.
    if (late && playing && input.active) {
      late = false
      hud.hud.notice('Round in progress — find the others', now)
      hud.hud.roundStarted(now + NOTICE_MS)
    }
    const mine = struggling ? state.self() : null
    if (mine && mine.struggleLeft !== toldLeft) [toldLeft, toldAt] = [mine.struggleLeft, now]
    // It runs on where the snapshots do not.
    const left = Math.max(toldLeft - (now - toldAt) / (STRUGGLE_TICKS * TICK_MS), 0)
    hud.setStruggle(mine && { progress: mine.struggle, left })
    shows.me.pos = cam
    shows.me.yaw = cam.yaw
    for (let i = 0; i < state.breakers.length; i++) shows.breakers[i]!.thrown = state.breakers[i]!.thrown
    shows.needed = state.needed
    const breaker = playing ? state.breakerInReach(cam) : -1
    hud.setHold(breaker, state.hold, state.lastThrown?.breaker)
    hud.setMates(inRound ? players : NOBODY, state.me, voice.speaking)
    const { mic } = voice
    const speaking = mic === 'live' && state.me !== null && (voice.speaking & (1 << state.me)) !== 0
    shows.voice = session.entered && !cutscene && !catching.active && !struggling ? (speaking ? 'speaking' : mic) : null
    touch?.setMic(mic === 'off' ? null : mic === 'live')
    screens.setSpeaking(speakingRows())
    hud.update(playing, catching.active || struggling, session.controlling && !cutscene)
    if (!session.controlling || struggling) return
    const gate = state.phase === PHASE_LOBBY && gateInReach(cam)
    offerInteract(breaker >= 0 || gate)
    if (!touch) hud.hud.setHint(input.active && gate)
  }

  /** Of whoever else it has hold of. */
  function heldName(): string | null {
    for (let i = 0; i < state.players.length; i++) {
      const { id, flags } = state.players[i]!
      if (flags & PF_HELD && id !== state.me) return state.roster.get(id)?.name ?? null
    }
    return null
  }

  /** `voice.speaking` by the rows of the roster instead of by id. */
  function speakingRows(): number {
    let [rows, i] = [0, 0]
    for (const id of state.roster.keys()) rows |= ((voice.speaking >> id) & 1) << i++
    return rows
  }

  /** The doors, the breakers and the rooms that these light, all as the server last told. */
  function showPower(now: number, dt: number): void {
    let thrown = 0
    for (let i = 0; i < state.breakers.length; i++) if (state.breakers[i]!.thrown) thrown |= 1 << i
    world.setBreakers(thrown)
    // A map brings no word of its doors; the first snapshot after it does.
    if (state.players.length) exitUp = exitRaised(exitUp, state.doors.exit, dt)
    world.setDoors(shutterRaised(state.doors.gate, state.phase, stage.shutterFrom, now), exitUp ?? 0)
  }

  /** Before the first real frame: one of everything in view and the torch lit, behind a black screen. */
  function rehearse(now: number): void {
    toScene(cam, cam.height, view.camera.position)
    aimCamera(view.camera, 16384, 0)
    actors.rehearse({ x: cam.x + 2.5, z: cam.z })
    catching.rehearse(toScene({ x: cam.x + 2, z: cam.z }, 0))
    view.lights.update(now, cam, null, 0)
    view.lights.aimFlashlight(view.camera, true, 0)
    view.fog.update(now, cam)
  }

  /** For voice, reused from frame to frame. The ear is where the camera is: in a spectator's case, somebody else's. */
  const earshot: VoiceView = {
    now: 0, ear: cam, yaw: 0, phase: PHASE_LOBBY, flags: null, players: NOBODY,
    clear: (from, to) => state.map?.lineClear(from, to, state.doors) ?? true,
  }

  view.start((now) => {
    inputDebug?.update()
    if (last === null) {
      last = now
      rehearse(now)
      return
    }
    if (!rehearsed) {
      rehearsed = true
      actors.entity.vanish()
      catching.rehearsed()
    }
    if (arrived) {
      actors.adopt(arrived)
      arrived = null
    }
    const dt = Math.min(Math.max(now - last, 0), 100)
    last = now

    session.advance(now, sample)
    if (state.mapSeq !== installed) enterMap(now)
    if (input.active && !warned) input.standBack()
    const others = session.view(now)
    const seenNow = session.observe(now)
    const entity = others?.entity ?? null
    if (entity) {
      Object.assign(seen, entity)
      seenAt = now
    }
    seenNow.ghost = now - seenAt < GHOST_HOLD_MS ? seen : null
    seenNow.watched = !session.controlling && eyes !== state.me ? eyes : null
    seenNow.shown = catching.shown
    seenNow.warned = warned
    const next = direct(stage, seenNow)
    for (let i = 0; seenNow.live && i < seenNow.events.length; i++) {
      const ev = seenNow.events[i]!
      if (ev.kind === 'exitOpen') hud.hud.exitOpened(now)
      if (ev.kind === 'joined' && ev.player !== state.me) hud.hud.notice(`${state.roster.get(ev.player)?.name ?? 'Somebody'} joined`, now)
      if (ev.kind === 'joined' && ev.player === state.me) late = true
      if (ev.kind === 'breakerThrown' && ev.player === state.me) noise.bang(BREAKER_NOISE, now)
    }
    playCues(stage, next, seenNow, places, sound.oneShot)
    if (next !== stage) {
      stage = next
      stageScene(now)
      changed = true
    }
    cutscene?.update(now)
    updateGrip(now)
    // The scene has its own say in how black it is. A new maze has ended it by now.
    if (!catching.active && !catching.held) screens.setBlack(covered(now) ? 1 : (cutscene?.black ?? 0))
    if (choice !== (warned && canTurn(state.players))) {
      choice = !choice
      changed = true
    }
    const words = cutscene !== null && wordsShown(now - cutscene.since)
    if (changed || words !== wordsWere || session.controlling !== controlled || lost() !== prompted) refresh(now)
    wordsWere = words
    if (isFinal(shown)) {
      // Whoever was sent off to another tab comes back by a new page: the server knows them by what this tab remembers.
      screens.onAction = reload
      return end()
    }
    if (retryDue(shown, now - shownFrom)) retry()
    showPower(now, dt)

    // While it plays, the camera, the torch and what one sees of the entity are the scene's.
    const caught = catching.frame()
    const held = catching.held
    if (!caught) {
      eyes = place(now, dt, others)
      toScene(cam, cam.height, view.camera.position)
      aimCamera(view.camera, (cam.yaw * 65536) / (2 * Math.PI), (cam.pitch * 16384) / (Math.PI / 2))
    }
    if (held) catching.holdFrame(1 - (find(state.players, heldThrough)?.struggleLeft ?? 0))

    const shared = session.sharedMs(now)
    const lightStage = Math.min(stage.failing?.stage ?? state.lightStage, 2) as LightStage
    // Its nearness would have the lamps out half the time: while it takes somebody they hold, so that it is seen.
    // Which of them are lit is still the server's word alone.
    view.lights.update(shared, cam, actors.showing || caught || entity?.state === ENTITY_HOLDING ? null : entity, lightStage, stage.failing !== null)
    if (!caught && !held) view.lights.aimFlashlight(view.camera, torchOn(others), dt)
    actors.stageCatches(stage.catches, now, entity, catching.active, view.lights, blocked)
    view.fog.update(now, cam)
    unease += (dread(cam, entity) - unease) * (1 - Math.exp(-dt / DREAD_MS))
    view.post.setThreat(caught || held ? 1 : unease)

    const players = others?.players ?? state.players
    actors.setPlayers(players, state.phase, eyes, dt, entity)
    actors.setHands(view.camera, session.controlling && eyes === state.me && !held, torchOn(others), dt)
    if (!caught && !held) actors.setEntity(entity, players, session.controlling ? cam : null, now, dt)
    actors.entity.sizeEyes(view.camera.position, view.focalPx)
    heard.setMe(cam, session.controlling && eyes === state.me ? session.self : null, dt)
    heard.setOthers(players, state.phase, state.me, dt)
    heard.setEntity(entity, cam, dt)
    sound.frame(dt, cam, cam.yaw, heard.setPlace(lightStage))
    earshot.now = now
    earshot.yaw = cam.yaw
    earshot.phase = state.phase
    earshot.flags = session.entered ? (state.self()?.flags ?? null) : null
    earshot.players = players
    voice.frame(earshot)
    updateHud(now, players)
  }, letGo)

  return {
    dispose() {
      catching.dispose()
      world.dispose()
      abort.abort()
      voice.dispose()
      socket.close()
      sound.dispose()
      input.dispose()
      inputDebug?.dispose()
      setEnterPrompt(false)
      hud.dispose()
      screens.dispose()
      actors.dispose()
      view.dispose()
      void assets?.then((lib) => lib.dispose())
    },
  }
}
