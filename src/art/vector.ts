import {
  maxAttributeLength, maxAttributes, maxCoordinate, maxDepth, maxDimension, maxGeometryLength,
  maxGroupName, maxNodes, maxScale, maxSegments, maxStrokeWidth, maxSvgBytes, maxTransforms, minDimension,
  SvgImportError, type SvgImportCode,
} from '../svg-face/importErrors'

export { maxDepth, maxNodes, maxSvgBytes }

const geometry = {
  g: [],
  path: ['d'],
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
  circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
  polygon: ['points'],
  polyline: ['points'],
  line: ['x1', 'y1', 'x2', 'y2'],
}

export type VectorNode = {
  tag: keyof typeof geometry
  attrs: Record<string, string>
  name?: string
  children?: VectorNode[]
}

export type VectorLayer = {
  kind: 'svg'
  x: number
  y: number
  width: number
  height: number
  children: VectorNode[]
}

const names = new Set([
  'none', 'transparent', 'black', 'silver', 'gray', 'grey', 'white', 'maroon', 'red',
  'purple', 'fuchsia', 'green', 'lime', 'olive', 'yellow', 'navy', 'blue', 'teal',
  'aqua', 'orange', 'pink', 'brown', 'cyan', 'magenta', 'gold', 'violet',
])
const required: Record<VectorNode['tag'], string[]> = {
  g: [], path: ['d'], rect: ['width', 'height'], circle: ['r'], ellipse: ['rx', 'ry'],
  polygon: ['points'], polyline: ['points'], line: [],
}
const pathArity: Record<string, number> = {
  M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0,
}
const decimal = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y

type Budget = {
  problems: Set<SvgImportCode>
  names: Set<string>
  nodes: number
  shapes: number
  segments: number
  bytes: number
}

function fields(input: unknown, allowed?: string[]) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      (allowed && Object.keys(input).some(key => !allowed.includes(key)))) {
    throw new SvgImportError('structure')
  }
  return input as Record<string, unknown>
}

function number(value: unknown, min = -maxCoordinate, max = maxCoordinate, code: SvgImportCode = 'number') {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new SvgImportError(code)
  }
  return value
}

function decimalValue(value: string) {
  decimal.lastIndex = 0
  if (value.length > 32 || !decimal.test(value) || decimal.lastIndex !== value.length) {
    throw new SvgImportError('number')
  }

  return number(Number(value))
}

export function numberList(value: string) {
  const clean = value.trim().replace(/[\t\n\r ]+/g, ' ')
  return clean.split(/ ?, ?| /).map(decimalValue)
}

