import type { ArtNotice, Feature } from '../art/model'
import { numberIn, object } from '../art/fields'
import { maxDepth, maxNodes, type VectorLayer } from '../art/vector'
import { combineBounds, measureVector, type Bounds, type Geometry } from './geometry'

export const primary = ['eye-left', 'eye-right', 'mouth'] as const
export const roles = [
  ...primary, 'head', 'pupil-left', 'pupil-right', 'brow-left', 'brow-right', 'lid-left', 'lid-right', 'mouth-open',
] as const
export type Role = typeof roles[number]
export type Primary = typeof primary[number]
export type Bindings = Partial<Record<Role, number[][]>>

export type SvgFace = {
  bindings: Bindings
  standard: Feature[]
  still: Role[]
  mouth: {
    height: number
    offsetX: number
    offsetY: number
    color: string
  }
  pupilRange: number
  gazeSensitivity: number
  browSensitivity: number
}

export const featureFor: Record<Primary, Feature> = { 'eye-left': 'left', 'eye-right': 'right', mouth: 'mouth' }
export const baseRole: Partial<Record<Role, Primary>> = {
  'pupil-left': 'eye-left', 'pupil-right': 'eye-right',
  'lid-left': 'eye-left', 'lid-right': 'eye-right', 'mouth-open': 'mouth',
}

export function isPrimary(role: Role): role is Primary {
  return Object.hasOwn(featureFor, role)
}

export function isAlternate(role: Role) {
  return role === 'lid-left' || role === 'lid-right' || role === 'mouth-open'
}

export function hasActivePupils({ bindings, standard }: SvgFace) {
  return !!((bindings['pupil-left'] && !standard.includes('left')) ||
    (bindings['pupil-right'] && !standard.includes('right')))
}

export function hasActiveBrows({ bindings }: SvgFace) {
  return !!(bindings['brow-left'] || bindings['brow-right'])
}

export function needsExtendedPose(value: ArtNotice) {
  if (!value.active || value.character?.version !== 2) {
    return false
  }

  const { svgFace } = value.character
  return hasActiveBrows(svgFace) || hasActivePupils(svgFace)
}

export const defaultMouthHeight = .55

export function defaultSvgFace(): SvgFace {
  return {
    bindings: {}, standard: [], still: [],
    mouth: { height: defaultMouthHeight, offsetX: 0, offsetY: 0, color: '#512638' },
    pupilRange: .8, gazeSensitivity: 1, browSensitivity: 1,
  }
}

// Проверенный рисунок неизменяем. Новая загрузка всегда создаёт новый ключ,
// а смена имени, позы, правил и правки рамок не требуют повторных измерений.
const geometry = new WeakMap<VectorLayer, Map<string, Geometry>>()

export function geometryFor(layer: VectorLayer) {
  let index = geometry.get(layer)
  if (!index) {
    index = measureVector(layer)
    geometry.set(layer, index)
  }
  return index
}

export function inside(path: number[], ancestor: number[]) {
  return path.length > ancestor.length && ancestor.every((part, i) => part === path[i])
}

function overlaps(a: number[], b: number[]) {
  const shorter = a.length > b.length ? b : a
  return shorter.every((part, i) => part === a[i] && part === b[i])
}

export function roleBounds(layer: VectorLayer, role: Role, paths: number[][]): Bounds | null {
  const index = geometryFor(layer)
  const boxes = []
  for (const path of paths) {
    const item = index.get(path.join('.'))
    const bounds = isAlternate(role) ? item?.alternate : item?.bounds
    if (!bounds) {
      return null
    }
    boxes.push(bounds)
  }

  const area = combineBounds(boxes)
  if (!area || area.width <= 0 ||
      (!area.height && role !== 'mouth' && !role.startsWith('lid-') && !role.startsWith('brow-'))) {
    return null
  }
  return area
}

export type Conflict = 'overlap' | 'pupil' | 'head' | 'alternate' | 'empty'

