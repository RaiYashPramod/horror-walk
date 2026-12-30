/** The connection to one other player: made, mended when it breaks, and made anew when it cannot be mended. */
import { FALLBACK } from './ice'
import type { Candidate } from './signal'

export type LinkMsg =
  | { t: 'offer' | 'answer'; n: number; sdp: string }
  | { t: 'ice'; n: number; c: Candidate[] }
  | { t: 'again'; n: number }

export interface LinkHost {
  send(m: LinkMsg): void
  /** A number for a new connection, higher than any before it. */
  next(): number
  /** Asked for each connection, since logins run out. */
  servers(): Promise<RTCIceServer[]>
  makePc(config: RTCConfiguration): RTCPeerConnection
  /** What to send now; null for nothing. */
  readonly track: MediaStreamTrack | null
  /** What the other sends, as soon as there may be something. */
  onStream(stream: MediaStream): void
}

/** How long a connection may take, at first and after some failures. */
const PATIENCE_MS = 12_000
const PATIENCE_LATER_MS = 30_000
const EAGER_TRIES = 3
/** Often a lost connection comes back by itself. */
const LOST_MS = 4000
/** A complaint about a connection as new as this is answered by it already. */
const YOUNG_MS = 3000
/** Candidates come in bursts; together they are fewer messages. */
const GATHER_MS = 50

export class Link {
  /** Of the present connection; 0 before the first. */
  n = 0
  private pc: RTCPeerConnection | null = null
  private sender: RTCRtpSender | null = null
  private madeAt = -Infinity
  private tries = 0
  private closed = false
  /** Everything asynchronous happens one after another. */
  private queue: Promise<void> = Promise.resolve()
  private timer: ReturnType<typeof setTimeout> | undefined
  private gathered: Candidate[] = []
  private gathering: ReturnType<typeof setTimeout> | undefined

  /** Of the two, only the one who `offers` ever does, so that offers never cross. */
  constructor(private readonly offers: boolean, private readonly host: LinkHost) {
    if (offers) this.rebuild()
    else this.wait(PATIENCE_MS)
  }

  get state(): RTCPeerConnectionState | 'waiting' {
    return this.pc?.connectionState ?? 'waiting'
  }

  receive(m: LinkMsg): void {
    if (m.t === 'again') {
      if (this.offers && m.n === this.n) this.complain()
      return
    }
    this.enqueue(async () => {
      if (m.t === 'offer') await this.answer(m.n, m.sdp)
      else if (m.n !== this.n || !this.pc) return
      else if (m.t === 'ice') {
        // One that is no good leaves the others.
        for (const c of m.c) await this.pc.addIceCandidate(c).catch(() => {})
      } else if (this.offers && this.pc.signalingState === 'have-local-offer') {
        await this.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp })
      }
    })
  }

  /** The other side has another connection in mind than this one, or none. */
  complain(): void {
    if (this.offers && performance.now() - this.madeAt >= YOUNG_MS) this.rebuild()
  }

  /** Needs no new offer: both sides have agreed to send, whether or not there is anything. */
  updateTrack(): void {
    void this.sender?.replaceTrack(this.host.track).catch(() => {})
  }

  close(): void {
    this.closed = true
    this.drop()
  }

  private enqueue(job: () => Promise<void>): void {
    this.queue = this.queue.then(() => (this.closed ? undefined : job())).catch((e: unknown) => {
      // Whatever it was, the timer finds no connection and tries again.
      if (!this.closed) console.debug('voice:', e)
    })
  }

  private rebuild(): void {
    this.madeAt = performance.now()
    this.wait(this.tries < EAGER_TRIES ? PATIENCE_MS : PATIENCE_LATER_MS)
    this.enqueue(async () => {
      const pc = await this.make(this.host.next())
      if (!pc) return
      this.sender = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender
      await this.sender.replaceTrack(this.host.track)
      await this.offer(pc)
    })
  }

  private async offer(pc: RTCPeerConnection, options?: RTCOfferOptions): Promise<void> {
    const { n } = this
    const { sdp = '' } = await pc.createOffer(options)
    if (pc !== this.pc) return
    await pc.setLocalDescription({ type: 'offer', sdp })
    if (pc === this.pc) this.host.send({ t: 'offer', n, sdp })
  }

  private async answer(n: number, sdp: string): Promise<void> {
    if (this.offers || n < this.n) return
    // The same connection again is an ICE restart.
    const pc = n === this.n && this.pc ? this.pc : await this.make(n)
    if (!pc) return
    await pc.setRemoteDescription({ type: 'offer', sdp })
    const audio = pc.getTransceivers().find((t) => t.receiver.track.kind === 'audio')
    if (!audio) return
    audio.direction = 'sendrecv'
    this.sender = audio.sender
    await this.sender.replaceTrack(this.host.track)
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    if (pc === this.pc) this.host.send({ t: 'answer', n, sdp: answer.sdp ?? '' })
  }

  private async make(n: number): Promise<RTCPeerConnection | null> {
    const iceServers = await this.host.servers()
    if (this.closed) return null
    this.drop()
    this.n = n
    this.wait(this.tries < EAGER_TRIES ? PATIENCE_MS : PATIENCE_LATER_MS)
    let pc: RTCPeerConnection
    try {
      pc = this.host.makePc({ iceServers })
    } catch (e) {
      // One address that the browser does not like spoils the whole list.
      console.warn('voice: cannot use the servers from /ice:', e)
      pc = this.host.makePc({ iceServers: FALLBACK })
    }
    this.pc = pc
    pc.onicecandidate = ({ candidate }) => {
      if (pc !== this.pc || !candidate?.candidate) return
      const { sdpMid, sdpMLineIndex } = candidate
      this.gathered.push({ candidate: candidate.candidate, sdpMid, sdpMLineIndex })
      this.gathering ??= setTimeout(() => this.sendGathered(), GATHER_MS)
    }
    pc.ontrack = ({ track }) => {
      if (pc === this.pc && track.kind === 'audio') this.host.onStream(new MediaStream([track]))
    }
    pc.onconnectionstatechange = () => {
      if (pc === this.pc) this.changed(pc.connectionState)
    }
    return pc
  }

  private sendGathered(): void {
    this.gathering = undefined
    const c = this.gathered.splice(0)
    if (c.length) this.host.send({ t: 'ice', n: this.n, c })
  }

  private changed(state: RTCPeerConnectionState): void {
    if (state === 'connected') {
      this.tries = 0
      clearTimeout(this.timer)
    } else if (state === 'failed') this.mend()
    else if (state === 'disconnected') this.wait(LOST_MS)
  }

  /** Looks after `ms` whether there is a connection. */
  private wait(ms: number): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      if (!this.closed && this.state !== 'connected') this.mend()
    }, ms)
  }

  private mend(): void {
    const first = this.tries++ === 0
    const { pc } = this
    if (!this.offers) {
      this.wait(PATIENCE_MS)
      this.host.send({ t: 'again', n: this.n })
    } else if (first && pc?.signalingState === 'stable' && pc.remoteDescription) {
      // Was up, or nearly: another way between the same two may do.
      this.madeAt = performance.now()
      this.wait(PATIENCE_MS)
      this.enqueue(() => this.offer(pc, { iceRestart: true }))
    } else this.rebuild()
  }

  private drop(): void {
    clearTimeout(this.timer)
    clearTimeout(this.gathering)
    this.gathering = undefined
    this.gathered = []
    const { pc } = this
    this.pc = this.sender = null
    pc?.close()
  }
}
