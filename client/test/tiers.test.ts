import { describe, expect, it } from 'vitest'
import { detectTier, TIERS } from '../src/render/tiers'

describe('detectTier', () => {
  it.each([
    [{ webgpu: false, mobile: true }, 'low'],
    [{ webgpu: false, mobile: false }, 'mid'],
    [{ webgpu: false, mobile: false, cores: 32 }, 'mid'],
    [{ webgpu: true, mobile: true, cores: 16 }, 'low'],
    [{ webgpu: true, mobile: true }, 'low'],
    [{ webgpu: true, mobile: false, cores: 10 }, 'high'],
    [{ webgpu: true, mobile: false, cores: 8 }, 'mid'],
    [{ webgpu: true, mobile: false, cores: 4 }, 'mid'],
    [{ webgpu: true, mobile: false }, 'mid'],
  ] as const)('%o is %s', (env, tier) => {
    expect(detectTier(env)).toBe(tier)
  })

  it('lets ?tier= win over the hardware', () => {
    const desktop = { webgpu: true, mobile: false, cores: 16 }
    expect(detectTier({ ...desktop, query: 'tier=low' })).toBe('low')
    expect(detectTier({ ...desktop, query: '?fly=1&tier=mid' })).toBe('mid')
    expect(detectTier({ webgpu: false, mobile: true, query: '?tier=high' })).toBe('high')
    expect(detectTier({ webgpu: true, mobile: true, query: '?tier=mid' })).toBe('mid')
  })

  it('takes what the player chose, unless the address says otherwise', () => {
    const desktop = { webgpu: true, mobile: false, cores: 16 }
    expect(detectTier({ ...desktop, chosen: 'low' })).toBe('low')
    expect(detectTier({ ...desktop, chosen: 'auto' })).toBe('high')
    expect(detectTier({ ...desktop, chosen: 'low', query: '?tier=mid' })).toBe('mid')
  })

  it('ignores a tier that does not exist', () => {
    expect(detectTier({ webgpu: true, mobile: false, cores: 16, query: '?tier=ultra' })).toBe('high')
    expect(detectTier({ webgpu: true, mobile: false, cores: 16, query: '?tier=toString' })).toBe('high')
  })
})

describe('TIERS', () => {
  it('edges the entity only where there is no haze to stand out from', () => {
    expect([TIERS.high.entityRim, TIERS.mid.entityRim]).toEqual([0, 0])
    expect(TIERS.low.entityRim).toBeGreaterThan(0)
  })

  it('never ray-marches on low', () => {
    expect(TIERS.low).toMatchObject({ fog: 'cards', fogSteps: 0, shadows: 'none', motionBlur: false })
  })
})
