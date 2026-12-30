/** Enough of WebRTC for two ends in one test: a description names its connection, and an answered offer connects both. */
export class FakePc {
  static all = new Map<string, FakePc>()
  static made = 0
  /** Whether connections come up. */
  static works = true

  readonly name = String(++FakePc.made)
  connectionState: RTCPeerConnectionState = 'new'
  signalingState: RTCSignalingState = 'stable'
  remoteDescription: { type: string; sdp: string } | null = null
  onicecandidate: ((e: { candidate: object | null }) => void) | null = null
  ontrack: ((e: { track: object }) => void) | null = null
  onconnectionstatechange: (() => void) | null = null
  readonly candidates: object[] = []
  readonly offered: (RTCOfferOptions | undefined)[] = []
  private readonly transceivers: any[] = []

  constructor(readonly config: RTCConfiguration) {
    FakePc.all.set(this.name, this)
  }
  addTransceiver(kind: string, { direction }: { direction: string }) {
    const t = {
      direction, receiver: { track: { kind } },
      sender: { track: null as unknown, replaceTrack: async (track: unknown) => void (t.sender.track = track) },
    }
    this.transceivers.push(t)
    return t
  }
  getTransceivers = () => this.transceivers
  get sending(): unknown {
    return this.transceivers[0]?.sender.track
  }
  async createOffer(options?: RTCOfferOptions) {
    this.offered.push(options)
    return { type: 'offer', sdp: this.name }
  }
  createAnswer = async () => ({ type: 'answer', sdp: this.name })
  async setLocalDescription({ type }: { type: string }) {
    this.signalingState = type === 'offer' ? 'have-local-offer' : 'stable'
    this.onicecandidate?.({ candidate: { candidate: `from ${this.name}`, sdpMid: '0', sdpMLineIndex: 0 } })
    this.onicecandidate?.({ candidate: null })
  }
  async setRemoteDescription(d: { type: string; sdp: string }) {
    const first = !this.remoteDescription
    this.remoteDescription = d
    this.signalingState = d.type === 'offer' ? 'have-remote-offer' : 'stable'
    if (first && d.type === 'offer') this.addTransceiver('audio', { direction: 'recvonly' })
    if (first) this.ontrack?.({ track: { kind: 'audio' } })
    if (d.type !== 'answer' || !FakePc.works) return
    this.go('connected')
    FakePc.all.get(d.sdp)?.go('connected')
  }
  async addIceCandidate(c: object) {
    if (!this.remoteDescription) throw new Error('too early')
    this.candidates.push(c)
  }
  go(state: RTCPeerConnectionState) {
    this.connectionState = state
    this.onconnectionstatechange?.()
  }
  close() {
    this.connectionState = 'closed'
  }
}

export class FakeStream {
  constructor(readonly tracks: any[] = []) {}
  getTracks = () => this.tracks
  getAudioTracks = () => this.tracks
}
