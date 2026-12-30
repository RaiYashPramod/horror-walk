#!/usr/bin/env node
// Bot clients for a running mall-server (Node >= 22, no dependencies).
//
//   node tools/bot.mjs N [--latency MS] [--jitter MS] [--seconds S] [--stall MS] [--escape-within S] [--mash N] [--press P] [--late S] [--force]
//
// N bots join and press Start whenever the game is in its lobby. In a round they wander about until
// they see a breaker that has not been thrown, hold Interact by it, and make for the exit once that is
// open. They send 30 inputs a second. --latency delays everything they send and receive by that much each way, give or take
// --jitter. The server is MALL_HOST:MALL_PORT, else 127.0.0.1:8787.
//
// Taken hold of, the first --mash of them (all) press P times a second (8) to break free, and the others do nothing.
// With --late the last of them joins only S seconds after the others, and has to find itself alive in the round if one is on.
//
// --stall holds back everything the bots send for that long, once, halfway through the run, and
// then lets it all go at once, as TCP does after losing a packet. After it, seq - ack must be back
// to 2 or less within 2 s and stay there for a second. Both are taken at the socket, the newest
// seq written to it and the ack as it arrives, so the simulated latency does not count: what is
// left is the inputs waiting in the server, plus the real round trip if it is on another machine.
//
// Exits 1 if a socket closes that should not have, snapshots stray outside 13-17 Hz, inputs still
// wait after a stall, the exit has been open for --escape-within seconds (90) in a round that goes on
// without a bot having got out, or the server cannot be reached; 2 if somebody was there before the bots, unless given --force. A bot turned away because the lobby is full is not a failure.

import { BREAKER_REACH, distance, Maze, passed, yawTo } from './lib/maze.mjs';
import {
  SNAPSHOT, WELCOME, ROSTER, PONG, RESULTS, REJECT, EVENT, MAP_DATA, START, BREAKER_THROWN, CAUGHT, ESCAPED, EXIT_OPEN, PF_ALIVE, PF_ESCAPED, PF_HELD,
  BTN_SPRINT, BTN_CROUCH, BTN_INTERACT, BTN_FLASH, BTN_STRUGGLE, PHASES, OUTCOMES,
  newToken, encodeHello, encodeInput, encodePing, decodeResults, decodeSnapshot, MapReader,
} from './lib/proto.mjs';
import { refuseIfFull, refuseIfOccupied } from './lib/occupied.mjs';

const RATE_WINDOW_MS = 5000;
const STALL_MAX_GAP = 2, STALL_SETTLE_MS = 2000, STALL_HOLD_MS = 1000;

function usage() {
  console.error('usage: node tools/bot.mjs N [--latency MS] [--jitter MS] [--seconds S] [--stall MS] [--escape-within S] [--mash N] [--press P] [--late S] [--force]');
  process.exit(2);
}

function arguments_() {
  const [count, ...rest] = process.argv.slice(2).filter((a) => a !== '--force');
  const opts = { count: Number(count), latency: 0, jitter: 0, seconds: 30, stall: 0, 'escape-within': 90, mash: Infinity, press: 8, late: 0 };
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i].replace(/^--/, '');
    const value = Number(rest[i + 1]);
    if (!['latency', 'jitter', 'seconds', 'stall', 'escape-within', 'mash', 'press', 'late'].includes(name) || !Number.isFinite(value) || value < 0) usage();
    opts[name] = value;
  }
  if (!Number.isInteger(opts.count) || opts.count < 1) usage();
  if (opts.stall > 0 && opts.seconds * 500 < opts.stall + STALL_SETTLE_MS + STALL_HOLD_MS + 500) {
    console.error('--stall needs a longer run: half of --seconds must hold the stall and 3.5 s more');
    process.exit(2);
  }
  return opts;
}

