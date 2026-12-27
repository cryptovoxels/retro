import type { Document, Primitive } from '@gltf-transform/core'
import { costumeLimit } from '../common/messages/costumes'
import { humanoidBones } from './vrm-bones'

const REQUIRED_BONES = ['hips', 'spine', 'head', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot'] as const

const MAX_TEXTURES = 1
const MAX_MATERIALS = 2
const MAX_TRIANGLES = 5000
const BODY_TRIANGLES = 1500
const MID_WEARABLES = 12000
const COSTUME_TRIANGLES = 131072
const COSTUME_BYTES = 8 * 1024 * 1024
const MAX_JOINTS = 100
const MAX_BYTES = 5 * 1024 * 1024
const MIN_HEIGHT = 1
const MAX_HEIGHT = 2
const MAX_FOOTPRINT = 2

export type CompileVrmResult = {
  bytes: Uint8Array | null
  errors: string[]
  changes?: string
}

async function loadLibs() {
  const [{ WebIO }, functions, vrmExt, { MeshoptSimplifier, MeshoptEncoder }] = await Promise.all([import('@gltf-transform/core'), import('@gltf-transform/functions'), import('gltf-transform-vrm-extensions'), import('meshoptimizer')])
  return { WebIO, functions, vrmExt, MeshoptSimplifier, MeshoptEncoder }
}

function countTriangles(doc: Document): number {
  let tris = 0
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const indices = prim.getIndices()
      if (indices) {
        tris += indices.getCount() / 3
        continue
      }
      const pos = prim.getAttribute('POSITION')
      if (pos) tris += pos.getCount() / 3
    }
  }
  return Math.floor(tris)
}

function countJoints(doc: Document): number {
  let n = 0
  for (const skin of doc.getRoot().listSkins()) {
    n += skin.listJoints().length
  }
  return n
}

function humanoidFromDoc(doc: Document): Record<string, string> {
  const root = doc.getRoot() as any
  // legacy VRM 0.x: humanBones is an array of { bone, node } with raw node indices
  const legacy = root.listExtensionsUsed?.()?.find((e: any) => e.extensionName === 'VRM')
  const bonesArr = legacy?.data?.humanoid?.humanBones
  if (!Array.isArray(bonesArr)) return {}
  const nodes = root.listNodes()
  const out: Record<string, string> = {}
  for (const b of bonesArr) {
    const node = typeof b?.node === 'number' ? nodes[b.node] : null
    if (b?.bone && node) out[b.bone] = node.getName()
  }
  return out
}

function hasExt(doc: Document, name: string): boolean {
  return doc
    .getRoot()
    .listExtensionsUsed()
    .some((e) => e.extensionName === name)
}

export function vrmTest(doc: Document, compiledBytes?: number): string[] {
  const errors: string[] = []

  if (hasExt(doc, 'VRMC_vrm') && !hasExt(doc, 'VRM')) {
    errors.push('this is VRM 1.0 - re-export as VRM 0.x')
    return errors
  }
  if (!hasExt(doc, 'VRM')) {
    errors.push('not a VRM 0.x file (missing VRM)')
    return errors
  }

  const humanoid = humanoidFromDoc(doc)
  for (const bone of REQUIRED_BONES) {
    if (!humanoid[bone]) errors.push(`missing humanoid bone: ${bone}`)
  }

  const textures = doc.getRoot().listTextures().length
  if (textures > MAX_TEXTURES) errors.push(`${textures} textures (max ${MAX_TEXTURES})`)

  const materials = doc.getRoot().listMaterials().length
  if (materials > MAX_MATERIALS) errors.push(`${materials} materials (max ${MAX_MATERIALS})`)

  const tris = countTriangles(doc)
  const costume = costumeMesh(doc)
  const limit = costume ? COSTUME_TRIANGLES : MAX_TRIANGLES
  if (tris > limit) errors.push(`${tris} triangles (max ${limit})`)

  const joints = countJoints(doc)
  if (joints > MAX_JOINTS) errors.push(`${joints} joints (max ${MAX_JOINTS})`)

  const maxBytes = costume ? COSTUME_BYTES : MAX_BYTES
  if (compiledBytes != null && compiledBytes > maxBytes) {
    errors.push(`compiled size ${(compiledBytes / 1024 / 1024).toFixed(1)}MB (max ${maxBytes / 1024 / 1024}MB)`)
  }

  return errors
}

