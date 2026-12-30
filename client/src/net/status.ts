/** How the game stands, asked over plain HTTP before joining. An extra: without an answer the start page says less. */
export const PHASES = ['lobby', 'countdown', 'round', 'results'] as const

/** The answer to `GET /status`; see `shared/protocol.md`. */
export interface GameStatus {
  phase: (typeof PHASES)[number]
  players: number
  seats: number
  free: number
  /** Whether somebody new would play, rather than watch. */
  joinable: boolean
}

const EVERY_MS = 5000
const TIMEOUT_MS = 4000

/** Null for anything that is not such an answer, such as the error page of a proxy or of an older server. */
export function parseStatus(body: unknown): GameStatus | null {
  if (typeof body !== 'object' || body === null) return null
  const { phase, players, seats, free, joinable } = body as Record<string, unknown>
  const count = (n: unknown, most: number): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= most
  const known = PHASES.find((p) => p === phase)
  if (!known || !count(seats, 99) || !count(players, seats) || !count(free, seats) || typeof joinable !== 'boolean') return null
  return { phase: known, players, seats, free, joinable }
}

/** `/status` beside the game's `/ws`. */
export function statusUrl(server: string): string {
  const url = new URL('/status', server)
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
  return url.href
}

/** Tells `on` every few seconds while the page is in sight; null when there is no telling. Returns what ends it. */
export function watchStatus(url: string, on: (status: GameStatus | null) => void, get: typeof fetch = fetch): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let asking: AbortController | null = null
  let over = false
  const ask = async () => {
    const abort = (asking = new AbortController())
    const late = setTimeout(() => abort.abort(), TIMEOUT_MS)
    let status: GameStatus | null = null
    try {
      const res = await get(url, { signal: abort.signal, cache: 'no-store' })
      if (res.ok) status = parseStatus(await res.json())
    } catch {
      // No answer, or none that is JSON.
    }
    clearTimeout(late)
    if (over) return
    on(status)
    timer = setTimeout(next, EVERY_MS)
  }
  const next = () => {
    if (document.hidden) timer = setTimeout(next, EVERY_MS)
    else void ask()
  }
  void ask()
  return () => {
    over = true
    clearTimeout(timer)
    asking?.abort()
  }
}
