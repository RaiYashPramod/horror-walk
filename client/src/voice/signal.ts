/**
 * What clients tell each other through the server to set up voice, as JSON in the payload of a Signal. It comes from
 * another player and may be anything.
 *
 * `me` is the sender's voice session, made anew with every page and every time voice is turned on; `you` the one it is
 * for, so that what was meant for somebody who had the same player id before is not taken for one's own. `n` numbers
 * the connections that the offering side has made in this session, upwards.
 */
import { MAX_SIGNAL } from '../net/codec'

export type Candidate = Pick<RTCIceCandidateInit, 'candidate' | 'sdpMid' | 'sdpMLineIndex'>
export type Signal =
  /** I am here, and have connection `n` with you, or 0. `re` if this answers yours. */
  | { t: 'hi'; me: string; n: number; re?: true }
  /** I have turned voice off. */
  | { t: 'bye'; me: string }
  | { t: 'offer' | 'answer'; me: string; you: string; n: number; sdp: string }
  | { t: 'ice'; me: string; you: string; n: number; c: Candidate[] }
  /** Connection `n` does not work, and it is yours to offer another. */
  | { t: 'again'; me: string; you: string; n: number }

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const MOST_CANDIDATES = 64

/** Null if it is too long to be passed on. */
export function encodeSignal(m: Signal): Uint8Array | null {
  const bytes = encoder.encode(JSON.stringify(m))
  return bytes.length <= MAX_SIGNAL ? bytes : null
}

const isId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{16}$/.test(v)
const isCandidate = (v: unknown): v is Candidate => {
  if (typeof v !== 'object' || v === null) return false
  const { candidate, sdpMid, sdpMLineIndex } = v as Record<string, unknown>
  return typeof candidate === 'string' && (sdpMid === null || typeof sdpMid === 'string')
    && (sdpMLineIndex === null || Number.isInteger(sdpMLineIndex))
}

/** Null for anything that is not exactly one of them. */
export function decodeSignal(bytes: Uint8Array): Signal | null {
  let m: Record<string, unknown>
  try {
    m = JSON.parse(decoder.decode(bytes)) as typeof m
  } catch {
    return null
  }
  if (typeof m !== 'object' || m === null || !isId(m.me)) return null
  const { t, me, you, n } = m
  if (t === 'bye') return { t, me }
  if (!Number.isSafeInteger(n) || (n as number) < 0) return null
  const which = { me, n: n as number }
  if (t === 'hi') return m.re === true ? { t, ...which, re: true } : { t, ...which }
  if (!isId(you)) return null
  if (t === 'again') return { t, ...which, you }
  if (t === 'offer' || t === 'answer') return typeof m.sdp === 'string' ? { t, ...which, you, sdp: m.sdp } : null
  if (t !== 'ice' || !Array.isArray(m.c) || m.c.length > MOST_CANDIDATES || !m.c.every(isCandidate)) return null
  return { t, ...which, you, c: m.c }
}
