import type { Region, SvgCharacter } from '../art/model'
import type { VectorLayer } from '../art/vector'
import {
  baseRole, conflict, defaultSvgFace, featureFor, geometryFor, isPrimary, primary, roleBounds, roles,
  type Bindings, type Conflict, type Role, type SvgFace,
} from './bindings'
import type { Bounds, Geometry } from './geometry'

const names = new Map<string, Role>()
for (const role of roles) {
  const [part, side] = role.split('-')
  if (side === 'left' || side === 'right') {
    for (const word of [part, ...(part === 'brow' ? ['eyebrow'] : part === 'lid' ? ['eyelid'] : [])]) {
      for (const suffix of [side, side[0]]) {
        names.set(word + suffix, role)
        names.set(suffix + word, role)
      }
    }
  } else {
    names.set(role.replace('-', ''), role)
  }
}
names.set('openmouth', 'mouth-open')

export function namedRole(name: string) {
  return names.get(name.toLowerCase().replace(/[-_]/g, ''))
}

type Groups = Partial<Record<Role, Geometry[]>>
const labels = new WeakMap<VectorLayer, Groups>()

export function signed(layer: VectorLayer) {
  let matches = labels.get(layer)
  if (!matches) {
    matches = {}
    for (const item of geometryFor(layer).values()) {
      if (!item.node.name) continue

      const role = namedRole(item.node.name)
      if (role) {
        const list = matches[role] ??= []
        list.push(item)
      }
    }
    labels.set(layer, matches)
  }

  return matches
}

function autoBindings(layer: VectorLayer, current = defaultSvgFace()): Bindings {
  const found = signed(layer)
  const bindings: Bindings = { ...current.bindings }
  const secondary = roles.filter(role => !isPrimary(role) && role !== 'head')

  // Основные черты важнее головы, а голова важнее дополнительных деталей.
  // Равноправные кандидаты проверяются вместе, чтобы порядок не решал спор.
  for (const group of [primary, ['head'] as const, secondary]) {
    const candidates: Bindings = {}
    for (const role of group) {
      const choices = found[role]
      if (choices?.length !== 1 || bindings[role] || current.still.includes(role)) continue

      const paths = [choices[0].path]
      if (!conflict(layer, { ...bindings, [role]: paths }, role)) {
        candidates[role] = paths
      }
    }
    const proposed = { ...bindings, ...candidates }
    for (const role of group) {
      if (candidates[role] && !conflict(layer, proposed, role)) {
        bindings[role] = candidates[role]
      }
    }
  }
  return bindings
}

const unit = (value: number) => Math.min(1, Math.max(0, value))

function position(layer: VectorLayer, box: Bounds) {
  return { x: unit((box.x - layer.x) / layer.width), y: unit((box.y - layer.y) / layer.height) }
}

function area(layer: VectorLayer, bounds: Bounds, mouth: boolean): Region {
  const height = Math.max(bounds.height, bounds.width * (mouth ? .65 : .35))
  return {
    ...position(layer, bounds), angle: bounds.angle, enabled: true, backing: null,
    width: Math.max(.02, unit(bounds.width / layer.width)),
    height: Math.max(.02, unit(height / layer.height)),
  }
}

function align(layer: VectorLayer, face: SvgCharacter['face'], svgFace: SvgFace) {
  const result = { ...face }
  for (const role of primary) {
    const key = featureFor[role]
    const paths = svgFace.bindings[role]
    const box = paths && roleBounds(layer, role, paths)
    result[key] = box ? area(layer, box, role === 'mouth') : { ...face[key], enabled: svgFace.standard.includes(key) }
  }
  return result
}

export function resetRegions(character: SvgCharacter, defaults: SvgCharacter['face']): SvgCharacter {
  const layer = character.layers[0]
  const head = character.svgFace.bindings.head
  const bounds = head && roleBounds(layer, 'head', head)
  return {
    ...character,
    face: align(layer, defaults, character.svgFace),
    pivot: bounds ? position(layer, bounds) : { x: .5, y: .5 },
  }
}

export function prepareFace(layer: VectorLayer, defaults: SvgCharacter['face']) {
  const bindings = autoBindings(layer)
  const svgFace = { ...defaultSvgFace(), bindings }
  const head = bindings.head && roleBounds(layer, 'head', bindings.head)
  return {
    svgFace, face: align(layer, defaults, svgFace),
    pivot: head ? position(layer, head) : { x: .5, y: .5 },
  }
}

export type Choice = number[][] | 'standard' | 'still'
export type Change = {
  ok: true
  character: SvgCharacter
} | {
  ok: false
  reason: Conflict
  role: Role
}

// Меняется только одна роль и зависимые от неё привязки. Ручные поправки
// рамок остальных черт, исходные имена, порядок рисования и правила остаются.
export function assign(character: SvgCharacter, role: Role, choice: Choice): Change {
  const layer = character.layers[0]
  const current = character.svgFace
  const bindings = { ...current.bindings }
  const still = current.still.filter(key => key !== role)
  const feature = isPrimary(role) ? featureFor[role] : undefined
  const standard = current.standard.filter(key => key !== feature)
  // При замене уже привязанной черты стандартной сохраняем путь, чтобы
  // скрывать исходник вместе со всеми его вариантами, в том числе в OBS.
  if (choice !== 'standard') {
    delete bindings[role]
  }

  if (choice === 'standard' && feature) {
    standard.push(feature)
  } else if (choice === 'still') {
    still.push(role)
  } else if (Array.isArray(choice)) {
    bindings[role] = choice
  } else {
    return { ok: false, role, reason: 'overlap' }
  }

  for (const other of roles) {
    if (baseRole[other] === role && conflict(layer, bindings, other)) {
      delete bindings[other]
    }
  }
  const reason = conflict(layer, bindings, role)
  if (reason) {
    return { ok: false, role, reason }
  }

  const svgFace = { ...current, bindings, still, standard }
  svgFace.bindings = autoBindings(layer, svgFace)
  const face = { ...character.face }
  const box = Array.isArray(choice) && roleBounds(layer, role, choice)
  if (feature) {
    face[feature] = box
      ? area(layer, box, role === 'mouth')
      : { ...face[feature], enabled: choice === 'standard', backing: null }
  }
  for (const key of primary) {
    const paths = svgFace.bindings[key]
    if (!paths || bindings[key]) continue

    face[featureFor[key]] = area(layer, roleBounds(layer, key, paths)!, key === 'mouth')
  }
  let pivot = character.pivot
  if (role === 'head') {
    pivot = box ? position(layer, box) : { x: .5, y: .5 }
  } else if (!bindings.head && svgFace.bindings.head) {
    pivot = position(layer, roleBounds(layer, 'head', svgFace.bindings.head)!)
  }

  return { ok: true, character: { ...character, svgFace, face, pivot } }
}