const opts = arguments_();
const url = `ws://${process.env.MALL_HOST ?? '127.0.0.1'}:${process.env.MALL_PORT ?? '8787'}/ws`;
const force = process.argv.includes('--force');
const started = performance.now();
const stamp = () => `${((performance.now() - started) / 1000).toFixed(1)}s`;
let ending = false;
/** When this round began, and how many seconds into each one somebody was first caught. */
let roundAt = null;
const firstCatches = [];
/** When the exit of this round opened, until somebody is out. */
let exitOpenAt = null;

const stallFrom = started + opts.seconds * 500;
const stallTo = stallFrom + opts.stall;

/**
 * A one-way link: everything put on it happens later, in the order it was put, as over TCP. If it
 * `stalls`, nothing put on it during the stall happens before the stall is over.
 */
function link(stalls) {
  const queue = [];
  let last = 0;
  let timer = null;
  const deliver = () => {
    timer = null;
    while (queue.length > 0 && queue[0].due <= performance.now()) queue.shift().action();
    // A timer may fire a little early, and one timer for the head keeps the order.
    if (queue.length > 0 && timer === null) timer = setTimeout(deliver, Math.max(0, queue[0].due - performance.now()));
  };
  return (action) => {
    const wait = Math.max(0, opts.latency + (Math.random() * 2 - 1) * opts.jitter);
    const now = performance.now();
    const held = stalls && opts.stall > 0 && now >= stallFrom && now < stallTo;
    if (wait === 0 && queue.length === 0 && !held) return action();
    last = Math.max(last, now + wait, held ? stallTo : 0);
    queue.push({ due: last, action });
    if (timer === null) timer = setTimeout(deliver, Math.max(0, last - now));
  };
}

class Bot {
  constructor(n) {
    Object.assign(this, {
      n, id: null, rejected: null, failures: [], phase: null,
      seq: 0, ack: 0, snapshots: 0, ratedFrom: null, windowFrom: null, inWindow: 0,
      minHz: Infinity, maxHz: 0, lastSnapshot: null, rtts: [], viewTick: 0, pressedStart: 0,
      yaw: 0, mz: 0, buttons: 0, turnAt: 0, rounds: 0, throws: 0, escapes: 0, caught: 0, timeouts: 0, grabs: 0, freed: 0, held: false, late: false,
      madeAt: performance.now(), maps: new MapReader(), maze: null, snap: null, goal: null, route: [], stuckAt: 0, searchFrom: 0,
      written: 0, gaps: [], unjudged: false, reporter: 0, onFirst: () => {},
    });
    this.up = link(true);
    this.down = link(false);
    this.ws = new WebSocket(url);
    this.ws.binaryType = 'arraybuffer';
    this.ws.onopen = () => this.hello();
    this.ws.onerror = () => {};
    this.ws.onmessage = (e) => {
      const m = new DataView(e.data);
      this.onFirst(m);
      this.measure(m);
      this.down(() => this.receive(m));
    };
    this.ws.onclose = (e) => this.down(() => this.closed(e.code));
  }

  fail(what) {
    if (this.failures.includes(what)) return;
    this.failures.push(what);
    console.error(`${stamp()} bot${this.n}: ${what}`);
  }

  send(bytes, seq = this.written) {
    this.up(() => {
      if (this.ws.readyState !== WebSocket.OPEN) return;
      this.ws.send(bytes);
      this.written = seq;
    });
  }

  /** Once the stall is over, notes how many inputs written to the socket a snapshot leaves out. */
  measure(m) {
    const now = performance.now();
    if (opts.stall === 0 || ending || now < stallTo || m.getUint8(0) !== SNAPSHOT) return;
    // The server applies nothing for a player who is out of the round, so there is nothing to see.
    const { phase, players, ack } = decodeSnapshot(m);
    const flags = players.find((p) => p.id === this.id)?.flags ?? 0;
    if (phase === 3 || (phase === 2 && !(flags & PF_ALIVE))) this.unjudged = true;
    if (!this.unjudged) this.gaps.push({ after: now - stallTo, gap: this.written - ack });
  }

