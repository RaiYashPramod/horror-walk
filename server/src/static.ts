// The static files: which path is which file, and what type it has.
import { open, type FileHandle } from 'node:fs/promises'
import { extname, join } from 'node:path'

/** The types of all the kinds of file a client build may hold. */
const TYPES: Readonly<Record<string, string>> = {
  html: 'text/html', htm: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css',
  txt: 'text/plain', json: 'application/json', map: 'application/json', webmanifest: 'application/manifest+json',
  wasm: 'application/wasm', xml: 'application/xml', pdf: 'application/pdf',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  avif: 'image/avif', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac',
  flac: 'audio/flac', webm: 'video/webm', mp4: 'video/mp4',
}

export function content_type(file: string): string {
  return TYPES[extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream'
}

/** The file that `path` names under `root`, or null. Nothing is decoded: `%2e` is three characters of a name. */
export function static_file(root: string, path: string): string | null {
  // `//etc/passwd` is refused whatever `join` would make of it.
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('..')) return null
  return join(root, path === '/' ? 'index.html' : path.slice(1))
}

export interface StaticFile {
  handle: FileHandle
  size: number
  type: string
}

/** Null if there is no such file. The caller closes the handle. */
export async function open_static(root: string, path: string): Promise<StaticFile | null> {
  const file = static_file(root, path)
  if (file === null) return null
  let handle: FileHandle | null = null
  try {
    handle = await open(file)
    const stat = await handle.stat()
    if (stat.isFile()) return { handle, size: stat.size, type: content_type(file) }
  } catch {
    // Not there, or not readable: all the same to whoever asks.
  }
  await handle?.close()
  return null
}
