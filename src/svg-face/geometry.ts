import type { Point } from '../art/model'
import { numberList, type VectorLayer, type VectorNode } from '../art/vector'
import { identity, inverse, multiply, parseTransform, rotate, transformPoint, type Matrix } from './matrix'
import { pathExtrema } from './path'

export type { Matrix } from './matrix'

// Центр и размеры в единицах viewBox, без толщины штриха кроме
// точек, целиком образованных концами штриха. Угол в градусах.
export type Bounds = Point & {
  width: number
  height: number
  angle: number
}

export type Geometry = {
  path: number[]
  node: VectorNode
  parent: Matrix
  matrix: Matrix
  bounds: Bounds | null
  alternate: Bounds | null
  reactionCenter?: Point
}

function normalize(degrees: number) {
  return degrees > 90 ? degrees - 180 : degrees < -90 ? degrees + 180 : degrees
}

function axis(x: number, y: number) {
  return normalize(Math.atan2(y, x) * 180 / Math.PI)
}

function extents(points: Point[], angle: number): Bounds | null {
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  for (const { x, y } of points) {
    x1 = Math.min(x, x1)
    y1 = Math.min(y, y1)
    x2 = Math.max(x, x2)
    y2 = Math.max(y, y2)
  }

  const width = x2 - x1
  const height = y2 - y1
  if (!Number.isFinite(Math.fround(width + height)) || !(width + height > 0)) {
    return null
  }
  const center = transformPoint(rotate(angle), { x: x1 + width / 2, y: y1 + height / 2 })
  return { ...center, width, height, angle }
}

// Проекция ориентированной рамки на другие оси, в том числе оси viewBox.
function projected(box: Bounds, angle: number) {
  const center = transformPoint(rotate(-angle), box)
  const [cos, sin] = rotate(box.angle - angle)
  const dx = (Math.abs(cos) * box.width + Math.abs(sin) * box.height) / 2
  const dy = (Math.abs(sin) * box.width + Math.abs(cos) * box.height) / 2
  return [{ x: center.x - dx, y: center.y - dy }, { x: center.x + dx, y: center.y + dy }]
}

function groupAngle(boxes: Bounds[], fallback: number) {
  const first = boxes[0].angle
  return boxes.every(box => Math.abs(box.angle - first) < 1e-8) ? first : fallback
}

export function combineBounds(boxes: Bounds[]): Bounds | null {
  if (boxes.length < 2) {
    return boxes[0] ?? null
  }
  const angle = groupAngle(boxes, 0)
  return extents(boxes.flatMap(box => projected(box, angle)), angle)
}

