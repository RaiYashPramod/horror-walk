// What `/status` tells whoever has not joined: how the game stands, and nothing about who is in it. Read-only.
import type { Phase } from './round.ts'
import { SESSION_MAX_PLAYERS } from './session.ts'
import { world_admits, type World } from './world.ts'

export interface GameStatus {
  phase: Lowercase<Phase>
  /** Those connected. */
  players: number
  seats: number
  /** Fewer than `seats - players` while a place is kept for somebody who lost their connection. */
  free: number
  /** Whether somebody new would play, rather than watch until the next lobby. */
  joinable: boolean
}

/** Of nobody, so it matches no player's. */
const NOBODY = new Uint8Array()

export function world_status(w: World): GameStatus {
  const { phase } = w.round
  const free = SESSION_MAX_PLAYERS - w.players.length
  return {
    phase: phase.toLowerCase() as Lowercase<Phase>,
    players: w.players.filter((p) => p.conn !== null).length,
    seats: SESSION_MAX_PLAYERS,
    free,
    joinable: free > 0 && (phase === 'Lobby' || phase === 'Countdown' || world_admits(w, NOBODY, NOBODY)),
  }
}
