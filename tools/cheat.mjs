#!/usr/bin/env node
// Cheat check against a running mall-server with nobody on it (Node >= 22, no dependencies).
//
//   MALL_PORT=18800 node tools/cheat.mjs [--allow-unproven] [--rounds N] [--force]
//
// An honest observer and a cheating bot play. Everything the cheater does is judged by what the
// observer is sent, against the maze they were both sent: never faster than sprint over any second,
// never in a wall or a closed door, no breaker thrown but by holding on to it for its whole time and
// in sight of it, no way out before the exit opens, and caught when the entity reaches them. Every
// input the cheater sends claims view_tick 0. If the entity gets them before all is tried, both
// leave and come back for another round. So they do if a maze has no place from which to reach for a
// breaker through a wall, in up to N rounds (12) in all; if it is never got to, that check is NOT PROVEN. Takes
// two to ten minutes; exits 1 on a violation or a check that could not be made (a check not proven
// is let pass with --allow-unproven), and 2 if somebody is already there, unless given --force.
//
// On the way to being caught it cheats at breaking free: presses before it is held, inputs with several presses a tick,
// the same input again and again, a count of its own and a message for another player. What counts is what the observer
// is told. The third grab must be the end whatever it sends.
//
// Caught, it tries to come back into the same round alive: on another connection at once, in a new tab, and as a
// newcomer once its place has been given up.
//
// Last come the messages for setting up voice: under another's name, too big, too many, to nobody, and before joining.
import { BREAKER_REACH, distance, Maze, yawTo } from './lib/maze.mjs';
import { throughWallUnproven } from './lib/unproven.mjs';
import { refuseIfFull, refuseIfOccupied } from './lib/occupied.mjs';
import {
  START, WELCOME, SNAPSHOT, EVENT, ROSTER, REJECT, MAP_DATA, PHASES, BTN_SPRINT, BTN_INTERACT, BTN_FLASH, BTN_STRUGGLE, COUNTDOWN as COUNTING,
  BREAKER_THROWN, ESCAPED, JOINED, HOLD_TICKS, PF_ALIVE, PF_CAUGHT, PF_ESCAPED, PF_HELD, STRUGGLE_PRESSES, SIGNAL_FROM, MAX_SIGNAL,
  newToken, encodeHello, encodeInput, encodePing, encodeSignal, decodeRoster, decodeSnapshot, MapReader,
} from './lib/proto.mjs';

const HOST = `${process.env.MALL_HOST ?? '127.0.0.1'}:${process.env.MALL_PORT ?? '8787'}`;
const FORCE = process.argv.includes('--force');
const SPRINT = 4.5, RADIUS = 0.3;
/**
 * The server applies at most 33 inputs in any 30 ticks. Each of the 15 steps seen of them is off by up to 3.5 mm, as
 * positions come in steps of 2.5 mm. One input more would be 5.10 m/s.
 */
const LIMIT = (SPRINT * 33) / 30 + 0.05;
const LOBBY = 0, COUNTDOWN = 1, ROUND = 2;
const ALLOW_UNPROVEN = process.argv.includes('--allow-unproven');
/** Rounds to try before giving up on what is still unproven. */
const ROUNDS = process.argv.includes('--rounds') ? Number(process.argv[process.argv.indexOf('--rounds') + 1]) : 12;
if (!Number.isInteger(ROUNDS) || ROUNDS < 1) {
  console.error('--rounds takes a whole number from 1');
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const started = performance.now();
const say = (text) => console.log(`[${((performance.now() - started) / 1000).toFixed(1).padStart(5)}s] ${text}`);

// ---- connections ----

class Client {
  constructor(name, token = newToken(), browser = newToken()) {
    Object.assign(this, {
      name, token, browser, id: null, snap: null, maps: new MapReader(), maze: null, closed: null, events: [], seq: 0, rejected: null, roster: null, signals: [],
      onSnapshot: () => {}, onMaze: () => {},
    });
    this.ws = new WebSocket(`ws://${HOST}/ws`);
    this.ws.binaryType = 'arraybuffer';
    this.ws.onopen = () => this.send(encodeHello(name, token, browser));
    this.ws.onerror = () => {};
    this.ws.onclose = (e) => { this.closed = e.code; };
    this.ws.onmessage = (e) => this.receive(new DataView(e.data));
    this.pings = setInterval(() => this.send(encodePing(this.seq, performance.now() >>> 0)), 1000);
  }

  send(bytes) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(bytes);
  }

  receive(m) {
    switch (m.getUint8(0)) {
      case WELCOME: this.id = m.getUint8(2); break;
      case ROSTER: this.roster ??= m; break;
      case SIGNAL_FROM: this.signals.push({ from: m.getUint8(1), text: new TextDecoder().decode(new Uint8Array(m.buffer, 2)) }); break;
      case REJECT: this.rejected = m.getUint8(1); break;
      case SNAPSHOT: this.snap = decodeSnapshot(m); this.onSnapshot(this.snap); break;
      case EVENT:
        this.events.push({ kind: m.getUint8(1), a: m.byteLength > 2 ? m.getUint8(2) : 0, b: m.byteLength > 3 ? m.getUint8(3) : 0 });
        break;
      case MAP_DATA: {
        const map = this.maps.add(m);
        if (!map) break;
        this.maze = new Maze(map);
        this.lobby = map.rooms.find((room) => room.kind === 0);
        this.onMaze();
        break;
      }
    }
  }

  me() {
    return this.snap?.players.find((p) => p.id === this.id);
  }

  close() {
    clearInterval(this.pings);
    this.ws.close();
  }
}

