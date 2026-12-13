import type { Point } from '../art/model'
import { visitPath } from '../art/vector'
import { multiply, rotate, scale, transformPoint, type Matrix } from './matrix'

// Сегменты измеряем в осях интересующей нас рамки. У кривых Безье
// экстремумы проекций — внутренние нули производной каждой координаты.
function roots(p: number, q: number, r: number, s: number) {
  const a = (s - r) - 2 * (r - q) + (q - p)
  const b = 2 * ((r - q) - (q - p))
  const c = q - p
  if (!a) {
    return b ? [-c / b] : []
  }

  const discriminant = b * b - 4 * a * c
  if (discriminant <= 0) {
    return []
  }

  const u = -(b + (b < 0 ? -1 : 1) * Math.sqrt(discriminant)) / 2
  return [u / a, c / u]
}

function cubic(points: Point[], a: Point, b: Point, c: Point, d: Point) {
  // При совпадающих точках не превращаем нулевой штрих в прямую
  // микроскопической длины из-за округления промежуточных значений.
  if (a.x === b.x && b.x === c.x && c.x === d.x && a.y === b.y && b.y === c.y && c.y === d.y) return

  // Ещё две пробы отличают прямую от кривой без внутренних экстремумов.
  const times = [1 / 3, 2 / 3, ...roots(a.x, b.x, c.x, d.x), ...roots(a.y, b.y, c.y, d.y)]
  for (const t of times) {
    if (!(t > 0 && t < 1)) continue
    const u = 1 - t
    const value = (p: number, q: number, r: number, s: number) =>
      p * u ** 3 + 3 * q * u * u * t + 3 * r * u * t * t + s * t ** 3
    points.push({ x: value(a.x, b.x, c.x, d.x), y: value(a.y, b.y, c.y, d.y) })
  }
}

const tau = 2 * Math.PI

// Из концов SVG-дуги получаем центр и два вектора радиусов. После
// произвольного масштаба они не обязаны быть взаимно перпендикулярны.
function arc(points: Point[], matrix: Matrix, start: Point, end: Point, values: number[]) {
  const [rx, ry, angle, large, sweep] = values
  if (!rx || !ry || (start.x === end.x && start.y === end.y)) return

  const half = transformPoint(rotate(-angle), { x: (start.x - end.x) / 2, y: (start.y - end.y) / 2 })
  // Радиусы, с которыми дуга не достигает второго конца, SVG увеличивает.
  const length = Math.hypot(half.x / rx, half.y / ry)
  if (!length || !Number.isFinite(length)) return
  const k = Math.max(1, length)
  const x = half.x / rx / k
  const y = half.y / ry / k
  const distance = Math.min(1, length)
  const h = (large === sweep ? -1 : 1) * Math.sqrt(1 - distance * distance)
  const cx = y / distance * h
  const cy = -x / distance * h
  const from = Math.atan2(y - cy, x - cx)
  const to = Math.atan2(-y - cy, -x - cx)
  const progress = (t: number) => ((sweep ? t - from : from - t) + tau) % tau
  const span = progress(to)

  const center = transformPoint(matrix, { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 })
  const [a, b, c, d] = multiply(matrix, multiply(rotate(angle), scale(rx * k, ry * k)))
  const add = (t: number) => {
    const u = Math.cos(t) + cx
    const v = Math.sin(t) + cy
    points.push({ x: center.x + a * u + c * v, y: center.y + b * u + d * v })
  }
  add(from + (sweep ? 1 : -1) * span / 2)
  for (const t of [Math.atan2(c, a), Math.atan2(d, b)]) {
    for (const extreme of [t, t + (t > 0 ? -Math.PI : Math.PI)]) {
      if (progress(extreme) < span) {
        add(extreme)
      }
    }
  }
}

function quadraticControl(end: Point, control: Point) {
  return { x: (end.x + 2 * control.x) / 3, y: (end.y + 2 * control.y) / 3 }
}

// Подконтуры разделены: две отдельные линии без штриха не дают заливку.
export function pathExtrema(data: string, matrix: Matrix) {
  const project = (point: Point) => transformPoint(matrix, point)
  const paths: Point[][] = []
  let points: Point[] = []
  let start = { x: 0, y: 0 }
  let current = start
  let control = start
  let previous = ''

  visitPath(data, (command, values) => {
    const kind = command.toUpperCase()
    const relative = kind !== command
    const x = (index: number) => values[index] + (relative ? current.x : 0)
    const y = (index: number) => values[index] + (relative ? current.y : 0)
    const pair = (index: number) => ({ x: x(index), y: y(index + 1) })
    const reflect = () => ({ x: 2 * current.x - control.x, y: 2 * current.y - control.y })

    // После закрытия команда рисования эквивалентна неявному M
    // в начальную точку. Общей заливки с прошлым подконтуром нет.
    if (previous === 'Z' && kind !== 'M' && kind !== 'Z') {
      points = [project(current)]
      paths.push(points)
    }

    let end: Point
    if (kind === 'M') {
      start = end = pair(0)
      points = []
      paths.push(points)
    } else if (kind === 'Z') {
      end = start
    } else if (kind === 'H') {
      end = { x: x(0), y: current.y }
    } else if (kind === 'V') {
      end = { x: current.x, y: y(0) }
    } else {
      end = pair(values.length - 2)
      if (kind === 'C' || kind === 'S') {
        const first = kind === 'C' ? pair(0) : previous === 'C' || previous === 'S' ? reflect() : current
        control = pair(values.length - 4)
        cubic(points, project(current), project(first), project(control), project(end))
      } else if (kind === 'Q' || kind === 'T') {
        control = kind === 'Q' ? pair(0) : previous === 'Q' || previous === 'T' ? reflect() : current
        const first = quadraticControl(current, control)
        const second = quadraticControl(end, control)
        cubic(points, project(current), project(first), project(second), project(end))
      } else if (kind === 'A') {
        arc(points, matrix, current, end, values)
      }
    }

    previous = kind
    current = end
    points.push(project(end))
  })

  return paths
}
