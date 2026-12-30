/** Whoever has the player's keys and attention to itself: the pause menu or a form. One at a time. */
let owner: object | null = null
const changes = new EventTarget()

export const modalTaken = (): boolean => owner !== null

export function claimModal(by: object): void {
  owner = by
  changes.dispatchEvent(new Event('change'))
}

/** Does nothing if somebody else has it by now. */
export function releaseModal(by: object): void {
  if (owner !== by) return
  owner = null
  changes.dispatchEvent(new Event('change'))
}

export function onModalChange(cb: () => void, signal: AbortSignal): void {
  changes.addEventListener('change', cb, { signal })
}