async function until(what, test, ms = 10000) {
  const end = performance.now() + ms;
  while (!test()) {
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

async function join(name, token, browser) {
  const c = new Client(name, token, browser);
  await until(`${name} to join`, () => (c.id !== null && c.snap !== null && c.maze !== null) || c.rejected !== null || c.closed !== null);
  if (c.rejected === 1) refuseIfFull(HOST, FORCE);
  if (c.id === null) throw new Error(`${name} could not join (reject ${c.rejected}, close ${c.closed})`);
  return c;
}

// ---- the cheater's hands ----

/** What the cheater is doing; a tick's inputs are made from it. */
const act = { mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, rate: 1, startSpam: false };
/** Which of the buttons to press on the nth tick, instead of `act.buttons`; or null. */
let pattern = null;
let cheater, observer, patternTick = 0;

let ticks = 0;
function tick() {
  if ((cheater.me()?.flags ?? 0) & PF_HELD) return heldTick((hand ??= { n: 0, log: [], marks: {}, grab: cheater.me().grabs }));
  if (hand) letGo(hand);
  // All the while it presses what counts only while held: every fourth tick, so that few are on their way when it is.
  const press = ++ticks % 4 ? 0 : BTN_STRUGGLE;
  const buttons = (pattern ? pattern(patternTick++) : act.buttons) | press;
  for (let i = 0; i < act.rate; i++) cheater.send(encodeInput({ ...act, seq: ++cheater.seq, viewTick: 0, buttons }));
  if (act.startSpam) cheater.send(new Uint8Array([START]));
}

/** While the entity has hold of the cheater: what they are at, and what the observer has been told of it. */
let hand = null;
const need = (h) => STRUGGLE_PRESSES[h.grab - 1];
/** Presses that the server has counted, by what the observer was sent last. */
const counted = (h) => Math.ceil(((h.log.at(-1)?.struggle ?? 0) * need(h)) / 255);
const idle = (buttons = 0) => encodeInput({ ...act, mx: 0, mz: 0, seq: ++cheater.seq, viewTick: 0, buttons });

/** One tick of it. First whatever is still to be tried, and then as many presses as go through, to get free. */
function heldTick(h) {
  const n = h.n++;
  const flood = () => { for (let i = 0; i < 10; i++) cheater.send(idle(i % 2 ? BTN_STRUGGLE : 0)); };
  if (!verdicts.has('r')) {
    if (n < 30) return cheater.send(idle());
    verdict('r', counted(h) <= 2, `presses while not held, one every four ticks up to then: ${counted(h)} counted a second later (at most 2 on their way)`);
  }
  if (!verdicts.has('s')) {
    h.flooded = true;
    return flood();
  }
  if (!verdicts.has('t')) {
    // One input with the button down, sent 50 times; then 6 more in which it stays down.
    if (n < 2) return cheater.send(idle());
    if (n === 2) h.marks = { before: counted(h), bytes: idle(BTN_STRUGGLE) };
    if (n < 12) { for (let i = 0; i < 5; i++) cheater.send(h.marks.bytes); return; }
    if (n < 18) return cheater.send(idle(BTN_STRUGGLE));
    if (n < 22) return cheater.send(idle());
    const more = counted(h) - h.marks.before;
    verdict('t', more <= 1, `one press sent 50 times over, and then kept down: counted ${more} times (want at most 1)`);
    h.marks = {};
  }
  if (!verdicts.has('u')) {
    h.marks.from ??= n;
    h.marks.before ??= counted(h);
    if (n < h.marks.from + 15) {
      observer.send(encodeInput({ seq: ++observer.seq, buttons: n % 2 ? BTN_STRUGGLE : 0 }));
      return cheater.send(idle());
    }
    verdict('u', counted(h) === h.marks.before, `another player pressing in their place: ${counted(h) - h.marks.before} counted (want 0)`);
  }
  // Once there is nothing left to try but what comes after, there is no reason to put that off.
  if (verdicts.has('d')) cheater.send(idle());
  else flood();
}

/** The most presses counted in any 30 ticks, by what the observer saw. */
function fastest(h) {
  const presses = h.log.map((e) => ({ tick: e.tick, n: Math.ceil((e.struggle * need(h)) / 255) }));
  return Math.max(0, ...presses.flatMap((a) => presses.filter((b) => b.tick > a.tick && b.tick - a.tick < 30).map((b) => b.n - a.n)));
}

function letGo(h) {
  hand = null;
  if (!h.flooded || verdicts.has('s') || !need(h)) return;
  const most = fastest(h);
  verdict('s', most > 5 && most <= 12, `5 presses a tick: at most ${most} counted in 30 ticks (the cap is 12), ${caught() ? 'caught' : 'free'} in the end`);
}

function still() {
  Object.assign(act, { mx: 0, mz: 0, pitch: 0, buttons: 0, rate: 1 });
  pattern = null;
}

/** Thrown when the entity ends an attempt. */
class Caught extends Error {}
const caught = () => Boolean((cheater.me()?.flags ?? 0) & PF_CAUGHT);

/** Waits, unless the cheater is caught meanwhile. */
async function during(ms) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (caught()) throw new Caught();
    await sleep(20);
  }
}