async function boundsErrors(doc: Document, getBounds: (n: any) => { min: number[]; max: number[] }): Promise<string[]> {
  const errors: string[] = []
  const scene = doc.getRoot().getDefaultScene() || doc.getRoot().listScenes()[0]
  if (!scene) {
    errors.push('no scene')
    return errors
  }
  const { min, max } = getBounds(scene)
  const sx = max[0] - min[0]
  const sy = max[1] - min[1]
  const sz = max[2] - min[2]
  if (sy < MIN_HEIGHT) errors.push(`height ${sy.toFixed(2)}m under ${MIN_HEIGHT}m`)
  if (sy > MAX_HEIGHT) errors.push(`height ${sy.toFixed(2)}m over ${MAX_HEIGHT}m`)
  if (sx > MAX_FOOTPRINT || sz > MAX_FOOTPRINT) {
    errors.push(`footprint ${sx.toFixed(2)}x${sz.toFixed(2)} outside ${MAX_FOOTPRINT}x${MAX_FOOTPRINT}`)
  }
  // overall box must fit in 2x2x2
  if (sx > MAX_FOOTPRINT || sy > MAX_FOOTPRINT || sz > MAX_FOOTPRINT) {
    // height already checked separately; footprint covers xz. keep one clear msg for full box.
  }
  return errors
}

/** Merge prims to cut draw calls. join() skips skinned nodes, so do it by hand:
 * within each mesh (skin is constant) group by material, skip morph targets
 * (joinPrimitives refuses them - keeps the VRoid face prim separate), merge each
 * group of 2+. Nodes are untouched, so 0.x humanoid node indices stay valid. */
function mergePrims(doc: Document, joinPrimitives: (prims: any[]) => any) {
  for (const mesh of doc.getRoot().listMeshes()) {
    const groups = new Map<any, any[]>()
    for (const prim of mesh.listPrimitives()) {
      if (prim.listTargets().length) continue
      const mat = prim.getMaterial()
      const arr = groups.get(mat)
      if (arr) arr.push(prim)
      else groups.set(mat, [prim])
    }
    for (const prims of groups.values()) {
      if (prims.length < 2) continue
      let merged: any
      try {
        merged = joinPrimitives(prims)
      } catch {
        continue
      }
      for (const p of prims) p.dispose()
      mesh.addPrimitive(merged)
    }
  }
}

type VrmLibs = Awaited<ReturnType<typeof loadLibs>>

// The Costumer exports one Woody skin and up to twelve rigid, vertex-coloured pieces.
// Check the actual layout before applying the native outfit budget.
function costumeMesh(doc: Document) {
  const root = doc.getRoot()
  const vrm = root.listExtensionsUsed().find((e) => e.extensionName === 'VRM') as any
  const meshes = root.listMeshes()
  if (vrm?.data?.exporterVersion !== 'Voxels' || meshes.length !== 1 || root.listSkins().length !== 1) return
  const [body, ...parts] = meshes[0].listPrimitives()
  if (parts.length > costumeLimit || body?.getMaterial()?.getName() !== 'Skin' || body.getIndices()?.getCount() !== 18668 * 3) return
  if (root.listNodes().filter((n) => n.getMesh()).length !== 1 || root.listAnimations().length) return
  for (const p of [body, ...parts]) {
    if (!p.getIndices() || p.getMode() !== 4 || p.listTargets().length || !p.getAttribute('JOINTS_0') || !p.getAttribute('WEIGHTS_0')) return
    if (p !== body && (p.getMaterial()?.getName() !== 'Wearables' || !p.getAttribute('COLOR_0'))) return
  }
  return meshes[0]
}

