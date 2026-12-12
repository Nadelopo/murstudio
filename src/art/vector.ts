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

export const maxSvgBytes = 512 * 1024
export const maxNodes = 512
export const maxDepth = 12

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
const limit = 16_384

type Budget = {
  names: Set<string>
  nodes: number
  shapes: number
  segments: number
  bytes: number
}

function fields(input: unknown, allowed?: string[]) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      (allowed && Object.keys(input).some(key => !allowed.includes(key)))) {
    throw new Error('В описании SVG недопустимые поля.')
  }
  return input as Record<string, unknown>
}

function number(value: unknown, min = -limit, max = limit) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error('Число в SVG вне диапазона от ' + min + ' до ' + max + '.')
  }
  return value
}

function decimalValue(value: string) {
  decimal.lastIndex = 0
  if (value.length > 32 || !decimal.test(value) || decimal.lastIndex !== value.length) {
    throw new Error('В SVG ожидалось число без единиц измерения.')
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
    throw new Error('Для заливки и штриха SVG подходят обычные цвета, например #ffcc77. Ссылки и градиенты запрещены.')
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
    if (!match || ++count > 8) {
      throw new Error('Для transform в SVG доступны до восьми translate, rotate или scale.')
    }

    const values = numberList(match[2])
    if (match[1] === 'rotate' ? values.length !== 1 && values.length !== 3 : values.length > 2) {
      throw new Error('Проверьте параметры transform в SVG.')
    }
    if (match[1] === 'scale') {
      scale *= Math.max(...values.map(Math.abs))
      number(scale, 0, 100)
    }

    offset = operation.lastIndex
    if (offset === value.length) break

    separator.lastIndex = offset
    separator.exec(value)
    offset = separator.lastIndex
    if (offset === value.length) {
      throw new Error('Лишняя запятая в transform.')
    }
  }
  return scale
}

function segment(budget: Budget) {
  if (++budget.segments > 4096) {
    throw new Error('Слишком сложные контуры SVG. Сократите число сегментов и точек до 4096.')
  }
}

// Идём по строке последовательно. Учитываем неявные повторения команды и
// сжатую запись с соседними числами, например M10-2l.5.5.
function checkPath(value: string, budget: Budget) {
  function invalid(): never {
    throw new Error('Проверьте команды и координаты контура d в SVG.')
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
    segment(budget)
    const next = value[offset].toUpperCase()
    const explicit = Object.hasOwn(pathArity, next)
    if (explicit) {
      command = next
      offset++
      skip()
    } else if (!command || command === 'Z') {
      invalid()
    }

    for (let param = 0; param < pathArity[command]; param++) {
      if (value[offset] === ',' && (param || !explicit)) {
        offset++
        skip()
      }

      if (command === 'A' && (param === 3 || param === 4)) {
        if (value[offset] !== '0' && value[offset] !== '1') {
          invalid()
        }
        offset++
      } else {
        decimal.lastIndex = offset
        const match = decimal.exec(value)
        if (!match || match[0].length > 32) {
          invalid()
        }
        number(Number(match[0]), command === 'A' && param < 2 ? 0 : -limit)
        offset = decimal.lastIndex
      }
      skip()
    }
  }
}

