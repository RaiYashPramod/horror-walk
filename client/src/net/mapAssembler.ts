/** Puts the map together from the MapData messages it arrives in. */
import { MallMap, MapError, type MapDataPart } from '../sim/map'

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i])

/** Whether both begin the same map. */
function sameMap(a: MapDataPart, b: MapDataPart): boolean {
  const [p, q] = [a.head, b.head]
  if (!p || !q) return false
  return p.seed[0] === q.seed[0] && p.seed[1] === q.seed[1] && p.w === q.w && p.h === q.h && sameBytes(a.runs, b.runs)
}

export class MapAssembler {
  /** Of the map that is under way, by number. */
  private parts: (MapDataPart | undefined)[] = []
  private have = 0
  /** Those of the last whole map, so that a late copy of one is not taken for the next map's. */
  private last: readonly (MapDataPart | undefined)[] = []

  /** The map, if `p` completes it. Throws `MapError` if there can be none, and then waits for another. */
  add(p: MapDataPart): MallMap | null {
    if (p.part >= p.parts) {
      this.begin(0)
      throw new MapError(`part ${p.part} of ${p.parts}`)
    }
    const { parts } = this
    if (p.parts !== parts.length) this.begin(p.parts)
    else if (parts[p.part]) {
      if (p.part > 0 || sameMap(p, parts[0]!)) return null
      this.begin(p.parts)
    }
    const old = this.last[p.part]
    if (p.part > 0 && !this.parts[0] && this.last.length === p.parts && old && sameBytes(p.runs, old.runs)) return null
    this.parts[p.part] = p
    if (++this.have < p.parts) return null
    const whole = this.parts as MapDataPart[]
    this.begin(0)
    const map = MallMap.fromMapData(whole)
    this.last = whole
    return map
  }

  private begin(parts: number): void {
    this.parts = new Array<undefined>(parts).fill(undefined)
    this.have = 0
  }
}
