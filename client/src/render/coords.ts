// The one place where simulation space meets Three.js space.
//
// The sim is left-handed seen y-up: yaw 0 faces +z, yaw turns toward +x, and strafe-right while facing +z moves
// toward +x. Three.js is right-handed, so sim (x, z) is drawn at scene (x, y, −z). Never negate z anywhere else.
import { Vector3, type Camera } from 'three/webgpu'
import type { Vec2 } from '../sim/types'

/** Metres from the floor to the eyes, and ears, of someone standing. */
export const EYE_STAND = 1.65

/** Writes to `out` if given, so per-frame callers need not allocate. */
export function toScene(p: Vec2, y: number, out = new Vector3()): Vector3 {
  return out.set(p.x, y, -p.z)
}

/** Points a camera along sim `yaw` (0..65535) and `pitch` (±16384, up positive). */
export function aimCamera(camera: Camera, yaw: number, pitch: number): void {
  camera.rotation.set((pitch * (Math.PI / 2)) / 16384, (-yaw * 2 * Math.PI) / 65536, 0, 'YXZ')
}