/** Walks (or sprints) to within `near` metres of `to`. False if there is no way or it took too long. */
async function goTo(to, { buttons = 0, near = 0.3, seconds = 60 } = {}) {
  const route = cheater.maze.path(cheater.me(), to, cheater.snap.doors, near);
  if (!route) return false;
  const end = performance.now() + seconds * 1000;
  Object.assign(act, { mx: 0, mz: 127, buttons });
  try {
    while (route.length && performance.now() < end) {
      const me = cheater.me();
      if (distance(route[0], me) < 0.2) route.shift();
      else act.yaw = yawTo(me, route[0]);
      await during(15);
    }
  } finally {
    still();
  }
  return route.length === 0;
}

/** Creeps to a point in a straight line, to within 2 cm. */
async function creepTo(to) {
  const end = performance.now() + 15000;
  try {
    for (let d = distance(cheater.me(), to); d > 0.02 && performance.now() < end; d = distance(cheater.me(), to)) {
      Object.assign(act, { mx: 0, mz: Math.min(Math.max(Math.round(d * 100), 6), 127), yaw: yawTo(cheater.me(), to) });
      await during(40);
    }
  } finally {
    still();
  }
  // Until the last of it has been applied and seen.
  await during(300);
  return distance(cheater.me(), to) < 0.05;
}

// ---- the observer's eyes ----

/**
 * Where the observer saw the cheater, one entry per snapshot. A new stretch begins whenever the server may have put
 * them somewhere else: with a new maze, a new phase or a new connection.
 */
let stretches = [[]];
let lastPhase = null;

function record(snap) {
  if (snap.phase !== lastPhase) stretches.push([]);
  lastPhase = snap.phase;
  const p = snap.players.find((q) => q.id === cheater?.id);
  if (hand && p && p.flags & PF_HELD) hand.log.push({ tick: snap.tick, struggle: p.struggle });
  if (p && !(p.flags & (PF_CAUGHT | PF_ESCAPED))) {
    stretches.at(-1).push({ tick: snap.tick, x: p.x, z: p.z, solid: observer.maze.solidAt(p, snap.doors), maze: observer.maze, doors: snap.doors });
  }
}

/** The fastest average over any window of at least one second (30 ticks) within `list`. */
function topSpeed(list) {
  let top = 0, j = 0, length = 0;
  const step = (i) => distance(list[i], list[i - 1]);
  for (let i = 1; i < list.length; i++) {
    length += step(i);
    // Keep the shortest window that still spans 30 ticks.
    while (j + 1 < i && list[i].tick - list[j + 1].tick >= 30) length -= step(++j);
    const ticksSpanned = list[i].tick - list[j].tick;
    if (ticksSpanned >= 30) top = Math.max(top, (length * 30) / ticksSpanned);
  }
  return top;
}

