// Checks packs against their budgets and against what `client/src/render/assets.ts` expects of them, prints a table
// and writes the manifest. build.sh runs it:
//
//   node check.mjs <directory of .glb files> <max bytes in total> <manifest to write> <names of all pieces>  < budget table
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const MAX_MATERIALS = 6
/** Metres. Anything higher off the floor, on a solid wall, would look like a way through. */
const MAX_GAP = 0.35
/** Pieces that have to say how high they hang. */
const HANGS = /^(shutter|breaker|cover)_/
/** Pieces that people walk through. They must say so, must not reach the floor, and nothing else may say it. */
const PASSABLE = /^cover_/
const MIN_CLEARANCE = 0.2
const IMAGE_TYPES = ['image/webp', 'image/png']

const [dir, maxTotal, manifestPath, pieceList = ''] = process.argv.slice(2)
/** Pack → the names it should have. */
const expected = {}
let listed = []
for (const word of pieceList.split(/\s+/).filter(Boolean)) {
  if (word.endsWith(':')) listed = expected[word.slice(0, -1)] = []
  else listed.push(word)
}
const budgets = readFileSync(0, 'utf8').split('\n').map((line) => line.trim().split(/\s+/)).filter((f) => f.length > 1)
  .map(([pack, bytes, ...tris]) => ({
    pack, bytes: Number(bytes), tris: tris.map((rule) => rule.split('=')).map(([prefix, max]) => [prefix, Number(max)]),
  }))

const problems = []
const manifest = {}
const rows = []
let total = 0

function readGlb(path) {
  const glb = readFileSync(path)
  if (glb.toString('latin1', 0, 4) !== 'glTF' || glb.readUInt32LE(8) !== glb.length) throw new Error(`${path} is not a whole .glb`)
  return { bytes: glb.length, gltf: JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12))) }
}

for (const { pack, bytes: maxBytes, tris: rules } of budgets) {
  const { bytes, gltf } = readGlb(join(dir, `${pack}.glb`))
  const { nodes = [], meshes = [], accessors = [], materials = [], images = [] } = gltf
  const problem = (text) => problems.push(`${pack}: ${text}`)
  total += bytes
  if (!(bytes <= maxBytes)) problem(`${bytes} bytes, over its ${maxBytes}`)
  if (materials.length > MAX_MATERIALS) problem(`${materials.length} materials, over ${MAX_MATERIALS}`)
  for (const image of images) {
    if (!IMAGE_TYPES.includes(image.mimeType) || image.uri) problem(`picture ${image.name} is not a WebP or PNG inside the file`)
  }

  /** Draco or not, the accessor says how many corners there are. */
  const trisOf = (node) =>
    (node.mesh === undefined ? 0 : meshes[node.mesh].primitives.reduce((n, p) => n + accessors[p.indices ?? p.attributes.POSITION].count / 3, 0)) +
    (node.children ?? []).reduce((n, child) => n + trisOf(nodes[child]), 0)

  const roots = gltf.scenes[gltf.scene ?? 0].nodes ?? []
  if (!roots.length) problem('no pieces')
  const names = roots.map((i) => nodes[i].name)
  const wanted = expected[pack] ?? []
  for (const name of wanted) if (!names.includes(name)) problem(`has no ${name}`)
  for (const name of names) if (!wanted.includes(name)) problem(`${name} is not in build.sh's list of pieces`)
  let packTris = 0
  for (const node of roots.map((i) => nodes[i])) {
    const { name, extras: { footprint, height, gap, passable } = {} } = node
    const tris = trisOf(node)
    packTris += tris
    const max = rules.find(([prefix]) => prefix === '*' || name.startsWith(prefix))?.[1]
    if (!(tris > 0)) problem(`${name} has no triangles`)
    if (!(tris <= max)) problem(`${name} has ${tris} triangles, over its ${max}`)
    if (!(Array.isArray(footprint) && footprint.length === 2 && footprint.every((n) => Number.isInteger(n) && n > 0))) {
      problem(`${name} has no footprint in whole cells`)
    }
    if (!(Number.isFinite(height) && height >= 0)) problem(`${name} has no height`)
    if (['matrix', 'translation', 'rotation', 'scale'].some((key) => key in node)) problem(`${name} is moved, turned or scaled`)
    // A rig is an armature with its meshes under it. Anything else is drawn in one call, or not at all.
    const rigged = node.mesh === undefined && (node.children ?? []).length > 0 && (gltf.skins ?? []).length > 0
    if (!rigged && meshes[node.mesh]?.primitives.length !== 1) problem(`${name} is not exactly one mesh with one material`)
    if (gap === undefined ? HANGS.test(name) : !(gap >= 0 && gap <= MAX_GAP)) problem(`${name} has a gap of ${gap} m under it, not 0 to ${MAX_GAP}`)
    if (PASSABLE.test(name) !== (passable === 1)) problem(`${name} ${passable ? 'must not' : 'has to'} be marked passable`)
    if (passable && !(gap >= MIN_CLEARANCE)) problem(`${name} hangs ${gap} m above the floor, too low to push through`)
    if (name in manifest) problem(`${name} is also in ${manifest[name].pack}`)
    manifest[name] = { footprint, height, ...(gap === undefined ? {} : { gap }), ...(passable ? { passable: true } : {}), pack }
    rows.push([`  ${name}`, '', tris, max])
  }
  rows.push([pack, bytes, packTris, `${maxBytes} bytes`])
}
if (!(total <= Number(maxTotal))) problems.push(`all packs together: ${total} bytes, over ${maxTotal}`)
rows.push(['total', total, '', `${maxTotal} bytes`])

for (const [name, bytes, tris, max] of [['', 'bytes', 'triangles', 'allowed'], ...rows]) {
  console.log(`${name.padEnd(28)}${String(bytes).padStart(10)}${String(tris).padStart(11)}${String(max).padStart(18)}`)
}
if (problems.length) {
  for (const text of problems) console.error(`build.sh: ${text}`)
  process.exit(1)
}
const lines = Object.keys(manifest).sort().map((name) => `  ${JSON.stringify(name)}: ${JSON.stringify(manifest[name])}`)
writeFileSync(manifestPath, `{\n${lines.join(',\n')}\n}\n`)
