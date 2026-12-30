// Smoke test against a running, empty mall-server on 127.0.0.1 (Node >= 22). The port is
// MALL_PORT, as for the server, or 8787. Run from anywhere: node tools/smoke.mjs
// Exits 2 if somebody is already there, unless given --force.
import { spawn } from 'node:child_process';
import { refuseIfFull, refuseIfOccupied } from './lib/occupied.mjs';
import { decodeSnapshot, encodeSignal, MAP_DATA, MapReader, PONG, REJECT, ROSTER, SIGNAL_FROM, SNAPSHOT, VERSION, WELCOME } from './lib/proto.mjs';

const PORT = process.env.MALL_PORT ?? '8787';
const HTTP = `http://127.0.0.1:${PORT}/`;
const WS = `ws://127.0.0.1:${PORT}/ws`;
const FORCE = process.argv.includes('--force');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function hello(tokenByte, name) {
  const text = new TextEncoder().encode(name);
  return new Uint8Array([1, VERSION, ...new Uint8Array(32).fill(tokenByte), text.length, ...text]);
}

function input(seq, viewTick, mz) {
  const v = new DataView(new ArrayBuffer(16));
  v.setUint8(0, 2);
  v.setUint32(1, seq, true);
  v.setUint32(5, viewTick, true);
  v.setInt8(10, mz);
  return new Uint8Array(v.buffer);
}

function open() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS);
    const c = { ws, got: [], closed: null, of: (type) => c.got.filter((m) => m.bytes[0] === type) };
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => resolve(c);
    ws.onerror = () => reject(new Error('websocket error'));
    ws.onclose = (e) => { c.closed = e.code; };
    ws.onmessage = (e) => c.got.push({ at: performance.now(), bytes: new Uint8Array(e.data) });
  });
}

function check(ok, what) {
  if (!ok) throw new Error(what);
  console.log('ok -', what);
}

const viewOf = (m) => new DataView(m.bytes.buffer);
const last = (list) => list[list.length - 1];

