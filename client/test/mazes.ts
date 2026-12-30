// Twenty mazes from the server's generator, 9, 11 and 13 blocks wide: the shared samples, and those in `maps/`, each
// named `maze-BLOCKS-SEED.json`.
import { readdirSync, readFileSync } from 'node:fs'
import { MallMap } from '../src/sim/map'

const read = (folder: string) => {
  const at = new URL(folder, import.meta.url)
  return readdirSync(at)
    .filter((name) => name.startsWith('maze-'))
    .map((name): [string, MallMap] => [name.replace('.json', ''), MallMap.parse(JSON.parse(readFileSync(new URL(name, at), 'utf8')))])
}

export const mazes: [string, MallMap][] = [...read('../../shared/map/'), ...read('./maps/')]
