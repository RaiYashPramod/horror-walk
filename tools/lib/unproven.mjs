const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Why it could not be shown that no breaker is thrown through a wall. `attempts` has one entry for each maze: 'no place'
 * if it had none to do it from, 'no way' if none that can be walked to, 'not reached' if the cheater set out for one and
 * did not arrive, 'not held' if they arrived but were caught before they had held on for long enough.
 */
export function throughWallUnproven(attempts) {
  const of = (what) => attempts.filter((a) => a === what).length;
  const parts = [
    [of('no place'), 'had no place for it'],
    [of('no way'), 'had a place, but no way to it'],
    [of('not reached'), 'had a place that was not reached'],
    [of('not held'), 'had a place that was reached, but not held for long enough'],
  ];
  return `Interact through a wall: of ${count(attempts.length, 'maze')}, ${parts.filter(([n]) => n).map(([n, what]) => `${n} ${what}`).join('; ') || 'none was tried'}`;
}
