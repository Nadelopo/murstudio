import { numberList } from '../art/vector'

// SVG matrix(a b c d e f) действует на столбец (x, y, 1).
export type Matrix = [number, number, number, number, number, number]

export const identity: Matrix = [1, 0, 0, 1, 0, 0]

export function multiply([a, b, c, d, e, f]: Matrix, [u, v, w, z, x, y]: Matrix): Matrix {
  return [
    a * u + c * v, b * u + d * v,
    a * w + c * z, b * w + d * z,
    a * x + c * y + e, b * x + d * y + f,
  ]
}

export function inverse([a, b, c, d, e, f]: Matrix): Matrix | null {
  const det = a * d - b * c
  // Вложенный поворот после scale(0 1) даёт погрешность в определителе.
  const max = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d))
  if (Math.abs(det) <= Number.EPSILON * 16 * max * max) {
    return null
  }

  const result: Matrix = [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det]
  // Коэффициенты должны помещаться и в матрицу SVG на стороне приёмника.
  return result.every(value => Number.isFinite(Math.fround(value))) ? result : null
}

export function translate(x: number, y: number): Matrix {
  return [1, 0, 0, 1, x, y]
}

export function scale(x: number, y = x): Matrix {
  return [x, 0, 0, y, 0, 0]
}

export function rotate(degrees: number, x = 0, y = 0): Matrix {
  const radians = (degrees % 360) * Math.PI / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  return [cos, sin, -sin, cos, x - x * cos + y * sin, y - x * sin - y * cos]
}

export function transformPoint([a, b, c, d, e, f]: Matrix, point: {
  x: number
  y: number
}) {
  return { x: a * point.x + c * point.y + e, y: b * point.x + d * point.y + f }
}

// Синтаксис и число преобразований уже проверены readVector.
export function parseTransform(text = ''): Matrix {
  let matrix = identity
  for (const match of text.matchAll(/(translate|rotate|scale)\s*\(([^()]*)\)/g)) {
    const [a, b, c] = numberList(match[2])
    const operation = match[1] === 'rotate'
      ? rotate(a, b, c)
      : match[1] === 'scale' ? scale(a, b) : translate(a, b ?? 0)
    matrix = multiply(matrix, operation)
  }

  return matrix
}