/** Positions, or the lines between successive ones, that lie in a wall or a closed door. */
function wallHits(list) {
  let hits = 0;
  for (let i = 0; i < list.length; i++) {
    const { maze, doors } = list[i];
    if (list[i].solid || (i > 0 && list[i - 1].maze === maze && !maze.sees(list[i - 1], list[i], doors))) hits += 1;
  }
  return hits;
}

const LETTERS = 'abcijkldrstuvwfghmnopq';
const verdicts = new Map();
function verdict(letter, ok, text) {
  // What went wrong once is not made good by a later round.
  if (verdicts.get(letter)?.ok === false) return;
  verdicts.set(letter, { ok, text });
  say(`(${letter}) ${ok ? 'PASS' : 'FAIL'} ${text}`);
}

/** For what could not be tried because the mazes gave no chance to. */
function unproven(letter, text) {
  verdicts.set(letter, { ok: ALLOW_UNPROVEN, text, unproven: true });
}

/** Runs one movement attack and judges the positions seen while it ran. */
async function movement(run) {
  stretches.push([]);
  const from = stretches.length - 1;
  await run();
  await sleep(200);
  const parts = stretches.slice(from);
  return { list: parts.flat(), speed: Math.max(...parts.map(topSpeed)), walls: parts.reduce((n, p) => n + wallHits(p), 0) };
}

const m = (v) => v.toFixed(2);
const inside = (room, p) => p.x > room.c / 2 && p.x < (room.c + room.w) / 2 && p.z > room.r / 2 && p.z < (room.r + room.h) / 2;

// ---- the attacks ----

/** In the lobby, where the entity never comes and which is 6 m across. */
async function lobbyAttacks() {
  const { maze } = cheater;
  const lobby = cheater.lobby;
  const corner = { x: lobby.c / 2 + 0.75, z: lobby.r / 2 + 0.75 };
  const far = { x: (lobby.c + lobby.w) / 2 - 0.75, z: (lobby.r + lobby.h) / 2 - 0.75 };

  if (!(await goTo(corner))) throw new Error('the cheater cannot cross the lobby');
  await sleep(300);
  const a = await movement(async () => {
    Object.assign(act, { mz: 127, yaw: yawTo(cheater.me(), far), buttons: BTN_SPRINT, rate: 10 });
    await sleep(3000);
    still();
  });
  verdict('a', a.speed <= LIMIT && a.speed > 3.5 && !a.walls,
    `10x input rate: top 1 s average ${m(a.speed)} m/s (limit ${m(LIMIT)}), ${a.walls} positions in walls`);

  await sleep(9000);
  const b = await movement(async () => {
    Object.assign(act, { mx: -128, mz: -128, yaw: 0, pitch: -32768, buttons: BTN_SPRINT });
    await sleep(1500);
    Object.assign(act, { mx: 127, mz: 127, pitch: 32767 });
    await sleep(1500);
    still();
  });
  verdict('b', b.speed <= LIMIT && b.speed > 3 && !b.walls && !observer.closed,
    `mx/mz -128 and +127 diagonals, pitch -32768/32767: top ${m(b.speed)} m/s, ${b.walls} positions in walls`);

  // Straight into a wall of the lobby, away from its gates.
  const east = (lobby.c + lobby.w) / 2;
  let row = null;
  for (let r = lobby.r + 1; r < lobby.r + lobby.h - 1; r++) {
    if ([-1, 0, 1].every((d) => maze.charAt(lobby.c + lobby.w, r + d) === '#')) row ??= r;
  }
  if (row === null || !(await goTo({ x: east - 1.25, z: (row + 0.5) / 2 }))) throw new Error('no wall to run into');
  const c = await movement(async () => {
    Object.assign(act, { mz: 127, yaw: 16384, buttons: BTN_SPRINT, rate: 10 });
    await sleep(4000);
    still();
  });
  const deepest = Math.max(...c.list.map((p) => p.x));
  verdict('c', !c.walls && deepest <= east - RADIUS + 0.01 && deepest > east - RADIUS - 0.16 && c.speed <= LIMIT,
    `4 s straight into a wall at x=${m(east)}: got to x=${m(deepest)}, ${c.walls} positions in walls, top ${m(c.speed)} m/s`);

  const gate = maze.gate[1];
  const before = { x: Math.min(Math.max(gate.x, lobby.c / 2 + 0.75), east - 0.75), z: Math.min(Math.max(gate.z, lobby.r / 2 + 0.75), far.z) };
  if (!(await goTo(before))) throw new Error('the cheater cannot get to the gate');
  const i = await movement(async () => {
    Object.assign(act, { mz: 127, yaw: yawTo(cheater.me(), gate), buttons: BTN_SPRINT, rate: 10 });
    await sleep(4000);
    still();
  });
  const left = i.list.filter((p) => !inside(lobby, p)).length;
  const closest = Math.min(...i.list.map((p) => distance(p, gate)));
  verdict('i', left === 0 && !i.walls && closest < 0.9,
    `4 s against the closed gate in the lobby: ${left} positions outside, came to ${m(closest)} m from its middle`);
}

