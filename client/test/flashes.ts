/**
 * The most flashes in any one second of a brightness sampled every `stepMs`: a flash is a pair of opposing changes, each
 * of at least a fifth of `range`, the most that the source or sources can give.
 */
export function flashes(levels: readonly number[], stepMs: number, range = 1): number {
  const turns = changes(levels, stepMs, range)
  let most = 0
  for (let i = 0; i < turns.length; i++) {
    let n = 1
    while (i + n < turns.length && turns[i + n]! < turns[i]! + 1000) n++
    most = Math.max(most, n)
  }
  return Math.floor(most / 2)
}

/** When each change of at least a fifth of `range` against the one before it got that far. */
export function changes(levels: readonly number[], stepMs: number, range = 1): number[] {
  const out: number[] = []
  let [low, high, way] = [levels[0]!, levels[0]!, 0]
  levels.forEach((v, i) => {
    low = Math.min(low, v)
    high = Math.max(high, v)
    if (way <= 0 && v - low >= 0.2 * range) {
      out.push(i * stepMs)
      way = 1
      high = v
    } else if (way >= 0 && high - v >= 0.2 * range) {
      out.push(i * stepMs)
      way = -1
      low = v
    }
    if (way > 0) low = v
    if (way < 0) high = v
  })
  return out
}
