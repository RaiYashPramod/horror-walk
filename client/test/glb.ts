// Reads the packs in the repository without a browser: their geometry, but not their pictures.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { BufferAttribute, BufferGeometry } from 'three/webgpu'
import type { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

const PUBLIC = join(import.meta.dirname, '../public')
const JSON_CHUNK = 0x4e4f534a

/** The same file with its materials and pictures taken out, which only a browser could decode. */
function withoutPictures(glb: Buffer): ArrayBuffer {
  const jsonLength = glb.readUInt32LE(12)
  const json = JSON.parse(glb.toString('utf8', 20, 20 + jsonLength))
  for (const key of ['materials', 'textures', 'images', 'samplers']) delete json[key]
  for (const mesh of json.meshes) for (const primitive of mesh.primitives) delete primitive.material
  let text = JSON.stringify(json)
  text += ' '.repeat((4 - (Buffer.byteLength(text) % 4)) % 4)
  const head = Buffer.from(glb.subarray(0, 20))
  const body = Buffer.concat([head, Buffer.from(text), glb.subarray(20 + jsonLength)])
  body.writeUInt32LE(body.length, 8)
  body.writeUInt32LE(body.length - 20 - (glb.length - 20 - jsonLength), 12)
  body.writeUInt32LE(JSON_CHUNK, 16)
  return new Uint8Array(body).buffer
}

let decoder: Promise<any> | null = null

/** The decoder files that the game serves, run here rather than in a worker. */
function dracoModule(): Promise<any> {
  const wrapper = readFileSync(`${PUBLIC}/assets/draco/draco_wasm_wrapper.js`, 'utf8')
  const wasmBinary = readFileSync(`${PUBLIC}/assets/draco/draco_decoder.wasm`)
  // It notices that this is Node, and then expects what a CommonJS file has.
  const create = new Function('require', '__dirname', `${wrapper}\nreturn DracoDecoderModule`)(createRequire(import.meta.url), PUBLIC)
  // The module looks like a promise that resolves to itself, so it must not be resolved with directly.
  return new Promise((resolve) => create({ wasmBinary, onModuleLoaded: (draco: any) => resolve({ draco }) }))
}

async function decode(buffer: ArrayBuffer, attributeIDs: Record<string, number>): Promise<BufferGeometry> {
  const { draco } = await (decoder ??= dracoModule())
  const dec = new draco.Decoder()
  const mesh = new draco.Mesh()
  const status = dec.DecodeArrayToMesh(new Int8Array(buffer), buffer.byteLength, mesh)
  if (!status.ok()) throw new Error(status.error_msg())
  const geometry = new BufferGeometry()
  for (const [name, id] of Object.entries(attributeIDs)) {
    const attribute = dec.GetAttributeByUniqueId(mesh, id)
    const values = new draco.DracoFloat32Array()
    dec.GetAttributeFloatForAllPoints(mesh, attribute, values)
    const array = Float32Array.from({ length: values.size() }, (_, i) => values.GetValue(i))
    geometry.setAttribute(name, new BufferAttribute(array, attribute.num_components()))
  }
  const face = new draco.DracoInt32Array()
  const index = new Uint32Array(mesh.num_faces() * 3)
  for (let f = 0; f < mesh.num_faces(); f++) {
    dec.GetFaceFromMesh(mesh, f, face)
    for (let k = 0; k < 3; k++) index[f * 3 + k] = face.GetValue(k)
  }
  return geometry.setIndex(new BufferAttribute(index, 1))
}

/** Loads `/assets/<pack>.glb` from the repository through the real `GLTFLoader`. */
export async function loadCommittedPack(url: string) {
  const draco = {
    preload() {},
    decodeDracoFile(buffer: ArrayBuffer, done: (g: BufferGeometry) => void, ids: Record<string, number>, _: unknown, __: unknown, fail: (e: unknown) => void) {
      return decode(buffer, ids).then(done).catch(fail)
    },
  }
  const loader = new GLTFLoader().setDRACOLoader(draco as unknown as DRACOLoader)
  return loader.parseAsync(withoutPictures(readFileSync(PUBLIC + url)), '')
}