export function transparent(color: string) {
  return /^(none|transparent|#[a-f\d]{3}0|#[a-f\d]{6}00)$/i.test(color)
}

type Paint = {
  fill: string
  stroke: string
  fillOpacity: number
  strokeOpacity: number
  strokeWidth: number
  cap: string
}

const initial: Paint = { fill: 'black', stroke: 'none', fillOpacity: 1, strokeOpacity: 1, strokeWidth: 1, cap: 'butt' }

function inherit(attrs: VectorNode['attrs'], parent: Paint): Paint {
  return {
    fill: attrs.fill ?? parent.fill,
    stroke: attrs.stroke ?? parent.stroke,
    fillOpacity: Number(attrs['fill-opacity'] ?? parent.fillOpacity),
    strokeOpacity: Number(attrs['stroke-opacity'] ?? parent.strokeOpacity),
    strokeWidth: Number(attrs['stroke-width'] ?? parent.strokeWidth),
    cap: attrs['stroke-linecap'] ?? parent.cap,
  }
}

function contours({ tag, attrs }: VectorNode, matrix: Matrix): Point[][] {
  const get = (name: string) => Number(attrs[name] ?? 0)
  const project = (x: number, y: number) => transformPoint(matrix, { x, y })
  if (tag === 'path') {
    return pathExtrema(attrs.d, matrix)
  }
  if (tag === 'line') {
    return [[project(get('x1'), get('y1')), project(get('x2'), get('y2'))]]
  }
  if (tag === 'polygon' || tag === 'polyline') {
    const values = numberList(attrs.points)
    const points = []
    for (let i = 0; i < values.length; i += 2) {
      points.push(project(values[i], values[i + 1]))
    }
    return [points]
  }

  // Скруглённый прямоугольник — сумма внутреннего прямоугольника и
  // эллипса. Проекции складываются и при неравномерном масштабе.
  const rect = tag === 'rect'
  const w = rect ? get('width') / 2 : get(tag === 'circle' ? 'r' : 'rx')
  const h = rect ? get('height') / 2 : get(tag === 'circle' ? 'r' : 'ry')
  if (!w || !h) {
    return []
  }
  const rx = rect ? Math.min(w, get('rx' in attrs ? 'rx' : 'ry')) : w
  const ry = rect ? Math.min(h, get('ry' in attrs ? 'ry' : 'rx')) : h
  const { x, y } = rect ? project(get('x') + w, get('y') + h) : project(get('cx'), get('cy'))
  const [a, b, c, d] = matrix
  const radius = (u: number, v: number) =>
    Math.abs(u) * (w - rx) + Math.abs(v) * (h - ry) + Math.hypot(u * rx, v * ry)
  const dx = radius(a, c)
  const dy = radius(b, d)

  return [[{ x: x - dx, y: y - dy }, { x: x + dx, y: y - dy }, { x: x + dx, y: y + dy }]]
}

// Если все точки на одной прямой, заливка невидима. Сам штрих
// (например, линия губ) всё равно имеет длину и собственную ось.
function lineAngle(points: Point[]) {
  const first = points[0]
  let length = 0
  let dx = 0
  let dy = 0
  for (const point of points) {
    const x = point.x - first.x
    const y = point.y - first.y
    const distance = Math.hypot(x, y)
    if (distance > length) {
      length = distance
      dx = x
      dy = y
    }
  }
  if (!length) {
    return undefined
  }

  for (const point of points) {
    if (Math.abs(dx * (point.y - first.y) - dy * (point.x - first.x)) > 1e-10 * length * length) {
      return null
    }
  }
  return axis(dx, dy)
}

type Measurement = {
  bounds: Bounds
  project: (angle: number) => Point[]
}

function strokeRadius(matrix: Matrix, paint: Paint, line?: number | null) {
  let [a, b, c, d] = matrix
  // Для прямой ось X направляем вдоль штриха в исходном рисунке.
  // У butt нет выступа вдоль этой оси, у square выступ прямоугольный.
  if (typeof line === 'number' && paint.cap !== 'round') {
    const [x, y] = rotate(line)
    const local = axis(d * x - c * y, a * y - b * x)
    ;[a, b, c, d] = multiply(matrix, rotate(local))
  }
  const radius = (u: number, v: number) => {
    if (line === null || paint.cap === 'round') {
      return Math.hypot(u, v)
    }
    return Math.abs(v) + (paint.cap === 'square' ? Math.abs(u) : 0)
  }
  const half = paint.strokeWidth / 2
  return { x: half * radius(a, c), y: half * radius(b, d) }
}

function dot({ x, y }: Point, radius: Point) {
  return [
    { x: x - radius.x, y: y - radius.y },
    { x: x + radius.x, y: y - radius.y },
    { x: x + radius.x, y: y + radius.y },
  ]
}

function intersects(box: Bounds, margin: Point, layer: VectorLayer) {
  const dx = box.width / 2 + margin.x
  const dy = box.height / 2 + margin.y
  return box.x + dx > layer.x && box.x - dx < layer.x + layer.width &&
    box.y + dy > layer.y && box.y - dy < layer.y + layer.height
}

function measureShape(node: VectorNode, matrix: Matrix, paint: Paint, layer: VectorLayer): Measurement | null {
  const fill = paint.fillOpacity > 0 && !transparent(paint.fill)
  const stroke = paint.strokeOpacity > 0 && paint.strokeWidth > 0 && !transparent(paint.stroke)
  if (!fill && !stroke) {
    return null
  }

  // Сначала проверяем каждый подконтур в осях viewBox. Две линии
  // за разными краями рисунка не образуют один видимый рот.
  const visible: number[] = []
  const dots = new Set<number>()
  const world: Point[] = []
  const zero = { x: 0, y: 0 }
  for (const [index, contour] of contours(node, matrix).entries()) {
    const line = lineAngle(contour)
    if (!stroke && line !== null) continue

    const radius = stroke ? strokeRadius(matrix, paint, line) : zero
    let points = contour
    if (line === undefined) {
      if (contour.length < 2 || paint.cap === 'butt') continue
      dots.add(index)
      points = dot(contour[0], radius)
    }
    const box = extents(points, 0)
    if (!box || !intersects(box, line === undefined ? zero : radius, layer)) continue

    visible.push(index)
    world.push(...points)
  }
  if (!visible.length) {
    return null
  }

  const project = (target: number) => {
    if (!target) {
      return world
    }
    const transform = multiply(rotate(-target), matrix)
    const parts = contours(node, transform)
    return visible.flatMap(i => dots.has(i) ? dot(parts[i][0], strokeRadius(transform, paint)) : parts[i])
  }

  const angle = axis(matrix[0], matrix[1])
  const points = project(angle)
  const box = extents(points, angle)
  if (!box) {
    return null
  }
  const line = lineAngle(points)
  if (typeof line === 'number') {
    box.angle = normalize(angle + line)
    box.width = Math.hypot(box.width, box.height)
    box.height = 0
  }

  return {
    bounds: box,
    project: target => target === box.angle || !box.height ? projected(box, target) : project(target),
  }
}

// При несовпадении осей проецируем сами контуры, иначе размер рамки
// растёт с каждым уровнем вложенности. Проекции нужны лишь при обходе.
function measureGroup(children: Measurement[], fallback: number): Measurement | null {
  if (children.length < 2) {
    return children[0] ?? null
  }
  const angle = groupAngle(children.map(child => child.bounds), fallback)
  const points = (target: number) => children.flatMap(child => child.project(target))
  const bounds = extents(points(angle), angle)
  if (!bounds) {
    return null
  }
  return {
    bounds,
    project: target => target === angle ? projected(bounds, angle) : points(target),
  }
}

// Обход не зависит от загруженной страницы, её видимости и SVG DOM.
export function measureVector(layer: VectorLayer) {
  const result = new Map<string, Geometry>()
  function visit(node: VectorNode, path: number[], parent: Matrix, inherited: Paint, visible: boolean): Measurement | null {
    const matrix = multiply(parent, parseTransform(node.attrs.transform))
    const item: Geometry = { node, path, matrix, parent, bounds: null, alternate: null }
    result.set(path.join('.'), item)

    const paint = inherit(node.attrs, inherited)
    const opaque = Number(node.attrs.opacity ?? 1) > 0
    const valid = inverse(matrix) !== null
    let measured: Measurement | null = null
    if (node.children) {
      const children: Measurement[] = []
      for (const [index, child] of node.children.entries()) {
        const part = visit(child, [...path, index], matrix, paint, visible && opaque && valid)
        if (part) {
          children.push(part)
        }
      }
      if (valid) {
        measured = measureGroup(children, axis(matrix[0], matrix[1]))
      }
    } else if (valid) {
      measured = measureShape(node, matrix, paint, layer)
    }

    // Мимика может показать скрытого предка, например рот с именованным
    // языком. Для реакции сохраняем центр даже у такой вложенной группы.
    if (node.name && measured) {
      item.reactionCenter = measured.bounds
    }

    // Привязывать черты и их варианты можно только при видимых предках.
    if (visible && measured) {
      item.alternate = measured.bounds
      item.bounds = opaque ? measured.bounds : null
    }
    return opaque ? measured : null
  }

  for (const [index, node] of layer.children.entries()) {
    visit(node, [index], identity, initial, true)
  }
  return result
}