  /** When, in ms after the stall, seq - ack came down for at least a second; null if it did not. */
  settledAfter() {
    let since = null;
    for (const { after, gap } of this.gaps) {
      if (gap > STALL_MAX_GAP) since = null;
      else since ??= after;
      if (since !== null && after - since >= STALL_HOLD_MS) return since;
    }
    return null;
  }

  stallSummary() {
    if (opts.stall === 0) return '';
    const at = (ms) => this.gaps.find((g) => g.after >= ms)?.gap ?? '-';
    const late = this.gaps.filter((g) => g.after >= STALL_SETTLE_MS).map((g) => g.gap);
    const settled = this.settledAfter();
    return `stall ${opts.stall} ms: seq - ack ${at(0)} at once, ${at(500)} at 0.5 s, ${at(1000)} at 1 s, `
      + `${at(2000)} at 2 s, at most ${late.length ? Math.max(...late) : '-'} after; `
      + (settled !== null ? `settled in ${settled.toFixed(0)} ms, ` : this.unjudged ? 'NOT JUDGED: out of the round, ' : 'never settled, ');
  }

  hello() {
    this.send(encodeHello(`bot${this.n}`, newToken()));
  }

  closed(code) {
    this.gone = true;
    if (!ending && this.rejected === null) this.fail(`socket closed unexpectedly (${code})`);
  }

  receive(m) {
    if (ending) return;
    const now = performance.now();
    switch (m.getUint8(0)) {
      case WELCOME:
        this.id = m.getUint8(2);
        this.joinedAt = now;
        break;
      case REJECT:
        this.rejected = m.getUint8(1);
        if (this.rejected !== 1) this.fail(`rejected with reason ${this.rejected}`);
        break;
      case PONG:
        this.rtts.push(((now >>> 0) - m.getUint32(5, true)) >>> 0);
        break;
      case RESULTS: {
        this.rounds += 1;
        if (this.n !== this.reporter) break;
        const { rows, teamScore } = decodeResults(m);
        console.error(`${stamp()} results ${rows.map((p) => `${p.id}:${OUTCOMES[p.outcome]}:${p.secondsLeft}`).join(' ')} team ${teamScore}`);
        break;
      }
      case SNAPSHOT:
        this.snapshot(m, now);
        break;
      case MAP_DATA:
        this.map(m);
        break;
      case EVENT:
        this.event(m);
        break;
    }
  }

  map(m) {
    try {
      const map = this.maps.add(m);
      if (!map) return;
      this.maze = new Maze(map);
      this.goal = null;
      if (this.n === this.reporter) console.error(`${stamp()} maze ${map.w} x ${map.h}, seed ${map.seed}`);
    } catch (e) {
      this.fail(e.message);
    }
  }

  event(m) {
    const [kind, a] = [m.getUint8(1), m.byteLength > 2 ? m.getUint8(2) : 0];
    if (kind === BREAKER_THROWN && m.getUint8(3) === this.id) this.throws += 1;
    if (kind === ESCAPED && a === this.id) this.escapes += 1;
    // Whoever is still inside at the end is caught too.
    if (kind === CAUGHT && a === this.id) this.snap?.timeLeft <= 1 ? (this.timeouts += 1) : (this.caught += 1);
    if (this.n !== this.reporter) return;
    if (kind === BREAKER_THROWN) console.error(`${stamp()} breaker ${a} thrown by player ${m.getUint8(3)}`);
    if (kind === EXIT_OPEN) {
      exitOpenAt = performance.now();
      console.error(`${stamp()} exit open`);
    }
    if (kind === ESCAPED) {
      exitOpenAt = null;
      console.error(`${stamp()} player ${a} escaped with ${m.getUint16(3, true)} s left`);
    }
    if (kind === CAUGHT) {
      const into = roundAt === null ? null : (performance.now() - roundAt) / 1000;
      if (into !== null && this.snap?.timeLeft > 1) firstCatches.push(into);
      roundAt = null;
      console.error(`${stamp()} player ${a} caught${into === null ? '' : `, the first, ${into.toFixed(1)} s into the round`}`);
    }
  }

