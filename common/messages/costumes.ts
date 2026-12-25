import * as t from 'io-ts'

export type BoneNames =
  | 'hips'
  | 'spine'
  | 'spine1'
  | 'spine2'
  | 'neck'
  | 'head'
  | 'headtop_end'
  | 'leftshoulder'
  | 'leftarm'
  | 'leftforearm'
  | 'lefthand'
  | 'lefthandindex1'
  | 'lefthandindex2'
  | 'lefthandindex3'
  | 'lefthandindex4'
  | 'rightshoulder'
  | 'rightarm'
  | 'rightforearm'
  | 'righthand'
  | 'righthandindex1'
  | 'righthandindex2'
  | 'righthandindex3'
  | 'righthandindex4'
  | 'leftupleg'
  | 'leftleg'
  | 'leftfoot'
  | 'lefttoebase'
  | 'lefttoe_end'
  | 'rightupleg'
  | 'rightleg'
  | 'rightfoot'
  | 'righttoebase'
  | 'righttoe_end'

export const BoneNames: BoneNames[] = [
  'hips',
  'spine',
  'spine1',
  'spine2',
  'neck',
  'head',
  'headtop_end',
  'leftshoulder',
  'leftarm',
  'leftforearm',
  'lefthand',
  'lefthandindex1',
  'lefthandindex2',
  'lefthandindex3',
  'lefthandindex4',
  'rightshoulder',
  'rightarm',
  'rightforearm',
  'righthand',
  'righthandindex1',
  'righthandindex2',
  'righthandindex3',
  'righthandindex4',
  'leftupleg',
  'leftleg',
  'leftfoot',
  'lefttoebase',
  'lefttoe_end',
  'rightupleg',
  'rightleg',
  'rightfoot',
  'righttoebase',
  'righttoe_end',
]

export const CostumeAttachment = t.intersection(
  [
    t.type({
      bone: t.string,
      wid: t.string,
      position: t.array(t.number),
      rotation: t.array(t.number),
      scaling: t.array(t.number),
    }),
    t.partial({
      wearable: t.type({ id: t.string, name: t.string }),
    }),
  ],
  'CostumeAttachment',
)

export type CostumeAttachment = t.TypeOf<typeof CostumeAttachment>
export type Fit = Pick<CostumeAttachment, 'position' | 'rotation' | 'scaling'>

export function wearableFit(settings?: Fit | null) {
  if (!settings) return
  const { position, rotation, scaling } = settings
  const vector = (v: number[], min: number, max: number) => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n) && n >= min && n <= max)
  if (vector(position, -2, 2) && vector(rotation, -360, 360) && vector(scaling, 0.1, 1.25)) return { position, rotation, scaling }
}

export const Costume = t.type(
  {
    id: t.number,
    default_color: t.union([t.undefined, t.string]),
    skin: t.string,
    name: t.string,
    attachments: t.union([t.array(CostumeAttachment), t.null]),
    wallet: t.union([t.undefined, t.string]),
  },
  'Costume',
)
export type Costume = t.TypeOf<typeof Costume>

export const costumeLimit = 12

export function boneName(name?: string) {
  const bone = name?.toLowerCase() as BoneNames
  return BoneNames.includes(bone) ? bone : 'hips'
}

// Legacy outfits can have missing bones or incomplete transforms.
export function costumeParts(parts?: CostumeAttachment[] | null) {
  const vector = (v: number[], fallback = 0) => [v?.[0] ?? fallback, v?.[1] ?? fallback, v?.[2] ?? fallback]
  return (parts ?? []).map(({ bone, wid, position, rotation, scaling, wearable }) => ({
    bone: boneName(bone),
    wid,
    position: vector(position),
    rotation: vector(rotation),
    scaling: vector(scaling, 0.5),
    wearable,
  }))
}