if (process.argv[2] === 'victim') {
  // The fourth player in its own process, so it can be killed without a close handshake.
  const c = await open();
  c.ws.send(hello(4, 'victim'));
  while (c.of(SNAPSHOT).length === 0) await sleep(10);
  console.log('playing');
  setInterval(() => {}, 1000);
} else {
  let victim;
  try {
    const res = await fetch(HTTP);
    check(res.status === 200, `GET / is 200 (got ${res.status})`);
    check(res.headers.get('content-type') === 'text/html', 'GET / is text/html');
    await res.arrayBuffer();

    const clients = [];
    for (let i = 0; i < 3; i++) {
      const c = await open();
      clients.push(c);
      c.ws.send(hello(i + 1, `bot${i}`));
      await sleep(100);
      if (i === 0) {
        if (c.of(REJECT)[0]?.bytes[1] === 1) refuseIfFull(`port ${PORT}`, FORCE);
        const [welcome] = c.of(WELCOME), [roster] = c.of(ROSTER);
        if (welcome && roster) refuseIfOccupied(viewOf(roster), welcome.bytes[2], `port ${PORT}`, FORCE);
      }
      const types = c.got.map((m) => m.bytes[0]).filter((t) => t !== SNAPSHOT);
      check(types.slice(0, 3).join() === [WELCOME, ROSTER, MAP_DATA].join() && types.slice(3).every((t) => t === MAP_DATA),
        `client ${i} got Welcome, Roster and MapData`);
      const reader = new MapReader();
      const map = c.of(MAP_DATA).map((m) => reader.add(viewOf(m))).at(-1);
      const count = (kind) => map.cells.split(kind).length - 1;
      check(map && count('P') === 4 && count('B') === 3 && count('E') === 4,
        `client ${i} got a whole maze of ${map?.w} x ${map?.h} cells with 4 spawns, 3 breakers and an exit`);
      const w = c.of(WELCOME)[0].bytes;
      check(w.length === 18 && w[1] === VERSION && w[2] === i && w[7] === 30 && w[8] === 15, `client ${i} is player ${i}, 30 Hz ticks, 15 Hz snapshots`);
    }
    victim = spawn(process.execPath, [process.argv[1], 'victim'], { stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise((resolve, reject) => {
      victim.stdout.once('data', resolve);
      victim.once('exit', () => reject(new Error('victim failed to join')));
    });
    check(true, 'a fourth player joined');

    const fifth = await open();
    fifth.ws.send(hello(5, 'fifth'));
    await sleep(300);
    check(fifth.got.length === 1 && fifth.got[0].bytes[0] === REJECT && fifth.got[0].bytes[1] === 1, 'a fifth player is rejected as full');
    check(fifth.closed === 1000, `and closed with 1000 (got ${fifth.closed})`);
    const old = clients[2];
    clients[2] = await open();
    clients[2].ws.send(hello(3, 'bot2'));
    await sleep(300);
    check(clients[2].of(WELCOME)[0]?.bytes[2] === 2 && old.closed === 4001, 'a second connection with the same token takes the player over');
    const rude = await open();
    rude.ws.send(new Uint8Array([0x42]));
    await sleep(300);
    check(rude.closed === 1008, `garbage is closed with 1008 (got ${rude.closed})`);

    clients[0].ws.send(new Uint8Array([3, 7, 0, 0, 0, 0xe8, 3, 0, 0]));
    await sleep(200);
    const pong = clients[0].of(PONG);
    check(pong.length === 1 && viewOf(pong[0]).getUint32(1, true) === 7 && viewOf(pong[0]).getUint32(5, true) === 1000, 'ping is answered');

    // Setting up voice: an offer one way, an answer the other, and nobody else hears of it.
    const words = (text) => new TextEncoder().encode(text);
    const signals = (c) => c.of(SIGNAL_FROM).map((m) => `${m.bytes[1]}:${new TextDecoder().decode(m.bytes.subarray(2))}`).join();
    clients[0].ws.send(encodeSignal(1, words('offer')));
    await sleep(200);
    clients[1].ws.send(encodeSignal(0, words('answer')));
    await sleep(200);
    check(signals(clients[1]) === '0:offer' && signals(clients[0]) === '1:answer', 'two players exchange signals, each under their own id');
    check(signals(clients[2]) === '', 'and a third hears nothing of them');
    const ice = await fetch(`${HTTP}ice`);
    const { iceServers } = await ice.json();
    check(ice.headers.get('cache-control') === 'no-store' && iceServers.some((s) => s.urls.some((u) => u.startsWith('stun:'))), 'GET /ice names a STUN server');

    clients.forEach((c) => { c.got = []; });
    const t0 = performance.now();
    for (let seq = 1; seq <= 90; seq++) {
      const snap = last(clients[0].of(SNAPSHOT));
      clients[0].ws.send(input(seq, snap ? viewOf(snap).getUint32(1, true) : 0, 127));
      await sleep(Math.max(0, t0 + (seq * 1000) / 30 - performance.now()));
    }
    const secs = (performance.now() - t0) / 1000;
    clients.forEach((c, i) => {
      const hz = c.of(SNAPSHOT).length / secs;
      check(hz >= 14 && hz <= 16, `client ${i} snapshots at ${hz.toFixed(2)} Hz are within 14-16`);
    });
    await sleep(500);
    const snaps = clients[0].of(SNAPSHOT);
    const me = (m) => decodeSnapshot(viewOf(m)).players.find((p) => p.id === 0);
    const { ack } = decodeSnapshot(viewOf(last(snaps)));
    check(ack === 90, `all 90 inputs are acknowledged (got ${ack})`);
    const [z0, z1] = [me(snaps[0]).z, me(last(snaps)).z];
    check(z0 !== z1, `and moved the player (z ${z0} to ${z1} m)`);

    victim.kill('SIGKILL');
    await sleep(200);
    clients.forEach((c) => { c.got = []; });
    await sleep(1000);
    clients.forEach((c, i) => {
      const list = c.of(SNAPSHOT);
      check(list.length >= 13, `client ${i} still receives after a peer was killed (${list.length} snapshots/s)`);
    });
    const { flags } = decodeSnapshot(viewOf(last(clients[0].of(SNAPSHOT)))).players.find((p) => p.id === 3);
    check((flags & 64) === 0, 'and the killed player shows as disconnected');

    clients.forEach((c) => c.ws.close());
    await sleep(200);
    console.log('smoke ok');
    process.exit(0);
  } catch (err) {
    console.error('smoke FAILED:', err.message);
    victim?.kill('SIGKILL');
    process.exit(1);
  }
}
