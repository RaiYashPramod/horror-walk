// What the bots know of the maze that the server sent: where one can walk, and what one can see.

const CELL = 0.5;
/** Metres within which a breaker can be thrown. */
export const BREAKER_REACH = 1.5;
/** Metres from the middle of a player to their edge. */
const BODY = 0.3;
export const yawTo = (from, to) => Math.round((Math.atan2(to.x - from.x, to.z - from.z) / (2 * Math.PI)) * 65536) & 0xffff;
export const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/** Metres from a point of a route at which the next one is made for. */
const NEAR = 0.3;

/**
 * Takes off `route` what `me` has got to, and returns whether that was anything. The last point of a way out stays:
 * whoever stops short of it by even a little is not out.
 */
export function passed(route, me, wayOut) {
  const before = route.length;
  while (route.length > (wayOut ? 1 : 0) && distance(me, route[0]) < NEAR) route.shift();
  return route.length < before;
}

export class Maze {
  /** `map` is from `MapReader`. */
  constructor(map) {
    Object.assign(this, { w: map.w, h: map.h, cells: map.cells, breakers: this.#all(map, 'B'), exit: this.#all(map, 'E'), gate: this.#all(map, 'G') });
    this.floor = this.#all(map, '.');
  }

  /** The middles of all cells of a kind, row by row, which is how breakers are numbered. */
  #all({ cells, w }, kind) {
    const out = [];
    for (let i = cells.indexOf(kind); i >= 0; i = cells.indexOf(kind, i + 1)) out.push(this.#middle(i % w, Math.floor(i / w)));
    return out;
  }

  #middle(c, r) {
    return { x: (c + 0.5) * CELL, z: (r + 0.5) * CELL };
  }

  /** The character of a cell; a space for anything outside. */
  charAt(c, r) {
    return c < 0 || r < 0 || c >= this.w || r >= this.h ? ' ' : this.cells[r * this.w + c];
  }

  cellOf({ x, z }) {
    return [Math.floor(x / CELL), Math.floor(z / CELL)];
  }

  /** `doors` are those of a snapshot. */
  blocked(c, r, doors) {
    const kind = this.charAt(c, r);
    return kind === '#' || kind === ' ' || (kind === 'G' && !doors.gate) || (kind === 'E' && !doors.exit);
  }

  solidAt(p, doors) {
    return this.blocked(...this.cellOf(p), doors);
  }

  /** Whether nothing solid lies between two points, to about a centimetre. */
  sees(a, b, doors) {
    const steps = Math.max(Math.ceil(distance(a, b) / 0.01), 1);
    for (let i = 0; i <= steps; i++) {
      if (this.solidAt({ x: a.x + ((b.x - a.x) * i) / steps, z: a.z + ((b.z - a.z) * i) / steps }, doors)) return false;
    }
    return true;
  }

  /** Whether someone can stand at a point, with `spare` metres left over: by default a centimetre. */
  fits(p, doors, spare = 0.01) {
    const reach = BODY + spare;
    const [c0, r0] = this.cellOf({ x: p.x - reach, z: p.z - reach });
    const [c1, r1] = this.cellOf({ x: p.x + reach, z: p.z + reach });
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (!this.blocked(c, r, doors)) continue;
        const nearest = { x: Math.min(Math.max(p.x, c * CELL), (c + 1) * CELL), z: Math.min(Math.max(p.z, r * CELL), (r + 1) * CELL) };
        if (distance(p, nearest) < reach) return false;
      }
    }
    return true;
  }

  /** The roomy cells next to `from` that can be walked to in a straight line, nearest first. `from` may touch a wall. */
  #firstCells(from, doors) {
    const [sc, sr] = this.cellOf(from);
    const out = [];
    for (let r = sr - 2; r <= sr + 2; r++) {
      for (let c = sc - 2; c <= sc + 2; c++) {
        if (!this.#roomy(c, r, doors)) continue;
        const to = this.#middle(c, r);
        const steps = Math.ceil(distance(from, to) / 0.05);
        let free = true;
        for (let i = 1; i <= steps && free; i++) {
          free = this.fits({ x: from.x + ((to.x - from.x) * i) / steps, z: from.z + ((to.z - from.z) * i) / steps }, doors, -0.005);
        }
        if (free) out.push([c, r, distance(from, to)]);
      }
    }
    return out.sort((a, b) => a[2] - b[2]);
  }

  /** The way from `from` through the open exit, whose cells are too near the outer wall for `path`; null if there is none. */
  wayOut(from, doors) {
    for (const at of this.exit) {
      for (const [dx, dz] of [[CELL, 0], [-CELL, 0], [0, CELL], [0, -CELL]]) {
        const front = { x: at.x + dx, z: at.z + dz };
        if (this.charAt(...this.cellOf(front)) === 'E' || !this.#roomy(...this.cellOf(front), doors)) continue;
        // Beside the jamb there is no room for a body.
        if ([1, -1].some((side) => this.charAt(...this.cellOf({ x: at.x + dz * side, z: at.z + dx * side })) !== 'E')) continue;
        const way = this.path(from, front, doors, 0.1);
        // Wherever one exit cell can be reached from, all can.
        return way && [...way, at];
      }
    }
    return null;
  }

  /** Whether someone in the middle of a cell touches no wall. */
  #roomy(c, r, doors) {
    for (const [dc, dr] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) if (this.blocked(c + dc, r + dr, doors)) return false;
    return true;
  }

  /**
   * The middles of the cells of a shortest way from `from` to within `near` metres of `to`, in sight of it, keeping
   * clear of walls; null if there is none.
   */
  path(from, to, doors, near = 0.3) {
    const key = (c, r) => r * this.w + c;
    const queue = this.#firstCells(from, doors);
    const back = new Map(queue.map(([c, r]) => [key(c, r), null]));
    for (let head = 0; head < queue.length; head++) {
      const [c, r] = queue[head];
      const at = this.#middle(c, r);
      if (distance(at, to) <= near && this.sees(at, to, doors)) {
        const out = [];
        for (let k = key(c, r); k !== null; k = back.get(k)) out.unshift(this.#middle(k % this.w, Math.floor(k / this.w)));
        return out;
      }
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const [nc, nr] = [c + dc, r + dr];
        if (back.has(key(nc, nr)) || !this.#roomy(nc, nr, doors)) continue;
        back.set(key(nc, nr), key(c, r));
        queue.push([nc, nr]);
      }
    }
    return null;
  }
}
