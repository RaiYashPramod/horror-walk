/** What the player has set. Kept in this browser if it allows that, and otherwise for as long as the page lives. */
import type { Tier } from '../render/tiers'

export type Quality = 'auto' | Tier
export const QUALITIES: readonly Quality[] = ['auto', 'low', 'mid', 'high']
export const SENSITIVITY_MIN = 0.25
export const SENSITIVITY_MAX = 3

const KEY = 'mall-settings'

interface Values {
  /** 0..1. */
  volume: number
  /** Times the normal turning speed. */
  sensitivity: number
  /** Takes effect when the page is next loaded. */
  tier: Quality
  /** A softer catch scene, and no blood on the screen, the walls or the floor. */
  reduceIntensity: boolean
  /** Voice, both ways. */
  mic: boolean
  /** 0..1, of the other players. */
  voiceVolume: number
}

const within = (lo: number, hi: number) => (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(Math.max(v, lo), hi) : undefined
const flag = (v: unknown) => (typeof v === 'boolean' ? v : undefined)

/** Each makes a value fit to keep, or undefined of one that is not. */
const CHECKS: { [K in keyof Values]: (v: unknown) => Values[K] | undefined } = {
  volume: within(0, 1),
  sensitivity: within(SENSITIVITY_MIN, SENSITIVITY_MAX),
  tier: (v) => QUALITIES.find((q) => q === v),
  reduceIntensity: flag,
  mic: flag,
  voiceVolume: within(0, 1),
}

export class Settings implements Values {
  private readonly defaults: Values
  /** Only what the player has touched, so that the rest goes on following the system. */
  private readonly chosen: Partial<Values> = {}
  private readonly listeners = new Set<() => void>()

  constructor(private readonly store: () => Storage, reducedMotion: boolean) {
    this.defaults = { volume: 0.8, sensitivity: 1, tier: 'auto', reduceIntensity: reducedMotion, mic: true, voiceVolume: 1 }
    const kept = this.read()
    for (const key of Object.keys(CHECKS) as (keyof Values)[]) this.choose(key, kept[key])
  }

  get volume() { return this.get('volume') }
  set volume(v) { this.set('volume', v) }
  get sensitivity() { return this.get('sensitivity') }
  set sensitivity(v) { this.set('sensitivity', v) }
  get tier() { return this.get('tier') }
  set tier(v) { this.set('tier', v) }
  get reduceIntensity() { return this.get('reduceIntensity') }
  set reduceIntensity(v) { this.set('reduceIntensity', v) }
  get mic() { return this.get('mic') }
  set mic(v) { this.set('mic', v) }
  get voiceVolume() { return this.get('voiceVolume') }
  set voiceVolume(v) { this.set('voiceVolume', v) }

  /** Returns what ends it. */
  onChange(cb: () => void): () => void {
    this.listeners.add(cb)
    return () => void this.listeners.delete(cb)
  }

  private get<K extends keyof Values>(key: K): Values[K] {
    return this.chosen[key] ?? this.defaults[key]
  }

  private set<K extends keyof Values>(key: K, value: Values[K]): void {
    const was = this.get(key)
    if (!this.choose(key, value)) return
    this.write()
    if (this.get(key) !== was) for (const cb of this.listeners) cb()
  }

  private choose<K extends keyof Values>(key: K, value: unknown): boolean {
    const good = CHECKS[key](value)
    if (good === undefined) return false
    this.chosen[key] = good
    return true
  }

  private read(): Record<string, unknown> {
    try {
      const kept: unknown = JSON.parse(this.store().getItem(KEY) ?? '{}')
      return typeof kept === 'object' && kept !== null ? (kept as Record<string, unknown>) : {}
    } catch {
      // Blocked, or not ours.
      return {}
    }
  }

  private write(): void {
    try {
      this.store().setItem(KEY, JSON.stringify(this.chosen))
    } catch {
      // Private browsing, or storage turned off.
    }
  }
}

export const settings = new Settings(
  () => localStorage,
  globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
)
