// The STUN and TURN servers that players' browsers use to reach each other for voice. The game server itself never
// carries any of it. Nothing here may print a credential, nor an error that could hold one.
import type { Log } from './log.ts'

/** As `RTCPeerConnection` takes them. */
export interface IceServer {
  urls: string[]
  username?: string
  credential?: string
}

/** The servers to use now. Never fails: without TURN there is still STUN. */
export type IceSource = () => Promise<IceServer[]>

export interface TurnConfig {
  /** Servers whose credentials do not change. */
  fixed: IceServer[]
  cloudflare: { key_id: string, api_token: string } | null
}

const STUN: IceServer = { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }
export const STUN_ONLY: IceSource = async () => [STUN]

const CF_API = 'https://rtc.live.cloudflare.com/v1/turn/keys'
/** Longer than anybody plays: a relay ends when the credentials it was opened with run out. */
const CF_TTL_S = 6 * 3600
/** Everybody who asks within this time gets the same ones. */
const CF_KEEP_NS = 600_000_000_000n
/** After a failure Cloudflare is left alone for this long. */
const CF_RETRY_NS = 30_000_000_000n
const CF_TIMEOUT_MS = 4000

/** Host or [IPv6], port, transport: what no browser refuses. One bad address would cost a player the whole list. */
const TURN_URL = /^turns?:(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|\[[0-9a-f:.]+\])(?::(\d{1,5}))?(?:\?transport=(?:udp|tcp))?$/i

function is_turn_url(url: string): boolean {
  const found = TURN_URL.exec(url)
  if (found === null) return false
  const port = Number(found[1] ?? 3478)
  return port >= 1 && port <= 65535
}

/** Without the spaces and the pair of quotes that come along when a value is pasted. */
function pasted(text: string | undefined): string {
  const bare = (text ?? '').trim()
  return /^(["']).*\1$/.test(bare) && bare.length > 1 ? bare.slice(1, -1).trim() : bare
}

/**
 * What `MALL_TURN_*` and `MALL_CF_TURN_*` ask for. Voice is an extra: whatever is wrong with them is left out, and `warn`
 * told, without repeating any of it.
 */
export function chosen_turn(env: Readonly<Record<string, string | undefined>>, warn: Log): TurnConfig {
  return { fixed: chosen_fixed(env, warn), cloudflare: chosen_cloudflare(env, warn) }
}

function chosen_fixed(env: Readonly<Record<string, string | undefined>>, warn: Log): IceServer[] {
  // Lists of providers begin with a STUN server, of which there is one already.
  const listed = pasted(env.MALL_TURN_URLS).split(',').map(pasted).filter((s) => s !== '' && !/^stuns?:/i.test(s))
  const urls = listed.filter(is_turn_url)
  const username = pasted(env.MALL_TURN_USERNAME)
  const credential = pasted(env.MALL_TURN_CREDENTIAL)
  if (listed.length === 0 && username === '' && credential === '') return []
  if (listed.length === 0 || username === '' || credential === '') {
    warn('MALL_TURN_URLS (with a turn: address), MALL_TURN_USERNAME and MALL_TURN_CREDENTIAL must be set together; voice goes on without that TURN server')
    return []
  }
  if (urls.length < listed.length) {
    warn(`MALL_TURN_URLS: ${listed.length - urls.length} of ${listed.length} are not addresses such as turn:turn.example.com:3478, and are left out`)
  }
  return urls.length > 0 ? [{ urls, username, credential }] : []
}

function chosen_cloudflare(env: Readonly<Record<string, string | undefined>>, warn: Log): TurnConfig['cloudflare'] {
  const key_id = pasted(env.MALL_CF_TURN_KEY_ID)
  const api_token = pasted(env.MALL_CF_TURN_API_TOKEN)
  if (key_id === '' && api_token === '') return null
  // Neither may be anything that does not belong in an address or a header.
  if (/^[\w-]+$/.test(key_id) && /^[\x21-\x7e]+$/.test(api_token)) return { key_id, api_token }
  warn('MALL_CF_TURN_KEY_ID and MALL_CF_TURN_API_TOKEN must both be set, as Cloudflare gives them; voice goes on without Cloudflare')
  return null
}

export interface IceOptions {
  log?: Log
  now?: () => bigint
  fetch?: typeof fetch
}

export function ice_source({ fixed, cloudflare }: TurnConfig, opts: IceOptions = {}): IceSource {
  const always = [STUN, ...fixed]
  if (cloudflare === null) return async () => always
  const log = opts.log ?? ((line: string) => console.error(line))
  const now = opts.now ?? process.hrtime.bigint
  const ask = opts.fetch ?? fetch
  let minted: IceServer[] = []
  let good_until: bigint | null = null
  let asking: Promise<void> | null = null

  const mint = async (): Promise<void> => {
    try {
      minted = await cf_mint(ask, cloudflare.key_id, cloudflare.api_token)
      good_until = now() + CF_KEEP_NS
    } catch (err) {
      minted = []
      good_until = now() + CF_RETRY_NS
      log(`mall-server: no TURN credentials from Cloudflare: ${err instanceof CfError ? err.message : 'no answer'}`)
    }
  }
  return async () => {
    // Whoever asks meanwhile waits for the same answer.
    if (good_until === null || now() >= good_until) await (asking ??= mint().finally(() => { asking = null }))
    return [...always, ...minted]
  }
}

/** With a message of our own, and so safe to print. */
class CfError extends Error {}

/** https://developers.cloudflare.com/realtime/turn/generate-credentials/ */
async function cf_mint(ask: typeof fetch, key_id: string, api_token: string): Promise<IceServer[]> {
  const res = await ask(`${CF_API}/${key_id}/credentials/generate-ice-servers`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${api_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl: CF_TTL_S }),
    signal: AbortSignal.timeout(CF_TIMEOUT_MS),
  })
  if (!res.ok) throw new CfError(`status ${res.status}`)
  const answer = await res.json() as { iceServers?: unknown } | null
  const servers = Array.isArray(answer?.iceServers) ? answer.iceServers.map(cf_server).filter((s) => s !== null) : []
  if (!servers.some((s) => s.credential !== undefined)) throw new CfError('an answer without a TURN server')
  return servers
}

function cf_server(server: unknown): IceServer | null {
  if (typeof server !== 'object' || server === null) return null
  const { urls, username, credential } = server as Record<string, unknown>
  // Browsers block port 53, and would only wait for it.
  const good = (Array.isArray(urls) ? urls : [urls])
    .filter((u): u is string => typeof u === 'string' && /^(stun|turns?):/.test(u) && !/:53(\?|$)/.test(u))
  if (good.length === 0) return null
  return typeof username === 'string' && typeof credential === 'string' ? { urls: good, username, credential } : { urls: good }
}
