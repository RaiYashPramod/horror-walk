/** Whoever has the player's keys and attention to itself: the pause menu or a form. One at a time. */
let owner: object | null = null

export const modalTaken = (): boolean => owner !== null

export function claimModal(by: object): void {
  owner = by
}

/** Does nothing if somebody else has it by now. */
export function releaseModal(by: object): void {
  if (owner === by) owner = null
}
