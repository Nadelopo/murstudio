import type { CharacterId } from '../core/characters'
import { layerNames, readVector, type VectorLayer } from './vector'
import { readRules, type ReactionRule } from '../reactions/rules'
import { numberIn, object } from './fields'
import { readSvgFace, type SvgFace } from '../svg-face/bindings'
import { prepareFace } from '../svg-face/prepare'

export { numberIn, object } from './fields'

export const features = ['left', 'right', 'mouth'] as const
export type Feature = typeof features[number]
export type Point = {
  x: number
  y: number
}

export type Region = Point & {
  width: number
  height: number
  angle: number
  enabled: boolean
  backing: string | null
}

type Face = Record<Feature, Region>
export type PngLayer = {
  kind: 'png'
  data: string
}

type PresetLayer = {
  kind: 'preset'
  name: 'body' | 'base' | 'front'
  source: 'body' | 'base' | 'front' | 'overlay'
}

type Description = {
  revision: number
  name: string
  width: number
  height: number
  pivot: Point
  face: Face
  rules: ReactionRule[]
}

export type SvgCharacter = Description & {
  id: 'custom'
  version: 2
  layers: [VectorLayer]
  svgFace: SvgFace
}

export type CustomCharacter = SvgCharacter | Description & {
  id: 'custom'
  version: 1
  layers: [PngLayer | VectorLayer]
}

export type Preset = Description & {
  version: 1
  id: CharacterId
  layers: PresetLayer[]
}

export type Character = CustomCharacter | Preset

export type Wardrobe = {
  revision: number
  active: boolean
  character: CustomCharacter | null
  presetRules?: Partial<Record<CharacterId, ReactionRule[]>>
}

export type ArtNotice = Wardrobe & { broken?: boolean; preset?: CharacterId }
export type ArtGrant = { token: string; expected: number }

export type ArtAction =
  | {
    action: 'rules'
    preset: CharacterId
    rules: ReactionRule[]
  }
  | { action: 'save'; character: CustomCharacter }
  | { action: 'hide'; preset: CharacterId }
  | { action: 'activate' | 'delete' | 'discardBroken' }

export function emptyWardrobe(): Wardrobe {
  return { revision: 0, active: false, character: null }
}

export function defaultFace(width: number, height: number): Face {
  const size = Math.min(width, height)
  const region = (x: number, y: number, w: number, h: number): Region => ({
    x, y,
    width: Math.max(.02, w * size / width),
    height: Math.max(.02, h * size / height),
    angle: 0, enabled: true, backing: null,
  })
  const gap = .17 * size / width
  return {
    left: region(.5 - gap, .42, .215, .196),
    right: region(.5 + gap, .42, .215, .196),
    mouth: region(.5, .42 + .228 * size / height, .24, .182),
  }
}

export function fromPng(image: { width: number; height: number; data: string }, name: string): CustomCharacter {
  const { width, height, data } = image
  return {
    version: 1, revision: 0, id: 'custom', name, width, height,
    layers: [{ kind: 'png', data }],
    pivot: { x: .5, y: .5 },
    face: defaultFace(width, height),
    rules: [],
  }
}

export function fromVector(source: VectorLayer, name: string): SvgCharacter {
  const layer = readVector(source)
  const { width, height } = layer
  return {
    version: 2, revision: 0, id: 'custom', name, width, height, layers: [layer], rules: [],
    ...prepareFace(layer, defaultFace(width, height)),
  }
}

function position(point: Record<string, unknown>): Point {
  return { x: numberIn(point.x, 0, 1), y: numberIn(point.y, 0, 1) }
}

function region(value: unknown): Region {
  const area = object(value, ['x', 'y', 'width', 'height', 'angle', 'enabled', 'backing'])
  const { enabled, backing } = area
  if (typeof enabled !== 'boolean' || (backing !== null &&
      (typeof backing !== 'string' || !/^#[a-fA-F0-9]{6}$/.test(backing)))) {
    throw new Error('Проверьте видимость и цвет подложки.')
  }
  return {
    ...position(area),
    width: numberIn(area.width, .02, 1), height: numberIn(area.height, .02, 1),
    angle: numberIn(area.angle, -180, 180), enabled, backing,
  }
}

function readLayers(value: unknown): CustomCharacter['layers'] {
  if (!Array.isArray(value) || value.length !== 1) {
    throw new Error('Проверьте количество слоёв.')
  }

  if (value[0]?.kind === 'svg') {
    return [readVector(value[0])]
  }
  const { kind, data } = object(value[0], ['kind', 'data'])
  if (kind !== 'png' || typeof data !== 'string' || !data.startsWith('data:image/png;base64,') ||
      data.length > 8 * 1024 * 1024 + 22) {
    throw new Error('Нужен PNG до 6 МБ.')
  }
  return [{ kind, data }]
}

// Из неизвестного документа не копируем произвольные поля или атрибуты.
// Пиксели дополнительно проверяются при декодировании и на стороне сервера.
export function readCharacter(value: unknown): CustomCharacter {
  const fields = ['version', 'revision', 'id', 'name', 'width', 'height', 'layers', 'pivot', 'face', 'rules']
  if (value && typeof value === 'object' && 'version' in value && value.version === 2) {
    fields.push('svgFace')
  }
  const record = object(value, fields)
  const { name, revision } = record
  if ((record.version !== 1 && record.version !== 2) || record.id !== 'custom' || typeof revision !== 'number' ||
      !Number.isSafeInteger(revision) || revision < 0) {
    throw new Error('Формат персонажа не поддерживается.')
  }
  if (typeof name !== 'string' || !name.trim() || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new Error('Введите имя от 1 до 40 символов.')
  }

  const layers = readLayers(record.layers)
  const layer = layers[0]
  const width = numberIn(record.width, .01, 4096)
  const height = numberIn(record.height, .01, 4096)
  if (layer.kind === 'png' && (!Number.isInteger(width) || !Number.isInteger(height) || width * height > 4_194_304)) {
    throw new Error('Проверьте размеры рисунка. Предел 4 194 304 пикселя.')
  }
  if (layer.kind === 'svg' && (width !== layer.width || height !== layer.height)) {
    throw new Error('Размер рисунка не совпадает с размерами SVG.')
  }

  const face = object(record.face, [...features])
  const description: Description = {
    revision, name: name.trim(), width, height,
    pivot: position(object(record.pivot, ['x', 'y'])),
    face: { left: region(face.left), right: region(face.right), mouth: region(face.mouth) },
    rules: readRules(record.rules, layer.kind === 'svg' ? layerNames(layer) : []),
  }
  if (record.version === 1) {
    return { ...description, id: 'custom', version: 1, layers }
  }
  if (layer.kind !== 'svg') {
    throw new Error('Привязки к слоям доступны только в SVG.')
  }
  return { ...description, id: 'custom', version: 2, layers: [layer], svgFace: readSvgFace(record.svgFace, layer) }
}
