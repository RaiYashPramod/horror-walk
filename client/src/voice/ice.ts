/** The STUN and TURN servers, which the game server knows. */
const KEEP_MS = 300_000
const TIMEOUT_MS = 6000
/** Good in any browser. */
export const FALLBACK: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }]

/** `/ice` beside the game's `/ws`. */
export function iceUrl(server: string): string {
  const url = new URL('/ice', server)
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
  return url.href
}

/** Never rejects: if there is no telling, public STUN has to do. Asks again when the last answer is some minutes old. */
export function iceServers(url: string, get: typeof fetch = fetch): () => Promise<RTCIceServer[]> {
  let asked: Promise<RTCIceServer[]> | null = null
  let at = 0
  return () => {
    if (asked && performance.now() - at < KEEP_MS) return asked
    at = performance.now()
    const answer = (async () => {
      try {
        const abort = new AbortController()
        const timer = setTimeout(() => abort.abort(), TIMEOUT_MS)
        const res = await get(url, { signal: abort.signal })
        const body = (await res.json()) as { iceServers?: RTCIceServer[] }
        clearTimeout(timer)
        if (res.ok && Array.isArray(body.iceServers)) return body.iceServers
      } catch {
        // As below.
      }
      asked = null
      return FALLBACK
    })()
    return (asked = answer)
  }
}
