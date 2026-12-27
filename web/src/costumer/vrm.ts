import { WebIO } from '@gltf-transform/core'
import { VRMC } from 'gltf-transform-vrm-extensions'
import { Costume, costumeLimit, costumeParts } from '../../../common/messages/costumes'
import { VOX_SCALE } from '../../../common/vox-import/utils'
import { armLift, MIXAMO_TO_HUMANOID } from '../../../src/avatar-animations'
import { runCompute } from '../../../src/mono-pool'

export async function costumeVrm(costume: Costume) {
  const { Matrix, Vector3 } = BABYLON
  const io = new WebIO().registerExtensions([VRMC])
  const doc = await io.read('/models/avatar.glb')
  const root = doc.getRoot()
  const scene = root.listScenes()[0]
  const mesh = root.listMeshes()[0]
  const skin = root.listSkins()[0]
  const joints = skin.listJoints()
  const names = joints.map((j) => j.getName())
  const inverse = skin.getInverseBindMatrices()!
  const bind = joints.map((_, i) => Matrix.FromArray(inverse.getArray()!, i * 16).invert())

  // Bake the T-pose and the VRM 0.x half turn into both the mesh and skeleton.
  const turn = Matrix.RotationY(Math.PI)
  const poses = names.map((name) => {
    const angle = armLift(name)
    if (!angle) return turn
    const pivot = bind[names.indexOf(name.startsWith('left') ? 'leftarm' : 'rightarm')].getTranslation()
    return Matrix.Translation(-pivot.x, -pivot.y, -pivot.z)
      .multiply(Matrix.RotationZ(angle))
      .multiply(Matrix.Translation(pivot.x, pivot.y, pivot.z))
      .multiply(turn)
  })
  const world = bind.map((m, i) => m.multiply(poses[i]))
  for (const node of root.listNodes()) {
    if (node.getMesh()) scene.addChild(node)
    else if (!joints.includes(node)) node.dispose()
  }
  scene.addChild(joints[0])
  skin.setSkeleton(joints[0])
  const nodes = root.listNodes()
  const humanBones = []
  for (const [i, joint] of joints.entries()) {
    const parent = joint.getParentNode()
    const pos = world[i].getTranslation()
    inverse.setElement(i, Matrix.Translation(-pos.x, -pos.y, -pos.z).asArray() as any)
    if (parent) pos.subtractInPlace(world[joints.indexOf(parent)].getTranslation())
    joint.setTranslation([pos.x, pos.y, pos.z]).setRotation([0, 0, 0, 1])
    const bone = MIXAMO_TO_HUMANOID[names[i]]
    if (bone) {
      joint.setName(bone)
      humanBones.push({ bone, node: nodes.indexOf(joint), useDefaultValues: true })
    }
    if (names[i] === 'lefttoe_end') joint.setName('LeftToe_End')
    if (names[i] === 'righttoe_end') joint.setName('RightToe_End')
  }

  const body = mesh.listPrimitives()[0]
  const ids = body.getAttribute('JOINTS_0')!.getArray()!
  const weights = body.getAttribute('WEIGHTS_0')!.getArray()!
  const v = new Vector3()
  const sum = new Vector3()
  for (const attr of ['POSITION', 'NORMAL']) {
    const data = body.getAttribute(attr)!.getArray() as Float32Array
    for (let i = 0; i < data.length / 3; i++) {
      sum.setAll(0)
      for (let k = i * 4; k < i * 4 + 4; k++) {
        if (!weights[k]) continue
        v.fromArray(data, i * 3)
        if (attr === 'NORMAL') Vector3.TransformNormalToRef(v, poses[ids[k]], v)
        else Vector3.TransformCoordinatesToRef(v, poses[ids[k]], v)
        sum.addInPlace(v.scaleInPlace(weights[k]))
      }
      if (attr === 'NORMAL') sum.normalize()
      sum.toArray(data, i * 3)
    }
  }

  const material = doc.createMaterial('Skin').setMetallicFactor(0).setBaseColorFactor([0.82, 0.81, 0.8, 1])
  body.setMaterial(material)
  if (costume.skin) {
    const image = new Image()
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(costume.skin)
    await image.decode()
    const canvas = new OffscreenCanvas(644, 641)
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
    const png = await canvas.convertToBlob()
    material
      .setBaseColorTexture(
        doc
          .createTexture()
          .setMimeType('image/png')
          .setImage(new Uint8Array(await png.arrayBuffer())),
      )
      .setAlphaMode('MASK')
  }

  const parts = costumeParts(costume.attachments)
    .slice(0, costumeLimit)
    .filter((a) => a.wid)
  const vox = parts.length ? doc.createMaterial('Wearables').setMetallicFactor(0) : null
  for (const part of parts) {
    const url = BABYLON.Tools.PreprocessUrl('/api/collectibles/' + encodeURIComponent(part.wid) + '/vox')
    const { positions, colors, indices } = await runCompute((w) => w.loadVox({ url, flipX: false, megavox: false, timeoutMs: 10000 }))
    const joint = names.indexOf(part.bone)
    const scale = Vector3.FromArray(part.scaling).scaleInPlace(VOX_SCALE)
    const rotation = Vector3.FromArray(part.rotation)
      .scaleInPlace(Math.PI / 180)
      .toQuaternion()
    const matrix = Matrix.Compose(scale, rotation, Vector3.FromArray(part.position)).multiply(world[joint])
    const count = positions.length / 3
    const points = new Float32Array(positions.length)
    const normals = new Float32Array(positions.length)
    const bones = new Uint8Array(count * 4)
    const weights = new Float32Array(count * 4)
    for (let i = 0; i < count; i++) {
      v.fromArray(positions, 3 * i)
      Vector3.TransformCoordinatesToRef(v, matrix, v)
      v.toArray(points, i * 3)
      bones[i * 4] = joint
      weights[i * 4] = 1
    }
    // The voxel mesher winds faces for Babylon. Mirrored pieces already have reversed winding.
    if (matrix.determinant() > 0) indices.reverse()
    BABYLON.VertexData.ComputeNormals(points, indices, normals, { useRightHandedSystem: true })
    // Opposing voxel faces can cancel at a shared vertex. glTF requires unit normals.
    for (let i = 0; i < normals.length; i += 3) {
      if (!normals[i] && !normals[i + 1] && !normals[i + 2]) normals[i + 1] = 1
    }
    const prim = doc.createPrimitive().setMaterial(vox)
    prim.setIndices(doc.createAccessor().setType('SCALAR').setArray(indices))
    prim.setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(points))
    prim.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(normals))
    prim.setAttribute('COLOR_0', doc.createAccessor().setType('VEC4').setArray(colors).setNormalized(true))
    prim.setAttribute('JOINTS_0', doc.createAccessor().setType('VEC4').setArray(bones))
    prim.setAttribute('WEIGHTS_0', doc.createAccessor().setType('VEC4').setArray(weights))
    mesh.addPrimitive(prim)
  }

  const vrm = doc.createExtension(VRMC)
  // The legacy VRM writer restores samplers from the input, which has no skin texture.
  if (costume.skin) Object.assign(vrm, { samplers: [{}] })
  vrm.data = {
    exporterVersion: 'Voxels',
    specVersion: '0.0',
    meta: {
      title: costume.name || 'Voxels',
      version: '1.0',
      author: 'Voxels',
      allowedUserName: 'OnlyAuthor',
      violentUssageName: 'Disallow',
      sexualUssageName: 'Disallow',
      commercialUssageName: 'Disallow',
      licenseName: 'Redistribution_Prohibited',
    },
    humanoid: { humanBones },
    firstPerson: { firstPersonBone: nodes.indexOf(joints[names.indexOf('head')]), firstPersonBoneOffset: { x: 0, y: 0.11, z: -0.08 }, meshAnnotations: [{ mesh: 0, firstPersonFlag: 'Auto' }] },
    blendShapeMaster: { blendShapeGroups: [] },
    secondaryAnimation: { boneGroups: [], colliderGroups: [] },
    materialProperties: root.listMaterials().map((m) => ({ name: m.getName(), shader: 'VRM_USE_GLTFSHADER', renderQueue: 2000, floatProperties: {}, vectorProperties: {}, textureProperties: {}, keywordMap: {}, tagMap: {} })),
  }
  return io.writeBinary(doc)
}
