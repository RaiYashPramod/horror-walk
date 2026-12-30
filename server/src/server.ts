// The server's loop: one thread, all state owned by it. A turn runs when the next tick is due and after
// sockets have had something to say, and always does the same things in the same order.
import type { Admission } from './config.ts'
import type { IceSource } from './ice.ts'
import { LogGate, describe_error, type Log } from './log.ts'
import { TICK_NS, TickStats, Ticker } from './ticker.ts'
import { CLOSE_INTERNAL, Net, type NetEvent } from './transport.ts'
import { World, type Outbound } from './world.ts'

/** What the loop needs of a `World`. */
export type Game = Pick<World, 'on_open' | 'on_message' | 'on_close' | 'is_joined' | 'step' | 'status'>

export interface ServerOptions {
  root: string
  admission?: Admission
  /** What `/ice` tells of; without it, public STUN servers. */
  ice?: IceSource
  /** Print the cost of ticks once a minute. */
  stats?: boolean
  log?: Log
  /** Monotonic nanoseconds. */
  now?: () => bigint
  make_world?: (now_ns: bigint) => Game
}

export class GameServer {
  readonly net: Net
  private readonly log: Log
  private readonly now: () => bigint
  private readonly make_world: (now_ns: bigint) => Game
  private world: Game
  private ticker: Ticker
  private readonly stats: TickStats | null
  private readonly out: Outbound[] = []
  private timer: NodeJS.Timeout | null = null
  private turn_queued = false
  private stopped = false
  private readonly event_log = new LogGate()
  private readonly step_log = new LogGate()

  constructor(opts: ServerOptions) {
    this.log = opts.log ?? ((line) => console.error(line))
    this.now = opts.now ?? process.hrtime.bigint
    this.make_world = opts.make_world ?? ((now_ns) => World.new(now_ns, now_ns))
    this.stats = opts.stats ? new TickStats() : null
    this.net = new Net({
      root: opts.root, admission: opts.admission, ice: opts.ice, log: this.log, now: this.now, wake: () => this.wake(),
      status: () => this.world.status(),
    })
    this.world = this.make_world(this.now())
    this.ticker = new Ticker(this.now(), TICK_NS)
  }

  /** Resolves with the port once it accepts connections; port 0 lets the system choose one. */
  async listen(port: number, host: string): Promise<number> {
    const bound = await this.net.listen(port, host)
    this.ticker = new Ticker(this.now(), TICK_NS)
    this.sleep()
    return bound
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.timer !== null) clearTimeout(this.timer)
    await this.net.shutdown()
  }

  /** Sleeps until the next tick. The wait is worked out anew from the schedule each time, so lateness never adds up. */
  private sleep(): void {
    if (this.stopped) return
    const wait_ms = Number(this.ticker.next_ns - this.now()) / 1e6
    this.timer = setTimeout(() => {
      this.turn()
      this.sleep()
    }, Math.max(0, Math.ceil(wait_ms)))
  }

  /** `setImmediate` runs once every socket that was ready has been read, so that one turn handles all of it. */
  private wake(): void {
    if (this.turn_queued || this.stopped) return
    this.turn_queued = true
    setImmediate(() => {
      this.turn_queued = false
      if (!this.stopped) this.turn()
    })
  }

  private turn(): void {
    this.net.expire()
    const handled = this.now()
    for (const e of this.net.take_events()) this.on_net_event(e, handled)
    // Being let in changes a connection's deadline.
    for (const conn of this.net.waiting()) if (this.world.is_joined(conn)) this.net.joined(conn)
    for (let owed = this.ticker.due(this.now()); owed > 0; owed--) this.step()
    this.send_out()
  }

  /** What one connection makes go wrong costs that connection only. */
  private on_net_event(e: NetEvent, now_ns: bigint): void {
    try {
      if (e.kind === 'Opened') this.world.on_open(e.conn)
      else if (e.kind === 'Message') this.world.on_message(e.conn, e.payload, now_ns, this.out)
      else this.world.on_close(e.conn)
    } catch (err) {
      if (this.event_log.due(this.now())) {
        this.log(`mall-server: closing connection ${e.conn}, ${e.kind} failed: ${describe_error(err)}`)
      }
      this.net.close(e.conn, CLOSE_INTERNAL)
    }
  }

  private step(): void {
    const before = this.now()
    try {
      this.world.step(this.out)
    } catch (err) {
      this.start_over(err)
      return
    }
    const line = this.stats?.note(this.now() - before)
    if (line) this.log(line)
  }

  /**
   * A tick that failed half-way leaves a world nobody can trust: everyone is disconnected and a new one begins, as when
   * `run.sh` restarts a crashed server. If even that fails the process ends, for its supervisor to start again.
   */
  private start_over(err: unknown): void {
    if (this.step_log.due(this.now())) this.log(`mall-server: a tick failed, starting over: ${describe_error(err)}`)
    this.out.length = 0
    this.net.close_all(CLOSE_INTERNAL)
    this.world = this.make_world(this.now())
  }

  /** Hands what the world has queued to the transport, and clears it. */
  private send_out(): void {
    for (const o of this.out) {
      if (o.bytes.len() > 0) this.net.send(o.conn, o.bytes.view_of())
      if (o.close !== null) this.net.close(o.conn, o.close)
    }
    this.out.length = 0
  }
}