  snapshot(m, now) {
    this.snap = decodeSnapshot(m);
    this.viewTick = this.snap.tick;
    const { phase } = this.snap;
    if (phase !== this.phase && this.n === this.reporter) console.error(`${stamp()} phase ${PHASES[phase]}`);
    if (phase === 2 && this.phase !== 2 && this.n === this.reporter) roundAt = now;
    this.phase = phase;
    if (this.late && phase === 2) this.cameLate();
    this.grip();
    if (phase !== 2 && this.n === this.reporter) exitOpenAt = null;
    this.ack = Math.max(this.ack, this.snap.ack);
    this.lastSnapshot = now;
    // The first second, while the connection settles, is not rated.
    if (now - this.joinedAt < 1000) return;
    if (this.ratedFrom === null) {
      this.ratedFrom = this.windowFrom = now;
      return;
    }
    this.snapshots += 1;
    this.inWindow += 1;
    if (now - this.windowFrom >= RATE_WINDOW_MS) {
      this.rate((this.inWindow * 1000) / (now - this.windowFrom));
      this.windowFrom = now;
      this.inWindow = 0;
    }
  }

  /** The first it sees of a round that was on when it came. Once somebody is out it could only watch. */
  cameLate() {
    this.late = false;
    const { players, timeLeft } = this.snap;
    const alive = ((players.find((p) => p.id === this.id)?.flags ?? 0) & PF_ALIVE) !== 0;
    console.error(`${stamp()} bot${this.n} came into the round with ${timeLeft} s left, ${alive ? 'alive' : 'to watch'}`);
    if (!alive && !players.some((p) => p.flags & PF_ESCAPED)) this.fail('came into a round and was not alive in it');
  }

  /** Counts how often it was taken hold of and how often it broke free. */
  grip() {
    const flags = this.snap.players.find((p) => p.id === this.id)?.flags ?? 0;
    const held = (flags & PF_HELD) !== 0;
    if (held && !this.held) this.grabs += 1;
    if (!held && this.held && flags & PF_ALIVE) this.freed += 1;
    if (held !== this.held) console.error(`${stamp()} bot${this.n} ${held ? 'is held' : flags & PF_ALIVE ? 'broke free' : 'did not break free'}`);
    this.held = held;
  }

  /** Presses are spread evenly over the second, the button up again by the next input. */
  struggle() {
    const beat = (n) => Math.floor((n * opts.press) / 30);
    const press = this.n < opts.mash && beat(this.seq) !== beat(this.seq - 1);
    Object.assign(this, { mz: 0, buttons: press ? BTN_STRUGGLE : 0, goal: null });
  }

  rate(hz) {
    this.minHz = Math.min(this.minHz, hz);
    this.maxHz = Math.max(this.maxHz, hz);
    if (hz < 13 || hz > 17) this.fail(`snapshots at ${hz.toFixed(2)} Hz`);
  }

  /** The rate from the first rated snapshot to the last. */
  overallHz() {
    const seconds = (this.lastSnapshot - this.ratedFrom) / 1000;
    return this.ratedFrom !== null && seconds > 0 ? this.snapshots / seconds : null;
  }

  /** At the end: a run too short for a whole window is still rated. */
  finish() {
    if (this.rejected !== null) return;
    if (this.id === null) return this.fail(`never joined ${url}`);
    const hz = this.overallHz();
    if (hz === null) this.fail('too short to rate snapshots');
    else if (hz < 13 || hz > 17) this.fail(`snapshots at ${hz.toFixed(2)} Hz overall`);
    if (opts.stall > 0) {
      const settled = this.settledAfter();
      if (settled === null ? !this.unjudged : settled > STALL_SETTLE_MS) {
        this.fail(`seq - ack not back to ${STALL_MAX_GAP} within ${STALL_SETTLE_MS / 1000} s of the stall`);
      }
    }
  }

