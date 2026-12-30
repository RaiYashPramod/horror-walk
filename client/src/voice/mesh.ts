/** A connection to every other player who has voice on. Follows the roster, and survives anybody's reconnecting. */
import { Link, type LinkHost, type LinkMsg } from './link'
import { decodeSignal, encodeSignal, type Signal } from './signal'

export interface MeshHost extends Pick<LinkHost, 'servers' | 'makePc' | 'track'> {
  send(to: number, payload: Uint8Array): void
  /** Null when there is no more to hear from them. */
  onStream(id: number, stream: MediaStream | null): void
}

/** `session` is theirs, null until they have said hi: whoever has voice off never does. */
interface Peer { session: string | null; link: Link | null }

const newSession = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('')

export class Mesh {
  readonly peers = new Map<number, Peer>()
  private readonly session = newSession()
  /** Connections offered so far, to anybody. */
  private made = 0

  constructor(private readonly me: number, private readonly host: MeshHost) {}

  /** The roster. `again` after a new connection to the server, over which nobody has heard from us yet. */
  setPlayers(ids: Iterable<number>, again: boolean): void {
    const now = new Set(ids)
    now.delete(this.me)
    for (const id of [...this.peers.keys()]) {
      if (now.has(id)) continue
      this.unlink(id)
      this.peers.delete(id)
    }
    for (const id of now) {
      const peer = this.peers.get(id)
      if (!peer) this.peers.set(id, { session: null, link: null })
      if (!peer?.session || again) this.hi(id)
    }
  }

  receive(from: number, payload: Uint8Array): void {
    const peer = this.peers.get(from)
    const m = decodeSignal(payload)
    if (!peer || !m) return
    if (m.t === 'hi') return this.greeted(from, peer, m)
    if (m.me !== peer.session) return
    if (m.t === 'bye') this.unlink(from)
    else if (m.you === this.session) peer.link?.receive(m)
  }

  updateTrack(): void {
    for (const { link } of this.peers.values()) link?.updateTrack()
  }

  close(): void {
    for (const id of this.peers.keys()) {
      this.tell(id, { t: 'bye', me: this.session })
      this.unlink(id)
    }
    this.peers.clear()
  }

  private greeted(id: number, peer: Peer, m: Extract<Signal, { t: 'hi' }>): void {
    const known = m.me === peer.session
    if (!known) {
      this.unlink(id)
      peer.session = m.me
    }
    // Before any offer, which means nothing to somebody who does not know us.
    if (!m.re) this.hi(id, true)
    if (!known) peer.link = this.link(id, m.me)
    // If it broke together with the way to the server, whatever was said to mend it is lost.
    else if (m.n !== peer.link?.n || peer.link.state !== 'connected') peer.link?.complain()
  }

  private link(id: number, you: string): Link {
    const { host } = this
    return new Link(this.me < id, {
      send: (m: LinkMsg) => this.tell(id, { ...m, me: this.session, you }),
      next: () => ++this.made,
      servers: () => host.servers(),
      makePc: (config) => host.makePc(config),
      get track() {
        return host.track
      },
      onStream: (stream) => host.onStream(id, stream),
    })
  }

  private unlink(id: number): void {
    const peer = this.peers.get(id)
    if (!peer?.session) return
    peer.link?.close()
    peer.link = peer.session = null
    this.host.onStream(id, null)
  }

  private hi(id: number, re = false): void {
    const n = this.peers.get(id)?.link?.n ?? 0
    this.tell(id, re ? { t: 'hi', me: this.session, n, re } : { t: 'hi', me: this.session, n })
  }

  private tell(id: number, m: Signal): void {
    const payload = encodeSignal(m)
    if (payload) this.host.send(id, payload)
  }
}
