const PORT = 8787

/** `PORT`, which hosting platforms set, else `MALL_PORT`, else 8787; null when it is not a port number. */
export function chosen_port(env: Readonly<Record<string, string | undefined>>): number | null {
  const text = env.PORT ?? env.MALL_PORT
  if (text === undefined) return PORT
  const n = /^\d+$/.test(text) ? Number(text) : 0
  return n >= 1 && n <= 65535 ? n : null
}

/** Who may open a game connection. */
export interface Admission {
  /** Origins (`https://example.com`) whose pages may connect; null for the page's own host only. */
  origins: ReadonlySet<string> | null
  /** Game connections that one address may have at a time. */
  max_per_addr: number
  /** Take the client's address from the proxy's headers. Only right when every connection comes through a proxy. */
  trust_proxy: boolean
}

export const DEFAULT_ADMISSION: Admission = { origins: null, max_per_addr: 8, trust_proxy: false }

/** The settings `MALL_ORIGINS`, `MALL_MAX_PER_ADDR` and `MALL_TRUST_PROXY`; what is wrong with them, if anything. */
export function chosen_admission(env: Readonly<Record<string, string | undefined>>): Admission | string {
  const max = env.MALL_MAX_PER_ADDR || String(DEFAULT_ADMISSION.max_per_addr)
  if (!/^[1-9]\d{0,4}$/.test(max)) return 'MALL_MAX_PER_ADDR must be a number from 1 to 99999'
  const origins = new Set<string>()
  for (const text of (env.MALL_ORIGINS ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '')) {
    const url = URL.parse(text)
    if (url === null || !/^https?:$/.test(url.protocol) || url.pathname !== '/') {
      return `MALL_ORIGINS: '${text}' is not an origin such as https://example.com`
    }
    origins.add(url.origin)
  }
  return { origins: origins.size > 0 ? origins : null, max_per_addr: Number(max), trust_proxy: env.MALL_TRUST_PROXY === '1' }
}

const REASONS: Readonly<Record<string, string>> = {
  EADDRINUSE: 'address already in use', EACCES: 'permission denied', ENOENT: 'not found', ENOTDIR: 'not a directory',
}

/** Why an operation failed, for people. */
export function io_reason(err: unknown): string {
  const { code, message } = err as NodeJS.ErrnoException
  return (code !== undefined ? REASONS[code] : undefined) ?? message ?? String(err)
}
