/** Who the player is to the server, and where the server is. Storage may be blocked, and then nothing is remembered. */
const NAME_KEY = 'mall-name'
const TOKEN_KEY = 'mall-token'
const TOKEN_BYTES = 16

/** For whoever does not type one: told apart, mostly, by three digits. */
export const defaultName = (random: () => number = Math.random): string =>
  `Player-${String(Math.floor(random() * 1000)).padStart(3, '0')}`

function read(store: () => Storage, key: string): string | null {
  try {
    return store().getItem(key)
  } catch {
    return null
  }
}

function remove(store: () => Storage, key: string): void {
  try {
    store().removeItem(key)
  } catch {
    // As below.
  }
}

function write(store: () => Storage, key: string, value: string): void {
  try {
    store().setItem(key, value)
  } catch {
    // Private browsing, or storage turned off.
  }
}

/** Null until the player has been asked once. */
export const rememberedName = (): string | null => read(() => localStorage, NAME_KEY)
export const rememberName = (name: string): void => write(() => localStorage, NAME_KEY, name)
export const forgetName = (): void => remove(() => localStorage, NAME_KEY)

/** The same for as long as the tab lives, so that a reload resumes the same player. */
export function sessionToken(): Uint8Array {
  const kept = read(() => sessionStorage, TOKEN_KEY)
  if (kept && /^[0-9a-f]{32}$/.test(kept)) return Uint8Array.from(kept.match(/../g)!, (h) => parseInt(h, 16))
  const token = crypto.getRandomValues(new Uint8Array(TOKEN_BYTES))
  write(() => sessionStorage, TOKEN_KEY, Array.from(token, (b) => b.toString(16).padStart(2, '0')).join(''))
  return token
}

function isLocal(url: string): boolean {
  try {
    return ['localhost', '127.0.0.1'].includes(new URL(url).hostname)
  } catch {
    return false
  }
}

/**
 * `/ws` on the page's own host. `?server=ws://host:port/ws` picks another one, but outside development only on this
 * machine: whoever follows a crafted link would hand their session to a stranger's server.
 */
export function serverUrl(page: { protocol: string; host: string; search: string }, dev: boolean = import.meta.env.DEV): string {
  const asked = new URLSearchParams(page.search).get('server')
  if (asked !== null) {
    if (dev || isLocal(asked)) return asked
    console.warn('Ignoring ?server=: only a server on this machine may be chosen that way.')
  }
  return `${page.protocol === 'https:' ? 'wss' : 'ws'}://${page.host}/ws`
}
