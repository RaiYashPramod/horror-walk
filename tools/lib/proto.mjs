// What the Node tools share of the wire protocol (shared/protocol.md). Numbers are little-endian.

export const HELLO = 1, INPUT = 2, PING = 3, START = 4, SIGNAL_TO = 5;
export const WELCOME = 0x81, SNAPSHOT = 0x82, EVENT = 0x83, ROSTER = 0x84, PONG = 0x85, RESULTS = 0x86, REJECT = 0x87,
  MAP_DATA = 0x89, SIGNAL_FROM = 0x8a;
/** The longest payload of a Signal. */
export const MAX_SIGNAL = 16384;
export const VERSION = 3;
export const CAUGHT = 1, ESCAPED = 2, BREAKER_THROWN = 3, EXIT_OPEN = 4, LIGHTS_FAIL = 5, COUNTDOWN = 6, JOINED = 7;
/** Flags of a player in a Snapshot. */
export const PF_ALIVE = 1, PF_ESCAPED = 16, PF_CAUGHT = 32, PF_CONNECTED = 64, PF_HELD = 128;
/** Positions are sent in steps of 1/400 m. */
export const UNITS_PER_M = 400;
/** A breaker is thrown by holding Interact for this many ticks. */
export const HOLD_TICKS = 60;
/** A held player has so long to break free, by so many presses at the first grab of a round and at the second. */
export const STRUGGLE_TICKS = 120, STRUGGLE_PRESSES = [16, 26];
/** Sizes in a Snapshot. */
const HEADER = 19, PLAYER = 14;
export const PHASES = ['Lobby', 'Countdown', 'Round', 'Results'];
export const OUTCOMES = ['InLobby', 'Inside', 'Escaped', 'Caught', 'Spectating'];
export const BTN_SPRINT = 1, BTN_CROUCH = 2, BTN_INTERACT = 4, BTN_FLASH = 8, BTN_STRUGGLE = 16;

export const newToken = () => crypto.getRandomValues(new Uint8Array(16));

/** `browser` is another 16 bytes, the same for every tab of one. */
export function encodeHello(name, token, browser = newToken()) {
  const text = new TextEncoder().encode(name);
  return new Uint8Array([HELLO, VERSION, ...token, ...browser, text.length, ...text]);
}

export function encodeInput({ seq, viewTick = 0, mx = 0, mz = 0, yaw = 0, pitch = 0, buttons = 0 }) {
  const v = new DataView(new ArrayBuffer(16));
  v.setUint8(0, INPUT);
  v.setUint32(1, seq, true);
  v.setUint32(5, viewTick, true);
  v.setInt8(9, mx);
  v.setInt8(10, mz);
  v.setUint16(11, yaw, true);
  v.setInt16(13, pitch, true);
  v.setUint8(15, buttons);
  return new Uint8Array(v.buffer);
}

export const encodeSignal = (to, payload) => new Uint8Array([SIGNAL_TO, to, ...payload]);

export function encodePing(nonce, clientMs) {
  const v = new DataView(new ArrayBuffer(9));
  v.setUint8(0, PING);
  v.setUint32(1, nonce, true);
  v.setUint32(5, clientMs, true);
  return new Uint8Array(v.buffer);
}

/** The players in a Roster; `m` is a DataView of the whole message. */
export function decodeRoster(m) {
  const players = [];
  for (let i = 0, at = 2; i < m.getUint8(1); i++) {
    const length = m.getUint8(at + 1);
    const name = new TextDecoder().decode(new Uint8Array(m.buffer, m.byteOffset + at + 2, length));
    players.push({ id: m.getUint8(at), name });
    at += 2 + length;
  }
  return players;
}

/** A Snapshot; `m` is a DataView of the whole message. */
export function decodeSnapshot(m) {
  const metres = (at) => m.getInt16(at, true) / UNITS_PER_M;
  const players = [];
  for (let i = 0; i < m.getUint8(HEADER - 1); i++) {
    const at = HEADER + i * PLAYER;
    players.push({
      id: m.getUint8(at), flags: m.getUint8(at + 1), x: metres(at + 3), z: metres(at + 5),
      grabs: m.getUint8(at + 11), struggle: m.getUint8(at + 12), struggleLeft: m.getUint8(at + 13),
    });
  }
  const flagsAt = HEADER + players.length * PLAYER;
  const entity = m.getUint8(flagsAt) & 1 ? { state: m.getUint8(flagsAt + 1), x: metres(flagsAt + 3), z: metres(flagsAt + 5) } : null;
  const doors = m.getUint8(11);
  return {
    tick: m.getUint32(1, true), phase: m.getUint8(5), timeLeft: m.getUint16(6, true), lightStage: m.getUint8(8),
    breakers: m.getUint8(9), needed: m.getUint8(10), doors: { gate: (doors & 1) !== 0, exit: (doors & 2) !== 0 },
    hold: m.getUint8(12), ack: m.getUint32(13, true), players, entity,
  };
}

