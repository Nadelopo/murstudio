import type { VectorLayer } from '../art/vector'
import { conflict, geometryFor, roleBounds, type Bindings, type Role } from './bindings'
import type { Bounds, Geometry } from './geometry'
import { namedRole } from './prepare'

type Candidate = Geometry & { bounds: Bounds }
export type Pair = {
  left: Candidate
  right: Candidate
}

function visible(item: Geometry): item is Candidate {
  return !!item.bounds
}

// Пространственная близость даёт только подсказку. В описание персонажа
// пара попадает исключительно по подтверждению в редакторе.
export function suggestEyes(layer: VectorLayer, bindings: Bindings = {}): Pair[] {
  const values = [...geometryFor(layer).values()].filter(visible)
  const head = bindings.head && roleBounds(layer, 'head', bindings.head)
  const { x, y, width, height } = head ?? {
    x: layer.x + layer.width / 2, y: layer.y + layer.height / 2, width: layer.width, height: layer.height,
  }
  const candidates = values.filter(item => {
    const box = item.bounds
    return !item.node.name && Math.abs(box.y - y) < .31 * height &&
      Math.abs(box.x - x) < .41 * width && box.width >= .045 * width && box.width <= .35 * width &&
      box.height >= .035 * height && box.height <= .4 * height && box.width / box.height < 3.2 &&
      !conflict(layer, { ...bindings, 'eye-left': [item.path] }, 'eye-left')
  })

  const pairs: (Pair & { score: number })[] = []
  for (const left of candidates) {
    const a = left.bounds
    if (a.x >= x) continue

    for (const right of candidates) {
      const b = right.bounds
      if (b.x <= x || b.x - a.x < Math.max(.12 * width, (a.width + b.width) / 2)) continue

      const deltaX = Math.abs((a.x + b.x) / 2 - x) / width
      const deltaY = Math.abs(a.y - b.y) / height
      const dw = Math.abs(a.width - b.width) / Math.max(a.width, b.width)
      const dh = Math.abs(a.height - b.height) / Math.max(a.height, b.height)
      if (deltaX > .1 || deltaY > .09 || dw > .32 || dh > .35) continue

      const score = 4 * (deltaX + deltaY) + dw + dh + Math.abs(a.y - y) / height +
        Math.abs(a.width / width - .18) + (left.node.tag === 'g' && right.node.tag === 'g' ? 0 : .15)
      pairs.push({ left, right, score })
    }
  }

  pairs.sort((a, b) => a.score - b.score)
  const result: Pair[] = []
  for (const pair of pairs) {
    if (result.some(other => Math.abs(other.left.bounds.x - pair.left.bounds.x) < width * .04 &&
        Math.abs(other.left.bounds.y - pair.left.bounds.y) < height * .04 &&
        Math.abs(other.right.bounds.x - pair.right.bounds.x) < width * .04 &&
        Math.abs(other.right.bounds.y - pair.right.bounds.y) < height * .04)) continue

    result.push(pair)
    if (result.length === 2) break
  }

  return result
}

// Ищем видимую горизонтальную деталь под серединой подтверждённой пары.
// Расстояния измеряем в осях пары, включая наклон головы на рисунке.
export function suggestMouth(layer: VectorLayer, bindings: Bindings) {
  const left = bindings['eye-left'] && roleBounds(layer, 'eye-left', bindings['eye-left'])
  const right = bindings['eye-right'] && roleBounds(layer, 'eye-right', bindings['eye-right'])
  if (!left || !right || right.x <= left.x) {
    return undefined
  }
  const dx = right.x - left.x
  const dy = right.y - left.y
  const span = Math.hypot(dx, dy)
  let best: Geometry | undefined
  let score = Infinity
  for (const item of geometryFor(layer).values()) {
    const box = item.bounds
    if (!box || item.node.name || box.width < .14 * span || box.width > 1.24 * span ||
        box.height > box.width * .72) continue

    const u = box.x - (left.x + right.x) / 2
    const v = box.y - (left.y + right.y) / 2
    const off = Math.abs(u * dx + v * dy) / (span * span)
    const below = (v * dx - u * dy) / (span * span)
    if (off > .24 || below < .2 || below > 1.25 ||
        conflict(layer, { ...bindings, mouth: [item.path] }, 'mouth')) continue

    const fit = off * 3 + Math.abs(below - .55) + Math.abs(box.width / span - .55) + box.height / span
    if (fit < score) {
      best = item
      score = fit
    }
  }
  return best
}

// Если клик попал в блик, предлагаем целую компактную группу. Подсветка
// до клика и список всех узлов позволяют выбрать другой уровень вложения.
export function clickTarget(layer: VectorLayer, role: Role, key: string) {
  const index = geometryFor(layer)
  const item = index.get(key)
  if (!item) {
    return undefined
  }

  let choice = item
  for (let depth = item.path.length - 1; depth; depth--) {
    const group = index.get(item.path.slice(0, depth).join('.'))!
    if (group.node.name) {
      if (namedRole(group.node.name) === role) {
        return group
      }
      continue
    }

    const box = group.bounds
    if (!box || !group.node.children?.length || !role.startsWith('eye-')) continue
    if (box.width <= layer.width * .38 && box.height <= layer.height * .4) {
      choice = group
    }
  }
  return choice
}

export function describeNode(item: Geometry) {
  const name = item.node.name ?? {
    g: 'Группа', path: 'Контур', rect: 'Прямоугольник', ellipse: 'Овал',
    circle: 'Круг', line: 'Линия', polyline: 'Ломаная', polygon: 'Многоугольник',
  }[item.node.tag]
  return name + ' · ' + item.path.map(index => index + 1).join('.')
}
