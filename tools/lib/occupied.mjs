// Keeps the test tools out of a game that people are playing.
import { decodeRoster } from './proto.mjs';

/** Why a tool that joined as player `me` must not go on, in one line; null if nobody else is there. */
export function refusal(roster, me, where) {
  const others = decodeRoster(roster).filter((p) => p.id !== me);
  if (others.length === 0) return null;
  return `refusing to run: ${others.map((p) => p.name || '(no name)').join(', ')} already in the game on ${where}; `
    + 'use another MALL_PORT, wait 10 s if that was a tool that just ended, or pass --force';
}

/** Ends the program with status 2 if there is such a reason, unless told to `force` it. */
export function refuseIfOccupied(roster, me, where, force) {
  const reason = force ? null : refusal(roster, me, where);
  if (reason === null) return;
  console.error(reason);
  process.exit(2);
}

/** The same for a tool that was itself turned away because the lobby is full. */
export function refuseIfFull(where, force) {
  if (force) return;
  console.error(`refusing to run: the game on ${where} is full`);
  process.exit(2);
}