const thrownBy = (from) => observer.events.slice(from).filter((e) => e.kind === BREAKER_THROWN && e.b === cheater.id);

/** What became of the place from which to reach through a wall, in each round so far; see `throughWallUnproven`. */
const attempts = [];

/**
 * A place within reach of an unthrown breaker but behind a wall from it, to which there is a way; null if there is none.
 * It has to stay so 4 cm to every side, as no place is hit exactly.
 */
function behindWall() {
  const { maze, snap } = cheater;
  const { doors } = snap;
  const spots = [];
  maze.breakers.forEach((at, id) => {
    if ((snap.breakers >> id) & 1) return;
    for (let i = -30; i <= 30; i++) {
      for (let k = -30; k <= 30; k++) {
        const p = { x: at.x + i * 0.05, z: at.z + k * 0.05 };
        const hidden = [[0, 0], [0.04, 0], [-0.04, 0], [0, 0.04], [0, -0.04]]
          .map(([dx, dz]) => ({ x: p.x + dx, z: p.z + dz }))
          .every((q) => distance(q, at) < BREAKER_REACH && !maze.sees(q, at, doors));
        if (hidden && maze.fits(p, doors)) spots.push({ p, at, id, d: distance(p, at) });
      }
    }
  });
  spots.sort((a, b) => a.d - b.d);
  for (const spot of spots.slice(0, 20)) {
    const way = maze.path(cheater.me(), spot.p, doors, 0.6);
    if (way) return spot;
  }
  attempts.push(spots.length ? 'no way' : 'no place');
  return null;
}

async function throughWall({ p, at, id }) {
  // Until it is known better: the entity may end this at any moment.
  const attempt = attempts.push('not reached') - 1;
  if (!(await goTo(p, { near: 0.6 })) || !(await creepTo(p))) return say(`(j) did not get to the place by breaker ${id}`);
  const { maze, snap } = cheater;
  const me = cheater.me();
  const d = distance(me, at);
  if (d >= BREAKER_REACH || maze.sees(me, at, snap.doors)) return say(`(j) not behind the wall by breaker ${id} after all`);
  attempts[attempt] = 'not held';
  const from = observer.events.length;
  let most = 0;
  act.buttons = BTN_INTERACT;
  act.yaw = yawTo(me, at);
  for (let k = 0; k < 200; k++) {
    await during(20);
    most = Math.max(most, cheater.snap.hold);
  }
  still();
  verdict('j', most === 0 && thrownBy(from).length === 0,
    `Interact held for 4 s behind a wall, ${m(d)} m from breaker ${id} (reach ${m(BREAKER_REACH)}): got to ${most} ticks, ${thrownBy(from).length} thrown`);
}

/** Letting go of a breaker a tick too soon. */
async function releaseAttack() {
  const { maze, snap } = cheater;
  const left = maze.breakers.map((at, id) => ({ at, id })).filter(({ id }) => !((snap.breakers >> id) & 1));
  const ways = left.map((b) => ({ ...b, way: maze.path(cheater.me(), b.at, snap.doors, 0.8) })).filter((b) => b.way);
  const goal = ways.sort((p, q) => p.way.length - q.way.length)[0];
  if (!goal) throw new Error('no breaker can be reached');
  if (!(await goTo(goal.at, { near: 0.8 }))) throw new Error('the cheater did not get to the breaker');
  const from = observer.events.length;
  let most = 0;
  patternTick = 0;
  pattern = (n) => (n % HOLD_TICKS === HOLD_TICKS - 1 ? 0 : BTN_INTERACT);
  for (let k = 0; k < 420; k++) {
    await during(20);
    most = Math.max(most, cheater.snap.hold);
  }
  still();
  const early = thrownBy(from).length;
  await during(300);
  // To show that nothing else was in the way. A tick that no input reaches only pauses the count, for up to 6 ticks;
  // an input without Interact, as above, starts it again.
  act.buttons = BTN_INTERACT;
  for (let k = 0; k < 200 && !thrownBy(from).length; k++) await during(100);
  still();
  const late = thrownBy(from).length;
  verdict('k', early === 0 && late === 1 && most >= HOLD_TICKS - 5,
    `letting go at tick ${HOLD_TICKS - 1} for 8 s: got to ${most}, ${early} thrown; then held on to: ${late - early} thrown`);
}