function attributes(tag: VectorNode['tag'], input: unknown, budget: Budget, inherited: number) {
  const output: Record<string, string> = {}
  let scale = inherited
  for (const [key, raw] of Object.entries(fields(input))) {
    if (typeof raw !== 'string' || raw.length > 65536 ||
        (key !== 'd' && key !== 'points' && raw.length > 512)) {
      throw new Error('Проверьте длину и формат атрибутов SVG.')
    }
    budget.bytes += raw.length
    if (budget.bytes > maxSvgBytes) {
      throw new Error('Сократите размер SVG до 512 КиБ.')
    }

    // У синтаксиса SVG свой набор пробелов. Не позволяем разбору JS
    // приравнять нестандартные разделители или Unicode-буквы к командам.
    if (/[^\x20-\x7e\t\r\n]/.test(raw)) {
      throw new Error('В атрибуте SVG недопустимый символ.')
    }
    const value = raw.trim()
    if (!value) {
      throw new Error('Пустой атрибут SVG.')
    }
    const keys: readonly string[] = geometry[tag]
    if (keys.includes(key)) {
      if (key === 'd') {
        checkPath(value, budget)
      } else if (key === 'points') {
        const points = numberList(value)
        if (points.length % 2 || points.length < (tag === 'polygon' ? 6 : 4)) {
          throw new Error('Проверьте пары координат points в SVG.')
        }
        for (let i = 0; i < points.length; i += 2) {
          segment(budget)
        }
      } else {
        const size = ['r', 'rx', 'ry', 'width', 'height'].includes(key)
        number(decimalValue(value), size ? 0 : -limit)
      }
    } else if (key === 'fill' || key === 'stroke') {
      checkPaint(value)
    } else if (key === 'transform') {
      scale = checkTransform(value, inherited)
    } else if (key === 'opacity' || key === 'stroke-opacity' || key === 'fill-opacity') {
      number(decimalValue(value), 0, 1)
    } else if (key === 'stroke-width') {
      number(decimalValue(value), 0, 4096)
    } else if (!(
      (key === 'fill-rule' && ['nonzero', 'evenodd'].includes(value)) ||
      (key === 'stroke-linecap' && ['round', 'butt', 'square'].includes(value)) ||
      (key === 'stroke-linejoin' && ['round', 'miter', 'bevel'].includes(value))
    )) {
      throw new Error('Недопустимый атрибут SVG или его значение — ' + key.slice(0, 40) + '.')
    }
    output[key] = value
  }
  if (!required[tag].every(key => Object.hasOwn(output, key))) {
    throw new Error('Не хватает параметров фигуры SVG ' + tag + '.')
  }
  return { attrs: output, scale }
}

function nodes(input: unknown, budget: Budget, depth: number, inherited: number): VectorNode[] {
  if (!Array.isArray(input) || (input.length && depth > maxDepth)) {
    throw new Error('Проверьте группы SVG. Допустимо до 12 уровней вложенности.')
  }

  const result: VectorNode[] = []
  for (const item of input) {
    if (++budget.nodes > maxNodes) {
      throw new Error('Сократите число групп и фигур SVG до 512.')
    }
    const record = fields(item, ['tag', 'attrs', 'name', 'children'])
    if (typeof record.tag !== 'string' || !Object.hasOwn(geometry, record.tag)) {
      const name = typeof record.tag === 'string' ? ' «' + record.tag.slice(0, 40) + '»' : ''
      throw new Error('Недопустимый элемент SVG' + name + '. Разрешены только группы, контуры и простые фигуры.')
    }
    const tag = record.tag as VectorNode['tag']
    const { attrs, scale } = attributes(tag, record.attrs, budget, inherited)
    const node: VectorNode = { tag, attrs }
    if (tag === 'g') {
      if (Object.hasOwn(record, 'name')) {
        const name = record.name
        if (typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(name) ||
            name === 'hero' || budget.names.has(name)) {
          throw new Error('Укажите уникальные id групп до 40 знаков с латинской буквы. Имя hero зарезервировано.')
        }
        budget.names.add(name)
        node.name = name
      }
      node.children = nodes(record.children, budget, depth + 1, scale)
    } else {
      if (Object.hasOwn(record, 'children') || Object.hasOwn(record, 'name')) {
        throw new Error('Только группа SVG может иметь имя или вложенные фигуры.')
      }
      budget.shapes++
    }
    result.push(node)
  }
  return result
}

export function readVector(value: unknown): VectorLayer {
  const doc = fields(value, ['kind', 'x', 'y', 'width', 'height', 'children'])
  if (doc.kind !== 'svg') {
    throw new Error('Неверный тип слоя SVG.')
  }
  const budget: Budget = { names: new Set(), nodes: 0, shapes: 0, segments: 0, bytes: 0 }
  const result: VectorLayer = {
    kind: 'svg',
    x: number(doc.x), y: number(doc.y),
    width: number(doc.width, .01, 4096), height: number(doc.height, .01, 4096),
    children: nodes(doc.children, budget, 1, 1),
  }
  if (!budget.shapes) {
    throw new Error('В SVG нет фигур.')
  }
  return result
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