  playing() {
    return this.id !== null && !this.gone && this.ws.readyState === WebSocket.OPEN;
  }

  /** One 30 Hz input: toward whatever there is to do, or a new heading, pace and stance now and then. */
  input(now) {
    if (!this.playing()) return;
    const me = this.snap?.players.find((p) => p.id === this.id);
    if (this.held) this.struggle();
    else if (!this.maze || this.phase !== 2 || !me || !(me.flags & PF_ALIVE)) this.fidget(now);
    else this.explore(now, me);
    this.send(encodeInput({ seq: ++this.seq, viewTick: this.viewTick, mz: this.mz, yaw: this.yaw, buttons: this.buttons }), this.seq);
  }

  fidget(now) {
    if (now < this.turnAt) return;
    this.turnAt = now + 1000 + Math.random() * 2000;
    this.yaw = Math.floor(Math.random() * 65536);
    this.mz = Math.random() < 0.8 ? 127 : 0;
    const stance = Math.random();
    this.buttons = stance < 0.15 ? BTN_SPRINT : stance < 0.3 ? BTN_CROUCH : 0;
    if (Math.random() < 0.3) this.buttons |= BTN_FLASH;
  }

  explore(now, me) {
    const { maze, snap } = this;
    const left = maze.breakers.filter((_, i) => !((snap.breakers >> i) & 1));
    const wanted = snap.doors.exit ? null : left.find((b) => maze.sees(me, b, snap.doors));
    if (wanted && distance(me, wanted) < BREAKER_REACH - 0.3) {
      Object.assign(this, { mz: 0, yaw: yawTo(me, wanted), buttons: BTN_INTERACT, goal: null });
      return;
    }
    if (now >= this.searchFrom) {
      if (snap.doors.exit && (this.goal?.kind !== 'exit' || now > this.stuckAt)) this.head(now, 'exit', maze.exit[0], maze.wayOut(me, snap.doors));
      else if (wanted && this.goal?.at !== wanted) this.head(now, 'breaker', wanted, maze.path(me, wanted, snap.doors, 0.8));
      else if (!this.goal || now > this.stuckAt) {
        const to = maze.floor[Math.floor(Math.random() * maze.floor.length)];
        this.head(now, 'wander', to, maze.path(me, to, snap.doors, 0.8));
      }
    }
    if (passed(this.route, me, this.goal?.kind === 'exit')) this.stuckAt = now + 5000;
    if (!this.route.length) {
      this.goal = null;
      this.mz = 0;
      return;
    }
    Object.assign(this, { mz: 127, yaw: yawTo(me, this.route[0]), buttons: BTN_FLASH | (this.n % 2 ? BTN_SPRINT : 0) });
  }

  /** Sets off along `route`. A search that found none went through the whole maze, so the next one waits. */
  head(now, kind, at, route) {
    this.goal = route && { kind, at };
    this.route = route ?? [];
    this.stuckAt = now + 5000;
    if (!route) this.searchFrom = now + 2000;
  }

  everySecond(now) {
    if (!this.playing()) return;
    this.send(encodePing(this.seq, now >>> 0));
    if (this.phase === 0 && now - this.joinedAt > 1000 && now - this.pressedStart > 3000) {
      this.pressedStart = now;
      this.send(new Uint8Array([START]));
    }
  }

  /** Whether it has heard from the server lately enough. */
  watch(now) {
    if (this.gone || this.rejected !== null) return;
    if (this.id === null) {
      if (now - this.madeAt > 10000) this.fail(`no Welcome from ${url}`);
    } else if (now - (this.lastSnapshot ?? this.joinedAt) > 2000) {
      this.fail('no snapshot for 2 s');
    }
  }

