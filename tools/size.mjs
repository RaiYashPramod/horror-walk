#!/usr/bin/env node
// What a normal game downloads as JavaScript, gzipped, against its budget. Build the client first.
//
//   node tools/size.mjs [DIST]        (or: pnpm -C client size)
//
// Exits 1 if it is over the budget, or if DIST (client/dist) is not what this counts on.
import { fileURLToPath } from 'node:url';
import { BUDGET, measure } from './lib/size.mjs';

const kB = (bytes) => `${(bytes / 1000).toFixed(1).padStart(8)} kB`;
const line = (what, { raw, gzip }) => console.log(`${what.padEnd(44)}${kB(raw)}${kB(gzip)}`);

try {
  const { counted, total, wasm, others } = measure(process.argv[2] ?? fileURLToPath(new URL('../client/dist', import.meta.url)));
  console.log(`${'What a normal game requests'.padEnd(44)}${'raw'.padStart(11)}${'gzip'.padStart(11)}`);
  for (const file of counted) line(file.name, file);
  line('JavaScript in all', total);
  line(`beside it: ${wasm.name}`, wasm);
  if (others.length) console.log('\nBuilt, but not requested by a normal game:');
  for (const file of others) line(file.name, file);
  const ok = total.gzip <= BUDGET;
  console.log(`\n${ok ? 'ok' : 'OVER BUDGET'}: ${kB(total.gzip).trim()} of ${BUDGET / 1000} kB`);
  process.exitCode = ok ? 0 : 1;
} catch (e) {
  console.error(`size: ${e.message}`);
  process.exitCode = 1;
}
