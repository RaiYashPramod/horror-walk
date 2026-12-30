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

/** What `MALL_TURN_*` and `MALL_CF_TURN_*` ask for; or what is wrong with them. */
export function chosen_turn(env: Readonly<Record<string, string | undefined>>): TurnConfig | string {
  const urls = (env.MALL_TURN_URLS ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '')
  const username = env.MALL_TURN_USERNAME ?? ''
  const credential = env.MALL_TURN_CREDENTIAL ?? ''
  if (urls.length > 0 ? username === '' || credential === '' : username !== '' || credential !== '') {
    return 'MALL_TURN_URLS, MALL_TURN_USERNAME and MALL_TURN_CREDENTIAL must be set together'
  }
  if (!urls.every((url) => /^turns?:[^\s@]+$/.test(url))) {
    return 'MALL_TURN_URLS must be addresses such as turn:turn.example.com:3478, separated by commas'
  }
  const key_id = env.MALL_CF_TURN_KEY_ID ?? ''
  const api_token = env.MALL_CF_TURN_API_TOKEN ?? ''
  if ((key_id === '') !== (api_token === '')) return 'MALL_CF_TURN_KEY_ID and MALL_CF_TURN_API_TOKEN must be set together'
  if (!/^[\w-]*$/.test(key_id)) return 'MALL_CF_TURN_KEY_ID is not a key id'
  if (!/^[\x21-\x7e]*$/.test(api_token)) return 'MALL_CF_TURN_API_TOKEN is not a token'
  return {
    fixed: urls.length > 0 ? [{ urls, username, credential }] : [],
    cloudflare: key_id === '' ? null : { key_id, api_token },
  }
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
