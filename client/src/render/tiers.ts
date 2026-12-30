export type Tier = 'high' | 'mid' | 'low'

export interface TierSettings {
  pixelRatioCap: number
  shadows: 'flashlight+fixtures' | 'flashlight' | 'none'
  fog: 'volumetric' | 'volumetric-half' | 'cards'
  /** Ray-march steps one pixel takes through the volume. */
  fogSteps: number
  motionBlur: boolean
  /** Ceiling fixtures that cast real light at once; the rest only glow. */
  maxActiveLights: number
  /** Its eyes are never drawn smaller than this many device pixels, up to a limit in `entityFigure.ts`. */
  entityEyePx: number
  /** How bright the cold edge around its body is; 0 for none, where the haze already makes a silhouette of it. */
  entityRim: number
  /** Stretches of corridor, of 4 m each, for every place with old blood on its wall. */
  stainEvery: number
  /** Side in texels of the picture that all of it is cut from. */
  stainAtlas: number
}

export const TIERS: Record<Tier, TierSettings> = {
  high: {
    pixelRatioCap: 2, shadows: 'flashlight+fixtures', fog: 'volumetric', fogSteps: 24,
    motionBlur: true, maxActiveLights: 8, entityEyePx: 2.5, entityRim: 0,
    stainEvery: 4, stainAtlas: 1024,
  },
  mid: {
    pixelRatioCap: 1.5, shadows: 'flashlight', fog: 'volumetric-half', fogSteps: 12,
    motionBlur: false, maxActiveLights: 5, entityEyePx: 2.5, entityRim: 0,
    stainEvery: 5, stainAtlas: 1024,
  },
  low: {
    pixelRatioCap: 1, shadows: 'none', fog: 'cards', fogSteps: 0,
    motionBlur: false, maxActiveLights: 3, entityEyePx: 2.5, entityRim: 0.15,
    stainEvery: 10, stainAtlas: 512,
  },
}

/** `webgpu` is whether the renderer got a WebGPU backend; `query` is the page's query string, which wins over what was `chosen`. */
export function detectTier(env: {
  webgpu: boolean
  mobile: boolean
  cores?: number
  query?: string
  chosen?: 'auto' | Tier
}): Tier {
  const asked = new URLSearchParams(env.query).get('tier')
  if (asked === 'high' || asked === 'mid' || asked === 'low') return asked
  if (env.chosen && env.chosen !== 'auto') return env.chosen
  // Until a phone has been measured on `mid`, all get the same picture, whether they have WebGPU or not.
  if (env.mobile) return 'low'
  if (!env.webgpu) return 'mid'
  // An 8-core M1 manages only 43–50 fps on `high`.
  return (env.cores ?? 0) >= 10 ? 'high' : 'mid'
}