// Проверяем по индексам в дереве, а не по совпадению рамок. Даже у логических
// групп ни один из предков не должен второй раз двигать уже выбранную деталь.
export function conflict(layer: VectorLayer, bindings: Bindings, role: Role): Conflict | undefined {
  const paths = bindings[role]
  if (!paths) return
  if (!roleBounds(layer, role, paths)) {
    return 'empty'
  }

  const base = baseRole[role]
  if (base && isAlternate(role) && !bindings[base]) {
    return 'alternate'
  }
  if (base && role.startsWith('pupil-') && paths.some(path =>
    !bindings[base]?.some(eye => inside(path, eye)))) {
    return 'pupil'
  }

  for (const [i, path] of paths.entries()) {
    if (paths.some((other, j) => j < i && overlaps(path, other))) {
      return 'overlap'
    }
    if (role !== 'head' && bindings.head && !bindings.head.some(head => inside(path, head))) {
      return 'head'
    }

    for (const target of roles) {
      if (target === role || target === 'head') continue

      const others = bindings[target]
      if (!others) continue

      if (role === 'head' && i === 0) {
        if (others.some(part => !paths.some(head => inside(part, head)))) {
          return 'head'
        }
      } else if (role !== 'head' && others.some(other => overlaps(path, other) &&
          !(role.startsWith('pupil-') && base === target && inside(path, other)) &&
          !(target.startsWith('pupil-') && baseRole[target] === role && inside(other, path)))) {
        return 'overlap'
      }
    }
  }
}

function choices<T extends string>(value: unknown, allowed: readonly T[]): T[] {
  if (!Array.isArray(value) || value.length > allowed.length || new Set(value).size !== value.length ||
      !value.every(item => allowed.includes(item))) {
    throw new Error('Проверьте выбранные роли SVG.')
  }
  return [...value]
}

function readBindings(input: unknown, layer: VectorLayer, still: Role[]): Bindings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Нужны привязки SVG.')
  }
  const bindings: Bindings = {}
  let total = 0
  for (const role of choices(Object.keys(input), roles)) {
    const paths = (input as Record<string, unknown>)[role]
    if (!Array.isArray(paths) || !paths.length || (total += paths.length) > maxNodes || still.includes(role)) {
      throw new Error('Проверьте количество и назначение слоёв SVG.')
    }

    bindings[role] = paths.map(path => {
      if (!Array.isArray(path) || !path.length || path.length > maxDepth ||
          !path.every(n => Number.isInteger(n) && n >= 0 && n < maxNodes)) {
        throw new Error('Проверьте путь к слою SVG.')
      }
      return [...path]
    })
  }
  for (const role of roles) {
    if (conflict(layer, bindings, role)) {
      throw new Error('Проверьте видимость и вложенность слоя ' + role + '.')
    }
  }
  return bindings
}

export function readSvgFace(value: unknown, layer: VectorLayer): SvgFace {
  const fields = object(value, ['bindings', 'standard', 'still', 'mouth', 'pupilRange', 'gazeSensitivity', 'browSensitivity'])
  const standard = choices(fields.standard, Object.values(featureFor))
  const still = choices(fields.still, roles)
  if (still.some(role => isPrimary(role) && standard.includes(featureFor[role]))) {
    throw new Error('Для каждой черты лица выберите один способ движения.')
  }
  const mouth = object(fields.mouth, ['height', 'offsetX', 'offsetY', 'color'])
  if (typeof mouth.color !== 'string' || !/^#[\da-f]{6}$/i.test(mouth.color)) {
    throw new Error('Для цвета рта укажите шесть цифр в формате #RRGGBB.')
  }

  return {
    bindings: readBindings(fields.bindings, layer, still), standard, still,
    mouth: {
      height: numberIn(mouth.height, .05, 1),
      offsetX: numberIn(mouth.offsetX, -.5, .5),
      offsetY: numberIn(mouth.offsetY, -.5, .5),
      color: mouth.color,
    },
    pupilRange: numberIn(fields.pupilRange, 0, 1),
    gazeSensitivity: numberIn(fields.gazeSensitivity, 0, 2),
    browSensitivity: numberIn(fields.browSensitivity, 0, 2),
  }
}