/** The rows of a Results, and the team's score. */
export function decodeResults(m) {
  const rows = [];
  for (let i = 0, at = 2; i < m.getUint8(1); i++, at += 4) {
    rows.push({ id: m.getUint8(at), outcome: m.getUint8(at + 1), secondsLeft: m.getUint16(at + 2, true) });
  }
  return { rows, teamScore: m.getUint16(m.byteLength - 2, true) };
}

/** Collects MapData messages, which the server sends in order. */
export class MapReader {
  parts = [];

  /** The map that `m` completes, as `{ seed, w, h, rooms, cells }` with `cells` a string row by row, or null. Throws if it is corrupt. */
  add(m) {
    const [part, parts] = [m.getUint8(1), m.getUint8(2)];
    if (part === 0) this.parts = [];
    if (part !== this.parts.length || part >= parts) throw new Error(`MapData part ${part} of ${parts} after ${this.parts.length}`);
    this.parts.push(m);
    if (this.parts.length < parts) return null;
    const head = this.parts[0];
    const [w, h, n] = [head.getUint16(11, true), head.getUint16(13, true), head.getUint8(15)];
    const rooms = Array.from({ length: n }, (_, i) => {
      const at = 16 + i * 8;
      return {
        id: head.getUint8(at), kind: head.getUint8(at + 1), c: head.getUint16(at + 2, true), r: head.getUint16(at + 4, true),
        w: head.getUint8(at + 6), h: head.getUint8(at + 7),
      };
    });
    let cells = '';
    this.parts.forEach((p, i) => {
      for (let at = i ? 3 : 16 + n * 8; at < p.byteLength; at += 2) {
        if (p.getUint8(at) === 0) throw new Error('an empty run in MapData');
        cells += String.fromCharCode(p.getUint8(at + 1)).repeat(p.getUint8(at));
      }
    });
    if (cells.length !== w * h) throw new Error(`MapData has ${cells.length} cells, not ${w} x ${h}`);
    this.parts = [];
    return { seed: head.getBigUint64(3, true), w, h, rooms, cells };
  }
}

/** The MapData messages for `rows`, of at most `limit` bytes each; more than that if `atLeast` asks for more parts. */
export function encodeMap({ seed = 0, rows, rooms = [] }, { limit = 16384, atLeast = 1 } = {}) {
  const [w, h] = [rows[0].length, rows.length];
  const head = new DataView(new ArrayBuffer(13 + rooms.length * 8));
  head.setBigUint64(0, BigInt(seed), true);
  head.setUint16(8, w, true);
  head.setUint16(10, h, true);
  head.setUint8(12, rooms.length);
  rooms.forEach((room, i) => {
    const at = 13 + i * 8;
    head.setUint8(at, room.id);
    head.setUint8(at + 1, room.kind);
    head.setUint16(at + 2, room.c, true);
    head.setUint16(at + 4, room.r, true);
    head.setUint8(at + 6, room.w);
    head.setUint8(at + 7, room.h);
  });
  const runs = [];
  for (const ch of rows.join('')) {
    const kind = ch.charCodeAt(0);
    if (runs.at(-1) === kind && runs.at(-2) < 255) runs[runs.length - 2] += 1;
    else runs.push(1, kind);
  }
  const room = Math.floor((limit - 3 - head.byteLength) / 2);
  const parts = Math.max(Math.ceil(runs.length / 2 / room), atLeast);
  const size = 2 * Math.ceil(runs.length / 2 / parts);
  return Array.from({ length: parts }, (_, i) =>
    Uint8Array.from([MAP_DATA, i, parts, ...(i ? [] : new Uint8Array(head.buffer)), ...runs.slice(i * size, (i + 1) * size)]));
}
