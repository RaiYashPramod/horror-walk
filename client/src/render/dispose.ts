import * as THREE from 'three/webgpu'

/** Resolves in a task of its own after the next frame has been drawn; soon, too, in a hidden page, which draws none. */
export const nextFrame = () =>
  new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame !== 'function') return void setTimeout(resolve)
    const late = setTimeout(resolve, 100)
    requestAnimationFrame(() => {
      clearTimeout(late)
      setTimeout(resolve)
    })
  })

/**
 * Marks something that every maze uses again, and that stays for as long as the page does: `disposeTree` leaves it alone.
 * A material that is made anew has to be built anew, too, and that holds up the frame in which it first shows.
 */
export function keep<T extends THREE.BufferGeometry | THREE.Material>(thing: T): T {
  thing.userData.shared = true
  return thing
}

/**
 * Frees every light and mesh under `root`, with their materials and the textures those use directly, each thing once
 * however many share it. What belongs to an `AssetLibrary` is left for that to free, and what is `keep` stays.
 */
export function disposeTree(root: THREE.Object3D): void {
  const owned = new Set<{ dispose(): void }>()
  root.traverse((o) => {
    if (o instanceof THREE.SpotLight && o.map) owned.add(o.map)
    if (o instanceof THREE.Light || o instanceof THREE.InstancedMesh) owned.add(o)
    if (!(o instanceof THREE.Mesh)) return
    const material = o.material as THREE.Material & { map?: THREE.Texture | null }
    if (!material.userData.shared) {
      if (material.map) owned.add(material.map)
      owned.add(material)
    }
    if (!o.geometry.userData.shared) owned.add(o.geometry)
  })
  for (const thing of owned) thing.dispose()
}
