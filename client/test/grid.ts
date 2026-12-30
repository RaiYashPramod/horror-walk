import { MallMap } from '../src/sim/map'

/** A map from its rows, with half-metre cells. */
export const grid = (...rows: string[]): MallMap => MallMap.parse({ id: 9, cell: 0.5, w: rows[0]!.length, h: rows.length, rows })

/** The middle of a cell, in metres. */
export const at = (c: number, r: number) => ({ x: (c + 0.5) * 0.5, z: (r + 0.5) * 0.5 })