// Share the full mesh's vertices across all three distances.
function costumeLod(doc: Document, { functions, MeshoptSimplifier }: VrmLibs) {
  const mesh = doc.getRoot().listMeshes()[0]
  const [body, ...parts] = mesh.listPrimitives()
  const indices = (p: Primitive) => new Uint32Array(p.getIndices()!.getArray()!)
  const positions = (p: Primitive) => p.getAttribute('POSITION')!.getArray() as Float32Array
  const count = (p: Primitive) => p.getIndices()!.getCount() / 3
  const clothing = parts.reduce((sum, p) => sum + count(p), 0)
  const budget = Math.max(BODY_TRIANGLES, MAX_TRIANGLES - clothing)
  const [skin] = MeshoptSimplifier.simplify(indices(body), positions(body), 3, budget * 3, 0.01)
  const [mid] = MeshoptSimplifier.simplify(indices(body), positions(body), 3, 5000 * 3, 0.01)
  body.getMaterial()!.setExtras({ voxelsLod: Array.from(skin), voxelsMid: Array.from(mid) })
  if (!parts.length) return

  // Only weights of 0 or 1 can be packed losslessly.
  for (const p of parts) {
    const weights = p.getAttribute('WEIGHTS_0')!
    const w = weights.getArray()!
    if (!weights.getNormalized() && w.every((v) => v === 0 || v === 1)) weights.setArray(Uint8Array.from(w, (v) => v * 255)).setNormalized(true)
  }
  const material = parts[0].getMaterial()!
  const sizes = parts.map(count)
  if (clothing > MAX_TRIANGLES - budget && (parts.length > 1 || !material.getExtras().voxelsLod)) {
    // joinPrimitives renumbers vertices but preserves triangle order. Track the
    // source index offsets so hands, shoes and small accessories stay separate.
    function offsets(limit: number) {
      const result: number[] = []
      let start = 0
      let remaining = limit
      let total = sizes.reduce((sum, n) => sum + Math.sqrt(n), 0)
      for (const [i, part] of parts.entries()) {
        const src = indices(part)
        const pos = positions(part)
        const share = Math.sqrt(sizes[i])
        const target = Math.min(sizes[i], Math.floor((remaining * share) / total)) * 3
        let reduced = src
        if (limit === MID_WEARABLES && target < src.length) {
          // Keep colour boundaries on faces and logos when collapsing voxel edges.
          const color = part.getAttribute('COLOR_0')!
          const rgb = new Float32Array(color.getCount() * color.getElementSize())
          const sample: number[] = []
          for (let j = 0; j < color.getCount(); j++) rgb.set(color.getElement(j, sample), j * color.getElementSize())
          reduced = MeshoptSimplifier.simplifyWithAttributes(src, pos, 3, rgb, color.getElementSize(), [0.1, 0.1, 0.1], null, target, 1, ['Permissive'])[0]
        }
        if (reduced.length > target) reduced = MeshoptSimplifier.simplifySloppy(src, pos, 3, null, target, 1)[0]
        const lookup = new Uint32Array(pos.length / 3)
        for (let j = 0; j < src.length; j++) lookup[src[j]] = start + j
        for (const index of reduced) result.push(lookup[index])
        remaining -= reduced.length / 3
        total -= share
        start += src.length
      }
      return result
    }
    const far = offsets(MAX_TRIANGLES - budget)
    const middle = clothing > MID_WEARABLES ? offsets(MID_WEARABLES) : undefined
    mergePrims(doc, functions.joinPrimitives)
    const joined = mesh.listPrimitives()[1].getIndices()!.getArray()!
    material.setExtras({ voxelsLod: far.map((i) => joined[i]), voxelsMid: middle?.map((i) => joined[i]) })
  } else {
    mergePrims(doc, functions.joinPrimitives)
  }
}

