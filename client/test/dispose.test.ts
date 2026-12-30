import maze from '@shared/map/maze-9.json'
import { BoxGeometry, type BufferGeometry, type Material, Mesh, MeshBasicNodeMaterial, Scene, SpotLight, Texture } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'
import { disposeTree, keep } from '../src/render/dispose'
import { MallLights } from '../src/render/lights'
import { TIERS } from '../src/render/tiers'
import { MallMap } from '../src/sim/map'

describe('disposeTree', () => {
  it('frees the torch cookie and every material, geometry and texture once, but nothing that is kept', () => {
    const scene = new Scene()
    const lights = new MallLights(scene, TIERS.high)
    lights.setMap(MallMap.parse(maze), 312)
    const own = new Mesh(new BoxGeometry(), new MeshBasicNodeMaterial({ map: new Texture() }))
    const lent = new Mesh(keep(new BoxGeometry()), keep(new MeshBasicNodeMaterial({ map: new Texture() })))
    scene.add(own, new Mesh(own.geometry, own.material), lent)
    const watch = (things: (Texture | Material | BufferGeometry | SpotLight)[]) =>
      things.map((thing) => {
        const cb = vi.fn()
        ;(thing as Texture).addEventListener('dispose', cb)
        return cb
      })
    const parts = ({ geometry, material }: typeof own) => [geometry, material, material.map!]
    const freed = watch([lights.flashlight.map!, ...parts(own), ...scene.children.filter((o) => o instanceof SpotLight)])
    const kept = watch(parts(lent))
    disposeTree(scene)
    for (const cb of freed) expect(cb).toHaveBeenCalledOnce()
    for (const cb of kept) expect(cb).not.toHaveBeenCalled()
  })
})