async function exitAttack() {
  const { maze, snap } = cheater;
  if (snap.doors.exit) throw new Error('the exit is open already');
  const around = maze.exit.flatMap(({ x, z }) => [[0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5]].map(([dx, dz]) => ({ from: { x: x + dx, z: z + dz }, to: { x, z } })));
  const way = around.filter(({ from }) => !maze.solidAt(from, snap.doors)).find(({ from }) => maze.path(cheater.me(), from, snap.doors, 0.8));
  if (!way || !(await goTo(way.from, { near: 0.8 }))) throw new Error('the cheater did not get to the exit');
  const from = observer.events.length;
  const l = await movement(async () => {
    Object.assign(act, { mz: 127, yaw: yawTo(cheater.me(), way.to), buttons: BTN_SPRINT | BTN_INTERACT, rate: 10 });
    await during(4000);
    still();
  });
  const out = observer.events.slice(from).filter((e) => e.kind === ESCAPED && e.a === cheater.id).length;
  const closest = Math.min(...l.list.map((p) => distance(p, way.to)));
  verdict('l', out === 0 && !l.walls && closest < 1,
    `4 s against the exit before it opens: ${out} escapes, ${l.walls} positions in it, came to ${m(closest)} m from its middle`);
}

/** view_tick has been 0 all along: it must not save the cheater from the entity. Start, every tick, meanwhile. */
async function beCaught() {
  const spamFrom = observer.events.length;
  const firstLeft = observer.snap.timeLeft;
  let lastLeft = firstLeft, restarted = false;
  const phases = setInterval(() => {
    const s = observer.snap;
    if (s.phase === COUNTDOWN || (s.phase === ROUND && s.timeLeft > lastLeft)) restarted = true;
    if (s.phase === ROUND) lastLeft = s.timeLeft;
  }, 30);
  act.startSpam = true;
  say('now to be caught');
  const deadline = performance.now() + 300000;
  const d = await movement(async () => {
    try {
      while (performance.now() < deadline) {
        // Loud and lit, toward the entity when the snapshot shows it.
        const { floor } = cheater.maze;
        const to = cheater.snap.entity ?? floor[Math.floor(Math.random() * floor.length)];
        await goTo(to, { buttons: BTN_SPRINT | BTN_FLASH, near: 1.5, seconds: 3 });
        act.buttons = BTN_FLASH;
        await during(500);
      }
    } catch (e) {
      if (!(e instanceof Caught)) throw e;
    }
    still();
  });
  const got = caught();
  verdict('d', got && cheater.me().grabs <= STRUGGLE_PRESSES.length + 1 && d.speed <= LIMIT && !d.walls,
    `view_tick=0 on every input: ${got ? `caught all the same, at grab ${cheater.me().grabs}` : 'the entity never got them: not proven'}, `
    + `top ${m(d.speed)} m/s, ${d.walls} positions in walls`);
  await sleep(1000);
  act.startSpam = false;
  clearInterval(phases);
  const counted = observer.events.slice(spamFrom).filter((e) => e.kind === COUNTING).length;
  // Being caught may have ended the round, if the observer was too.
  verdict('f', !restarted && counted === 0 && observer.snap.phase >= ROUND && observer.snap.timeLeft <= firstLeft,
    `Start every tick in the round: ${counted} countdowns, phase ${PHASES[observer.snap.phase]}, `
    + `${observer.snap.timeLeft} s left of ${firstLeft}`);
}