  summary() {
    if (this.rejected !== null) return `bot${this.n}: Reject ${this.rejected}`;
    if (this.id === null) return `bot${this.n}: never joined`;
    const hz = this.overallHz() ?? 0;
    const sorted = this.rtts.toSorted((a, b) => a - b);
    const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? '-';
    return `bot${this.n}: player ${this.id}, ${this.seq} inputs, ack ${this.ack}, `
      + `snapshots ${hz.toFixed(2)} Hz (5 s windows ${this.minHz === Infinity ? '-' : this.minHz.toFixed(1)}-${this.maxHz.toFixed(1)}), `
      + `rtt median ${at(0.5)} ms p99 ${at(0.99)} ms, ${this.rounds} results, ${this.throws} breakers, ${this.escapes} escapes, ${this.grabs} grabs, ${this.freed} broken free of, ${this.caught} caught, ${this.timeouts} timeouts, `
      + this.stallSummary()
      + (this.failures.length ? `FAILED: ${this.failures.join('; ')}` : 'ok');
  }
}

/** Resolves once the first bot knows that it is alone, or cannot get in at all, which is reported at the end. */
function alone(bot) {
  let id = null;
  return new Promise((done) => {
    bot.onFirst = (m) => {
      const type = m.getUint8(0);
      if (type === WELCOME) id = m.getUint8(2);
      else if (type === REJECT && m.getUint8(1) === 1) refuseIfFull(url, force);
      else if (type === ROSTER && id !== null) refuseIfOccupied(m, id, url, force);
      else return;
      if (type === WELCOME) return;
      bot.onFirst = () => {};
      done();
    };
    bot.ws.addEventListener('close', done);
    setTimeout(done, 5000);
  });
}

const bots = [new Bot(0)];
await alone(bots[0]);
const atOnce = opts.late > 0 ? opts.count - 1 : opts.count;
for (let n = 1; n < atOnce; n++) bots.push(new Bot(n));
if (opts.late > 0) setTimeout(() => bots.push(Object.assign(new Bot(opts.count - 1), { late: true })), opts.late * 1000);
// Phases and results are printed once, by the first bot to be let in.
const elect = () => {
  const first = bots.find((b) => b.id !== null)?.n;
  for (const b of bots) b.reporter = first;
};

// Inputs are timed from the start, so that timer lateness does not slow them below 30 Hz.
let sent = 0;
const inputs = setInterval(() => {
  elect();
  const now = performance.now();
  const owed = Math.floor(((now - started) * 30) / 1000);
  // After a stall only a few are made up.
  sent = Math.max(sent, owed - 4);
  for (; sent < owed; sent++) for (const b of bots) b.input(now);
}, 5);

const seconds = setInterval(() => {
  const now = performance.now();
  for (const b of bots) {
    b.everySecond(now);
    b.watch(now);
  }
  if (exitOpenAt !== null && now - exitOpenAt > opts['escape-within'] * 1000) {
    bots.find((b) => b.n === b.reporter)?.fail(`nobody got out in ${opts['escape-within']} s of open exit`);
  }
}, 1000);

setTimeout(() => {
  ending = true;
  clearInterval(inputs);
  clearInterval(seconds);
  for (const b of bots) {
    b.finish();
    console.log(b.summary());
    b.ws.close();
  }
  const sum = (what) => bots.reduce((n, b) => n + b[what], 0);
  console.log(`all bots: ${sum('throws')} breakers, ${sum('escapes')} escapes, ${sum('grabs')} grabs, ${sum('freed')} broken free of, ${sum('caught')} caught, ${sum('timeouts')} timeouts, ${Math.max(...bots.map((b) => b.rounds))} rounds finished`);
  console.log(`first catch of a round, seconds into it: ${firstCatches.map((s) => s.toFixed(1)).join(', ') || 'none'}`);
  const failed = bots.some((b) => b.failures.length > 0);
  console.log(failed ? 'FAILED' : 'ok');
  process.exitCode = failed ? 1 : 0;
  setTimeout(() => process.exit(), 500);
}, opts.seconds * 1000);
