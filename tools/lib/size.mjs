import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

/** Bytes of gzipped JavaScript. */
export const BUDGET = 500_000;

/** Fetched by every game once it runs, for the models: see `client/src/render/assets.ts`. */
const LOADERS = [/^assets\/GLTFLoader-[^/]+\.js$/, /^assets\/DRACOLoader-[^/]+\.js$/, /^assets\/draco\/draco_wasm_wrapper\.js$/];
const WASM = /^assets\/draco\/draco_decoder\.wasm$/;
/**
 * Scripts that a normal game never asks for: the demos of the HUD and the start page, the sample mazes of `?offline=1`, and the decoder for
 * browsers without WebAssembly, which cannot run the game.
 */
const NOT_REQUESTED = [/^assets\/(hud|start)Demo-[^/]+\.js$/, /^assets\/maze-(9|11|13)-[^/]+\.js$/, /^assets\/draco\/draco_decoder\.js$/];
/** Copies of the decoder that Vite makes unless told not to, and which nobody asks for. */
const DEAD = /^assets\/draco_[^/]+$/;

/**
 * Sizes every script in a built client: `counted` are those that a normal game requests. Throws if the build is not as
 * expected, and on any script that is neither counted nor known not to be requested.
 */
export function measure(dist) {
  const names = readdirSync(dist, { recursive: true }).map((name) => name.replaceAll('\\', '/'));
  const size = (name) => {
    const bytes = readFileSync(join(dist, name));
    return { name, raw: bytes.length, gzip: gzipSync(bytes).length };
  };
  const only = (pattern) => {
    const found = names.filter((name) => pattern.test(name));
    if (found.length !== 1) throw new Error(`expected one file like ${pattern.source} in ${dist}, found ${found.length}`);
    return found[0];
  };
  const dead = names.filter((name) => DEAD.test(name));
  if (dead.length) throw new Error(`unused copies of the Draco decoder in the build: ${dead.join(', ')}`);
  // The page names its scripts, and with `modulepreload` whatever these import at once.
  const page = readFileSync(join(dist, 'index.html'), 'utf8');
  const entry = [...page.matchAll(/(?:src|href)="\/([^"]+\.js)"/g)].map(([, name]) => name);
  if (!entry.length) throw new Error(`${dist}/index.html has no script`);
  const requested = [...new Set([...entry, ...LOADERS.map(only)])];
  const others = names.filter((name) => /\.m?js$/.test(name) && !requested.includes(name));
  const unknown = others.filter((name) => !NOT_REQUESTED.some((pattern) => pattern.test(name)));
  if (unknown.length) throw new Error(`unknown script in the build: ${unknown.join(', ')}. Count it or list it, in tools/lib/size.mjs`);
  const counted = requested.map(size);
  const sum = (key) => counted.reduce((n, file) => n + file[key], 0);
  return {
    counted,
    total: { raw: sum('raw'), gzip: sum('gzip') },
    wasm: size(only(WASM)),
    others: others.map(size),
  };
}