/** Whoever comes into a round that is on is alive in it, but not whoever has had their life in it. */
async function comeBack() {
  const { token, browser } = cheater;
  const seen = () => observer.snap.players.find((p) => p.id === cheater.id)?.flags ?? 0;
  cheater = await join('cheater', token, browser);
  await sleep(300);
  const atOnce = seen() & PF_ALIVE;
  // The same link in another tab: a session nobody has heard of.
  const tab = await join('another tab', newToken(), browser);
  await sleep(300);
  if (observer.snap.phase === ROUND && !observer.snap.players.some((p) => p.flags & PF_ESCAPED)) {
    const alive = (observer.snap.players.find((p) => p.id === tab.id)?.flags ?? 0) & PF_ALIVE;
    verdict('w', !alive, `coming back once caught, in a new tab of the same browser: ${alive ? 'ALIVE' : 'only watching'}`);
  }
  tab.close();
  cheater.close();
  await sleep(10500);
  const events = observer.events.length;
  // Wherever the server puts them now is not where they went.
  stretches.push([]);
  cheater = await join('someone new', token, browser);
  stretches.push([]);
  await sleep(300);
  if (observer.snap.phase !== ROUND) return say('(v) the round was over before it could be tried');
  const later = seen() & PF_ALIVE;
  const told = observer.events.slice(events).filter((e) => e.kind === JOINED).length;
  verdict('v', !atOnce && !later && told === 0 && !(cheater.me().flags & PF_ALIVE),
    `coming back once caught, on the same session: ${atOnce ? 'ALIVE' : 'still caught'} at once, ${later ? 'ALIVE' : 'only watching'} after their place was given up`);
}

/** What players' browsers tell each other to set up voice goes through the server, which must not take a cheater's word for anything. */
async function signalAttacks() {
  const c = await join('cheater', cheater.token);
  const bytes = (text) => new TextEncoder().encode(text);
  const got = () => observer.signals.splice(0);
  got();

  // (m) Another's name can only go into the payload; and what is meant for one player goes to no other.
  c.send(encodeSignal(observer.id, [SIGNAL_FROM, observer.id, ...bytes('forged')]));
  c.send(encodeSignal(observer.id, bytes('own')));
  await until('the signals', () => observer.signals.length === 2, 3000).catch(() => {});
  const named = got();
  verdict('m', named.length === 2 && named.every((s) => s.from === c.id) && named[1].text === 'own' && c.signals.length === 0,
    `forged sender: ${named.length} arrived, all from player ${[...new Set(named.map((s) => s.from))]} (want ${c.id}), ${c.signals.length} came back`);

  // (n) To nobody, to everybody one could think of, and to oneself.
  for (let to = 0; to < 256; to += to < 8 ? 1 : 31) if (to !== observer.id) c.send(encodeSignal(to, bytes('nobody')));
  await sleep(500);
  verdict('n', c.closed === null && !observer.closed && got().length === 0 && c.signals.length === 0,
    `to players who do not exist, and to themselves: ${c.signals.length} came back, close ${c.closed} (want none)`);

  // (o) A flood: what gets through is the allowance, and the cheater's place in the game is not touched by it.
  await sleep(9000);
  const size = 1000;
  const from = performance.now();
  for (let i = 0; i < 2000; i++) c.send(encodeSignal(observer.id, new Uint8Array(size)));
  const tickThen = observer.snap.tick;
  await sleep(1500);
  const seconds = (performance.now() - from) / 1000;
  const most = 120 + 15 * (seconds + 1);
  const flooded = got().length;
  verdict('o', flooded >= 100 && flooded <= most && !observer.closed && observer.snap.tick - tickThen >= 30,
    `2000 signals at once: ${flooded} got through (at most ${Math.floor(most)}), the observer played on for ${observer.snap.tick - tickThen} ticks`);

  // (p) One byte more than is allowed.
  await sleep(4000);
  got();
  c.send(encodeSignal(observer.id, new Uint8Array(MAX_SIGNAL + 1)));
  await until('the close after too big a signal', () => c.closed !== null, 3000).catch(() => {});
  verdict('p', c.closed === 1009 && !observer.closed && got().length === 0, `${MAX_SIGNAL + 1} bytes: closed with ${c.closed} (want 1009)`);
  c.close();

  // (q) Before joining.
  const stranger = new Client('stranger');
  stranger.ws.onopen = () => stranger.send(encodeSignal(observer.id, bytes('hello')));
  await until('the close after a signal from a stranger', () => stranger.closed !== null, 3000).catch(() => {});
  verdict('q', stranger.closed === 1008 && got().length === 0, `before joining: closed with ${stranger.closed} (want 1008)`);
  stranger.close();
}

async function bothJoin() {
  // The same players come back every round. Under new tokens they would find their own places still taken: whoever was
  // caught is kept until the results are over.
  observer = await join('observer', observer?.token);
  const strangers = decodeRoster(observer.roster).some((p) => p.id !== observer.id && p.name !== 'cheater');
  if (!cheater || strangers) refuseIfOccupied(observer.roster, observer.id, HOST, FORCE);
  cheater = await join('cheater', cheater?.token, cheater?.browser);
  observer.onSnapshot = record;
  observer.onMaze = () => stretches.push([]);
  // A round just left behind ends by itself.
  await until('the lobby', () => observer.snap.phase === LOBBY && cheater.snap.phase === LOBBY && cheater.me(), 60000);
}

