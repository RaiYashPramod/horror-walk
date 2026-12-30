export type Log = (line: string) => void

/** Lets one through a second, so that whatever goes wrong again and again does not fill the log. */
export class LogGate {
  private last_ns: bigint | null = null

  due(now_ns: bigint): boolean {
    if (this.last_ns !== null && now_ns - this.last_ns < 1_000_000_000n) return false
    this.last_ns = now_ns
    return true
  }
}

/** With the stack, if there is one. */
export function describe_error(err: unknown): string {
  return err instanceof Error ? err.stack ?? err.message : String(err)
}
