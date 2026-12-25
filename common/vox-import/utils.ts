export const VOX_SCALE = 0.02

export function validVox(data: ArrayBuffer, wearable: boolean) {
  let valid = false
  try {
    require('@sh-dave/format-vox').VoxReader.read(data, (vox: any, error: string) => {
      if (error || vox?.models?.length !== 1 || !vox.models[0].length || !vox.sizes?.[0]) return
      const { x, y, z } = vox.sizes[0]
      valid = Math.min(x, y, z) > 0 && x + y + z <= (wearable ? 96 : 384)
    })
  } catch {
    return false
  }
  return valid
}

export function applyBuffers(mesh: BABYLON.Mesh, engine: BABYLON.AbstractEngine, positions: Int8Array, colors: Uint8Array, indices: Uint16Array | Uint32Array, voxels?: Int32Array) {
  // feature.ts syncPhysics reads this for the rapier voxel collider
  ;(mesh as any).voxels = voxels
  mesh.setVerticesBuffer(
    new BABYLON.VertexBuffer(engine, positions, BABYLON.VertexBuffer.PositionKind, {
      updatable: false,
      size: 3,
      type: BABYLON.VertexBuffer.BYTE,
      normalized: false,
    }),
  )
  mesh.setVerticesBuffer(
    new BABYLON.VertexBuffer(engine, colors, BABYLON.VertexBuffer.ColorKind, {
      updatable: false,
      size: 4,
      type: BABYLON.VertexBuffer.UNSIGNED_BYTE,
      normalized: true,
    }),
  )
  mesh.setIndices(indices)
  // Scale int8 voxel units to world without touching mesh.scaling (feature/attachment scale stays clean)
  mesh.setPreTransformMatrix(BABYLON.Matrix.Scaling(VOX_SCALE, VOX_SCALE, VOX_SCALE))
  mesh.refreshBoundingInfo()
}
