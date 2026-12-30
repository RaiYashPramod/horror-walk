/** A finger that moves or stays longer was not tapping. */
const TAP_SLOP = 24
const TAP_MS = 400

/** Calls `turn` for a tap on the left or right third of the screen: neither on a button nor on the menu, and only while `allowed`. */
export function onSideTap(allowed: () => boolean, turn: (dir: 1 | -1) => void, signal: AbortSignal): void {
  let from: PointerEvent | null = null
  window.addEventListener('pointerdown', (e) => {
    from = allowed() && !(e.target instanceof Element && e.target.closest('[data-role], #pause')) ? e : null
  }, { signal })
  window.addEventListener('pointerup', (e) => {
    if (!from || !allowed() || e.pointerId !== from.pointerId || e.timeStamp - from.timeStamp > TAP_MS) return
    if (Math.hypot(e.clientX - from.clientX, e.clientY - from.clientY) > TAP_SLOP) return
    const third = e.clientX / window.innerWidth
    if (third < 1 / 3) turn(-1)
    else if (third > 2 / 3) turn(1)
  }, { signal })
}