function checkPaint(value: string) {
  if (names.has(value.toLowerCase()) ||
      /^#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i.test(value)) return

  const rgb = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i.exec(value)
  if (!rgb || rgb.slice(1).some(component => Number(component) > 255)) {
    throw new SvgImportError(/^url\s*\(/i.test(value) ? 'link' : 'paint')
  }
}

function checkTransform(value: string, inherited: number) {
  const operation = /(translate|scale|rotate)\s*\(([^()]*)\)/y
  const separator = /\s*,?\s*/y
  let offset = 0
  let scale = inherited
  let count = 0
  while (offset < value.length) {
    operation.lastIndex = offset
    const match = operation.exec(value)
    if (!match || ++count > maxTransforms) {
      throw new SvgImportError('transform')
    }

    const values = numberList(match[2])
    if (match[1] === 'rotate' ? values.length !== 1 && values.length !== 3 : values.length > 2) {
      throw new SvgImportError('transform')
    }
    if (match[1] === 'scale') {
      scale *= Math.max(...values.map(Math.abs))
      number(scale, 0, maxScale, 'transform')
    }

    offset = operation.lastIndex
    if (offset === value.length) break

    separator.lastIndex = offset
    separator.exec(value)
    offset = separator.lastIndex
    if (offset === value.length) {
      throw new SvgImportError('transform')
    }
  }
  return scale
}

function segment(budget: Budget) {
  if (++budget.segments > maxSegments) {
    throw new SvgImportError(budget.problems.add('segments'))
  }
}

// Идём по строке последовательно. Учитываем неявные повторения команды и
// сжатую запись с соседними числами, например M10-2l.5.5.
export function visitPath(value: string, visit: (command: string, values: number[]) => void) {
  function invalid(): never {
    throw new SvgImportError('path')
  }

  if (!/^[Mm]/.test(value)) {
    invalid()
  }
  let offset = 0
  let command = ''
  const spaces = /[\t\n\r ]*/y
  function skip() {
    spaces.lastIndex = offset
    spaces.exec(value)
    offset = spaces.lastIndex
  }

  while (offset < value.length) {
    const next = value[offset]
    const explicit = /^[a-zA-Z]$/.test(next) && Object.hasOwn(pathArity, next.toUpperCase())
    if (explicit) {
      command = next
      offset++
      skip()
    } else if (!command || command.toUpperCase() === 'Z') {
      invalid()
    }

    const kind = command.toUpperCase()
    const values: number[] = []
    for (let param = 0; param < pathArity[kind]; param++) {
      if (value[offset] === ',' && (param || !explicit)) {
        offset++
        skip()
      }

      if (kind === 'A' && (param === 3 || param === 4)) {
        if (value[offset] !== '0' && value[offset] !== '1') {
          invalid()
        }
        values.push(Number(value[offset++]))
      } else {
        decimal.lastIndex = offset
        const match = decimal.exec(value)
        if (!match || match[0].length > 32) {
          invalid()
        }
        values.push(number(Number(match[0]), kind === 'A' && param < 2 ? 0 : -maxCoordinate))
        offset = decimal.lastIndex
      }
      skip()
    }
    visit(command, values)
    if (kind === 'M') {
      command = command === 'M' ? 'L' : 'l'
    }
  }
}

export function elementIssue(tag: string): SvgImportCode | undefined {
  if (Object.hasOwn(geometry, tag)) return

  switch (tag) {
    case 'script': return 'script'
    case 'style': return 'style'
    case 'use': case 'a': return 'link'
    case 'linearGradient': case 'radialGradient': case 'stop': return 'gradient'
    case 'filter': return 'filter'
    case 'clipPath': case 'mask': return 'mask'
    case 'image': return 'image'
    case 'text': case 'tspan': case 'textPath': return 'text'
    case 'foreignObject': return 'foreign'
    case 'animate': case 'animateMotion': case 'animateTransform': case 'set': return 'animation'
    default: return 'element'
  }
}

export function forbiddenAttribute(key: string): SvgImportCode | undefined {
  if (/^on/i.test(key)) {
    return 'script'
  }

  switch (key) {
    case 'style': case 'class': return 'style'
    case 'href': case 'xlink:href': return 'link'
    case 'filter': return 'filter'
    case 'clip-path': case 'mask': return 'mask'
    case 'id': return 'id'
  }
}

function checkAttribute(tag: VectorNode['tag'], key: string, value: string, budget: Budget, inherited: number) {
  const keys: readonly string[] = geometry[tag]
  if (keys.includes(key)) {
    if (key === 'd') {
      visitPath(value, () => segment(budget))
    } else if (key === 'points') {
      const points = numberList(value)
      if (points.length % 2 || points.length < (tag === 'polygon' ? 6 : 4)) {
        throw new SvgImportError('points')
      }
      for (let i = 0; i < points.length; i += 2) {
        segment(budget)
      }
    } else {
      const size = ['r', 'rx', 'ry', 'width', 'height'].includes(key)
      number(decimalValue(value), size ? 0 : -maxCoordinate, maxCoordinate, 'shape')
    }
  } else if (key === 'fill' || key === 'stroke') {
    checkPaint(value)
  } else if (key === 'transform') {
    return checkTransform(value, inherited)
  } else if (key === 'opacity' || key === 'stroke-opacity' || key === 'fill-opacity') {
    number(decimalValue(value), 0, 1, 'opacity')
  } else if (key === 'stroke-width') {
    number(decimalValue(value), 0, maxStrokeWidth, 'stroke')
  } else if (!(
    (key === 'fill-rule' && ['nonzero', 'evenodd'].includes(value)) ||
    (key === 'stroke-linecap' && ['round', 'butt', 'square'].includes(value)) ||
    (key === 'stroke-linejoin' && ['round', 'miter', 'bevel'].includes(value))
  )) {
    throw new SvgImportError('attribute')
  }
}

function attributes(tag: VectorNode['tag'], input: unknown, budget: Budget, inherited: number) {
  const output: Record<string, string> = {}
  let scale = inherited
  const entries = Object.entries(fields(input))
  if (entries.length > maxAttributes) {
    throw new SvgImportError(budget.problems.add('attributes'))
  }

  for (const [key, raw] of entries) {
    const forbidden = forbiddenAttribute(key)
    if (forbidden) {
      budget.problems.add(forbidden)
      continue
    }
    const limit = key === 'd' || key === 'points' ? maxGeometryLength : maxAttributeLength
    if (typeof raw !== 'string' || raw.length > limit) {
      budget.problems.add(typeof raw === 'string' ? 'length' : 'attribute')
      continue
    }
    budget.bytes += raw.length
    if (budget.bytes > maxSvgBytes) {
      throw new SvgImportError(budget.problems.add('size'))
    }

    // У синтаксиса SVG свой набор пробелов. Не позволяем разбору JS
    // приравнять нестандартные разделители или Unicode-буквы к командам.
    const value = raw.trim()
    if (/[^\x20-\x7e\t\r\n]/.test(raw) || !value) {
      budget.problems.add('attribute')
      continue
    }
    try {
      scale = checkAttribute(tag, key, value, budget, inherited) ?? scale
      output[key] = value
    } catch (reason) {
      // Ошибки отдельных атрибутов независимы. По достижении лимита
      // сегментов завершаем разбор вместе с уже известными причинами.
      if (!(reason instanceof SvgImportError) || budget.problems.has('segments')) {
        throw reason
      }
      for (const issue of reason.issues) {
        budget.problems.add(issue.code)
      }
    }
  }
  if (!required[tag].every(key => entries.some(([name]) => name === key))) {
    budget.problems.add('shape')
  }
  return { attrs: output, scale }
}

function nodes(input: unknown, budget: Budget, depth: number, inherited: number): VectorNode[] {
  if (!Array.isArray(input) || (input.length && depth > maxDepth)) {
    throw new SvgImportError(budget.problems.add(Array.isArray(input) ? 'depth' : 'structure'))
  }

  const result: VectorNode[] = []
  for (const item of input) {
    if (++budget.nodes > maxNodes) {
      throw new SvgImportError(budget.problems.add('nodes'))
    }
    const record = fields(item, ['tag', 'attrs', 'name', 'children'])
    const problem = typeof record.tag === 'string' ? elementIssue(record.tag) : 'element'
    if (problem) {
      budget.problems.add(problem)
      continue
    }
    const tag = record.tag as VectorNode['tag']
    const { attrs, scale } = attributes(tag, record.attrs, budget, inherited)
    const node: VectorNode = { tag, attrs }
    if (tag === 'g') {
      if (Object.hasOwn(record, 'name')) {
        const name = record.name
        if (typeof name !== 'string' || name.length > maxGroupName || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) {
          budget.problems.add('name')
        } else if (name === 'hero') {
          budget.problems.add('reserved')
        } else if (budget.names.has(name)) {
          budget.problems.add('duplicate')
        } else {
          budget.names.add(name)
          node.name = name
        }
      }
      node.children = nodes(record.children, budget, depth + 1, scale)
    } else {
      if (Object.hasOwn(record, 'children') || Object.hasOwn(record, 'name')) {
        budget.problems.add('structure')
      }
      budget.shapes++
    }
    result.push(node)
  }
  return result
}

export function readVector(value: unknown): VectorLayer {
  return readProjection(value)
}

// XML-проверка передаёт сюда уже обнаруженные причины. Данные с сервера
// проходят тот же разбор, начиная с пустого списка.
export function readProjection(value: unknown, known?: ReadonlySet<SvgImportCode>): VectorLayer {
  const doc = fields(value, ['kind', 'x', 'y', 'width', 'height', 'children'])
  if (doc.kind !== 'svg') {
    throw new SvgImportError('structure')
  }
  const problems = new Set(known)
  const budget: Budget = { problems, names: new Set(), nodes: 0, shapes: 0, segments: 0, bytes: 0 }
  const children = nodes(doc.children, budget, 1, 1)
  if (problems.size) {
    throw new SvgImportError(problems)
  }
  if (!budget.shapes) {
    throw new SvgImportError('empty')
  }
  return {
    kind: 'svg',
    x: number(doc.x), y: number(doc.y),
    width: number(doc.width, minDimension, maxDimension, 'viewport'),
    height: number(doc.height, minDimension, maxDimension, 'viewport'),
    children,
  }
}

export function layerNames(layer: VectorLayer) {
  const collected = new Set<string>()
  function visit(children: VectorNode[]) {
    for (const node of children) {
      if (node.name) {
        collected.add(node.name)
      }
      if (node.children) {
        visit(node.children)
      }
    }
  }
  visit(layer.children)
  return [...collected]
}