function fitCostume(doc: Document, { functions }: VrmLibs) {
  const root = doc.getRoot()
  const parts = root.listMeshes()[0].listPrimitives()
  // Scale the bind pose together with the geometry so hats and wings still follow the rig.
  const { min, max } = functions.getBounds(root.getDefaultScene() || root.listScenes()[0])
  const scale = Math.min(MAX_HEIGHT / (max[1] - min[1]), MAX_FOOTPRINT / Math.max(max[0] - min[0], max[2] - min[2])) * 0.9999
  if (scale >= 1) return 1
  for (const node of root.listNodes()) {
    const [x, y, z] = node.getTranslation()
    node.setTranslation([x * scale, y * scale, z * scale])
  }
  for (const pos of new Set(parts.map((p) => p.getAttribute('POSITION')!))) {
    const values = pos.getArray()!
    for (let i = 0; i < values.length; i++) values[i] *= scale
  }
  const bind = root.listSkins()[0].getInverseBindMatrices()!.getArray()!
  for (let i = 12; i < bind.length; i += 16) {
    bind[i] *= scale
    bind[i + 1] *= scale
    bind[i + 2] *= scale
  }
  return scale
}

export async function compileVrm(file: File): Promise<CompileVrmResult> {
  const libs = await loadLibs()
  const { WebIO, functions, vrmExt, MeshoptSimplifier, MeshoptEncoder } = libs
  const io = new WebIO().registerExtensions(vrmExt.VRMC_VRM_EXTENSIONS)

  let doc: Document
  try {
    const buf = new Uint8Array(await file.arrayBuffer())
    doc = await io.readBinary(buf)
  } catch (e) {
    return { bytes: null, errors: [`failed to read VRM: ${e instanceof Error ? e.message : String(e)}`] }
  }

  const early = vrmTest(doc)
  if (early.some((e) => e.includes('VRM 1.0') || e.includes('not a VRM'))) {
    return { bytes: null, errors: early }
  }

  const trisBefore = countTriangles(doc)
  let scale = 1
  try {
    await Promise.all([MeshoptEncoder.ready, MeshoptSimplifier.ready])
    const costume = costumeMesh(doc)
    if (costume && trisBefore > COSTUME_TRIANGLES) return { bytes: null, errors: early }
    await doc.transform(functions.dedup(), functions.weld())
    if (costume) {
      costumeLod(doc, libs)
      scale = fitCostume(doc, libs)
    } else {
      if (trisBefore > MAX_TRIANGLES) {
        const ratio = Math.max(0.05, MAX_TRIANGLES / trisBefore)
        await doc.transform(functions.simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.01 }))
      }
      mergePrims(doc, functions.joinPrimitives)
    }
    // keepLeaves: raw node indices in the legacy VRM humanoid block must not shift
    await doc.transform(functions.prune({ keepLeaves: true }), functions.textureCompress({ targetFormat: costume ? 'png' : 'webp', resize: [1024, 1024] }))
    if (!costume) await doc.transform(functions.reorder({ encoder: MeshoptEncoder }))
  } catch (e) {
    return { bytes: null, errors: [`compile failed: ${e instanceof Error ? e.message : String(e)}`] }
  }

  const errors = [...vrmTest(doc), ...(await boundsErrors(doc, functions.getBounds))]
  if (errors.length) return { bytes: null, errors }

  let bytes: Uint8Array
  try {
    bytes = await io.writeBinary(doc)
    // Don't reject an existing outfit just because the extra tier pushed it over 8 MiB.
    if (bytes.byteLength > COSTUME_BYTES && costumeMesh(doc)) {
      for (const material of doc.getRoot().listMaterials()) delete material.getExtras().voxelsMid
      bytes = await io.writeBinary(doc)
    }
  } catch (e) {
    return { bytes: null, errors: [`write failed: ${e instanceof Error ? e.message : String(e)}`] }
  }

  const final = vrmTest(doc, bytes.byteLength)
  if (final.length) return { bytes: null, errors: final }

  // canary: a shifted node index silently breaks the humanoid map - catch it here
  const map = humanoidBones(bytes.buffer as ArrayBuffer)
  for (const bone of REQUIRED_BONES) {
    if (!map[bone]) return { bytes: null, errors: [`compile corrupted humanoid (missing ${bone})`] }
  }

  const changes = []
  const triangles = countTriangles(doc)
  if (triangles < trisBefore) changes.push(`detail reduced from ${trisBefore.toLocaleString()} to ${triangles.toLocaleString()} triangles`)
  if (scale < 1) changes.push(`scaled to ${Math.round(scale * 100)}% to fit`)
  return { bytes, errors: [], changes: changes.join(', ') }
}
