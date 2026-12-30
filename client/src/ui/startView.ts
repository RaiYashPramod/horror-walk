/** What the start page says of the game as it stands, and what its button is called. Pure. */
import type { GameStatus } from '../net/status'

export interface StartView {
  /** Who is there. Always something, so that nothing moves when the server answers. */
  line: string
  play: string
}

const players = (n: number) => (n === 1 ? '1 player' : `${n} players`)

export function startView(status: GameStatus | null): StartView {
  if (!status) return { line: 'For 1 to 4 players.', play: 'Play' }
  // They are let in as soon as there is a place, so nothing here says that they would watch.
  if (status.free === 0) return { line: `Full: all ${status.seats} seats are taken.`, play: 'Wait for a seat' }
  const { phase, players: n } = status
  switch (phase) {
    case 'lobby':
      return { line: n ? `${players(n)} in the lobby.` : 'Nobody is here yet. You can play alone.', play: 'Play' }
    case 'countdown':
      return { line: n ? `${players(n)} in the lobby. The round is about to start.` : 'A round is about to start.', play: 'Play' }
    case 'round': {
      // Nobody, when all have just lost their connection: their places are kept for some seconds.
      const line = n ? `Round in progress: ${n} playing.` : 'Round in progress, with nobody in it right now.'
      return status.joinable ? { line: `${line} New players can still join.`, play: 'Join round' } : { line: `${line} You’ll watch until the next one.`, play: 'Watch' }
    }
    case 'results':
      return { line: 'A round has just ended. The next one starts soon.', play: 'Play' }
  }
}
