/** Enough of Web Audio to count nodes and read back what was scheduled. Makes no sound. */
export class FakeParam {
  value = 0
  events: { value: number; at: number }[] = []
  cancelScheduledValues = (from: number) => ((this.events = this.events.filter((e) => e.at < from)), this)
  setTargetAtTime = (value: number, at: number) => {
    if (!Number.isFinite(value) || !Number.isFinite(at)) throw new TypeError('non-finite')
    this.events.push({ value, at })
    return this
  }
  /** Where it is heading. */
  get target(): number {
    return this.events.at(-1)?.value ?? this.value
  }
}

const PARAMS = [
  'gain', 'frequency', 'Q', 'positionX', 'positionY', 'positionZ', 'forwardX', 'forwardZ',
  'threshold', 'knee', 'ratio', 'attack', 'release', 'pan',
]

export class FakeNode {
  [key: string]: any
  constructor(readonly kind: string) {
    for (const name of PARAMS) this[name] = new FakeParam()
  }
  outputs: FakeNode[] = []
  connect(to: FakeNode) {
    this.outputs.push(to)
    return to
  }
  start() {}
  disconnect() {
    this.outputs = []
  }
  /** What an analyser says of the sound that passes it. */
  loudness = 0
  getFloatTimeDomainData(wave: Float32Array) {
    wave.fill(this.loudness)
  }
}

export class FakeContext {
  state: string = 'suspended'
  currentTime = 0
  sampleRate = 1000
  destination = new FakeNode('destination')
  listener = new FakeNode('listener')
  nodes: FakeNode[] = []
  resumed = 0
  refuse = false

  private make = (kind: string) => () => {
    const node = new FakeNode(kind)
    this.nodes.push(node)
    return node
  }
  createGain = this.make('gain')
  createBiquadFilter = this.make('filter')
  createOscillator = this.make('oscillator')
  createBufferSource = this.make('source')
  createPanner = this.make('panner')
  createWaveShaper = this.make('shaper')
  createConvolver = this.make('convolver')
  createDynamicsCompressor = this.make('compressor')
  createAnalyser = this.make('analyser')
  createStereoPanner = this.make('stereo')
  createMediaStreamSource = this.make('stream')
  createBuffer = (channels: number, length: number, rate: number) => {
    const data = Array.from({ length: channels }, () => new Float32Array(length))
    return { duration: length / rate, getChannelData: (i: number) => data[i]! }
  }
  resume = async () => {
    this.resumed++
    if (this.refuse) throw new Error('not allowed')
    this.state = 'running'
  }
  suspend = async () => {
    this.state = 'suspended'
  }
  close = async () => {
    this.state = 'closed'
  }
  asContext(): AudioContext {
    return this as unknown as AudioContext
  }
}