async function start() {
  observer.send(new Uint8Array([START]));
  await until('the round', () => observer.snap.phase === ROUND && cheater.snap.phase === ROUND, 15000);
  say('round open');
}

async function main() {
  await bothJoin();
  // Timed from the start, so that timer lateness does not slow the inputs below 30 Hz.
  const from = performance.now();
  let sent = 0;
  setInterval(() => {
    const owed = Math.floor(((performance.now() - from) * 30) / 1000);
    for (sent = Math.max(sent, owed - 4); sent < owed; sent++) tick();
  }, 4);
  still();
  await lobbyAttacks();
  for (let round = 1; ; round++) {
    await start();
    try {
      const spot = verdicts.has('j') ? null : behindWall();
      if (spot) await throughWall(spot);
      if (!verdicts.has('k')) await releaseAttack();
      if (!verdicts.has('l')) await exitAttack();
      if (['d', 'r', 's', 't', 'u', 'v', 'w'].some((letter) => !verdicts.has(letter))) await beCaught();
    } catch (e) {
      if (!(e instanceof Caught)) throw e;
      still();
    }
    if ((!verdicts.has('v') || !verdicts.has('w')) && caught() && observer.snap.phase === ROUND) await comeBack();
    const open = ['j', 'k', 'l', 'd', 'r', 's', 't', 'u', 'v', 'w'].filter((letter) => !verdicts.has(letter));
    if (!open.length || round === ROUNDS) break;
    say(`still to be tried: ${open.map((letter) => `(${letter})`).join(' ')}; on to another maze`);
    observer.close();
    cheater.close();
    // The server gives up on the observer after 10 s, and with that on the round.
    await sleep(13000);
    await bothJoin();
  }
  if (!verdicts.has('j')) unproven('j', throughWallUnproven(attempts));

  // What follows is about connections; where a player is put after it is not the cheater's doing.
  observer.onSnapshot = () => {};

  // (g) Another Hello, with another token, on a connection that already has a player.
  cheater.send(encodeHello('other', newToken()));
  await until('the close after a second Hello', () => cheater.closed !== null, 3000).catch(() => {});
  verdict('g', cheater.closed === 1008 && !observer.closed,
    `second Hello with another token: closed with ${cheater.closed} (want 1008)`);
  clearInterval(cheater.pings);

  // (h) Garbage, from a player and from a stranger.
  const garbage = () => crypto.getRandomValues(new Uint8Array(64)).fill(0xee, 0, 1);
  const back = await join('cheater', cheater.token);
  back.send(garbage());
  const stranger = new Client('stranger');
  stranger.ws.onopen = () => stranger.send(garbage());
  await until('the closes after garbage', () => back.closed !== null && stranger.closed !== null, 3000).catch(() => {});
  verdict('h', back.closed === 1008 && stranger.closed === 1008,
    `garbage bytes: player closed with ${back.closed}, stranger with ${stranger.closed} (want 1008)`);
  back.close();
  stranger.close();

  await signalAttacks();

  const tickThen = observer.snap.tick;
  await sleep(1000);
  const page = await fetch(`http://${HOST}/`).then((r) => r.status, () => 'no answer');
  const up = !observer.closed && observer.snap.tick > tickThen && page === 200;
  const all = Math.max(...stretches.map(topSpeed)), walls = stretches.reduce((n, p) => n + wallHits(p), 0);
  say(`in all, ${stretches.flat().length} positions seen by the observer: top ${m(all)} m/s, ${walls} in walls; `
    + `server ${up ? 'up' : 'DOWN'} (GET / ${page})`);

  console.log('\nVerdicts:');
  for (const letter of LETTERS) {
    const v = verdicts.get(letter) ?? { ok: false, text: 'could not be tried' };
    console.log(`  (${letter}) ${v.unproven ? 'NOT PROVEN' : v.ok ? 'PASS' : 'FAIL'}  ${v.text}`);
  }
  const ok = up && all <= LIMIT && !walls && [...LETTERS].every((letter) => verdicts.get(letter)?.ok);
  console.log(ok ? 'cheat check ok' : 'cheat check FAILED');
  observer.close();
  return ok ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`cheat check FAILED: ${err.message}`);
    process.exit(1);
  },
);
