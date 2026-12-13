export type Point = {
  x: number
  y: number
}

export type FaceSample = {
  points: Point[]
  scores: Record<string, number>
  width: number
  height: number
}

export type FaceSettings = {
  mirror: boolean
  smoothing: number
}

export type Crop = Point & {
  width: number
  height: number
  angle: number
}

type Details = {
  browLeft?: number
  browRight?: number
  gazeX?: number
  gazeY?: number
}

type BasicExpression = {
  blinkLeft: number
  blinkRight: number
  smileLeft: number
  smileRight: number
  jaw: number
}

type Motion = Point & { roll: number }
export type FacePose = Motion & BasicExpression & Details

// Стороны в исходном кадре. До калибровки gazeX/Y измерены в долях
// ширины глаза, после — как и брови в диапазоне −1…1. Зеркало только на выходе.
export type FaceMeasurement = {
  motion: Motion
  expression: BasicExpression & Details
  crops: {
    left: Crop
    right: Crop
    mouth: Crop
  }
}

type Region = {
  start: Point
  end: Point
  top: Point
  bottom: Point
  center: Point
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function midpoint(a: Point, b: Point) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

function pixel(sample: FaceSample, index: number) {
  const point = sample.points[index]
  if (!point || !(point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1)) {
    return null
  }

  return { x: point.x * sample.width, y: point.y * sample.height }
}

function region(sample: FaceSample, indices: [number, number, number, number]): Region | null {
  const [start, end, top, bottom] = indices.map(index => pixel(sample, index))
  if (!start || !end || !top || !bottom) {
    return null
  }

  return { start, end, top, bottom, center: midpoint(start, end) }
}

export const irisLimit = { x: .36, y: .3 }

// Проекции на отрезок между уголками и его нормаль. Наклон, сдвиг
// головы и масштаб кадра сами по себе не задают направление взгляда.
function iris(sample: FaceSample, eye: Region, index: number) {
  const point = pixel(sample, index)
  if (!point) {
    return null
  }

  const dx = eye.end.x - eye.start.x
  const dy = eye.end.y - eye.start.y
  const square = dx * dx + dy * dy
  if (square < 8 ** 2) {
    return null
  }

  const vertical = (p: Point) => ((p.y - eye.center.y) * dx - (p.x - eye.center.x) * dy) / square
  const x = ((point.x - eye.center.x) * dx + (point.y - eye.center.y) * dy) / square
  const y = vertical(point)
  const top = vertical(eye.top)
  const bottom = vertical(eye.bottom)
  if (bottom - top < .08 || y < top - .05 || y > bottom + .05 ||
      Math.abs(x) > irisLimit.x || Math.abs(y) > irisLimit.y) {
    return null
  }

  return { x, y }
}

function details(sample: FaceSample, left: Region, right: Region): Details {
  const { scores } = sample
  const result: Details = {}
  const brow = (up: number, down: number) => {
    if (Number.isFinite(up) && Number.isFinite(down) && up >= 0 && up <= 1 && down >= 0 && down <= 1) {
      return up - down
    }
  }

  const browLeft = brow(scores.browOuterUpRight, scores.browDownRight)
  const browRight = brow(scores.browOuterUpLeft, scores.browDownLeft)
  if (browLeft !== undefined) {
    result.browLeft = browLeft
  }
  if (browRight !== undefined) {
    result.browRight = browRight
  }

  // При моргании модель по-прежнему возвращает точки радужки, но они
  // скачут вниз. Не подмешиваем такие кадры в позу или калибровку.
  if (scores.eyeBlinkLeft >= .45 || scores.eyeBlinkRight >= .45) {
    return result
  }

  const a = iris(sample, left, 468)
  const b = iris(sample, right, 473)
  if (a && b && Math.abs(a.x - b.x) < .22 && Math.abs(a.y - b.y) < .13) {
    const center = midpoint(a, b)
    result.gazeX = center.x
    result.gazeY = center.y
  }

  return result
}

function crop(region: Region, angle: number, eyeDistance: number, kind: 'eye' | 'mouth'): Crop | null {
  const { start, end, top, bottom, center } = region
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  // Проекции в осях лица в пикселях. Нормализованные x и y у широкого кадра имеют разный масштаб.
  const span = (end.x - start.x) * cos + (end.y - start.y) * sin
  const vertical = (p: Point) => (p.y - center.y) * cos - (p.x - center.x) * sin
  const upper = Math.min(vertical(top), vertical(start), vertical(end))
  const lower = Math.max(vertical(bottom), vertical(start), vertical(end))
  const aperture = lower - upper
  const mouth = kind === 'mouth'

  if (span < 2 || span > eyeDistance * (mouth ? 1.8 : 0.95) || aperture > eyeDistance * (mouth ? 1.8 : 0.8)) {
    return null
  }

  // При моргании фиксируем центр по уголкам глаз. Открытый рот смещается вниз вместе с челюстью.
  const offset = mouth ? (upper + lower) / 2 : 0
  return {
    x: center.x - offset * sin,
    y: center.y + offset * cos,
    width: span * (mouth ? 1.42 : 1.5),
    height: mouth ? Math.max(span * 0.7, aperture * 1.48) : Math.max(span * 0.95, aperture * 1.75),
    angle,
  }
}

export function masksFit(crops: FaceMeasurement['crops'], width: number, height: number) {
  for (const crop of Object.values(crops)) {
    const cos = Math.cos(crop.angle)
    const sin = Math.sin(crop.angle)
    const dx = Math.hypot(crop.width * cos, crop.height * sin) / 2
    const dy = Math.hypot(crop.width * sin, crop.height * cos) / 2
    if (crop.x < dx || crop.x + dx > width || crop.y < dy || crop.y + dy > height) {
      return false
    }
  }

  return true
}

export function measureFace(sample: FaceSample): FaceMeasurement | null {
  const { width, height, scores } = sample
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null
  }

  const leftEye = region(sample, [33, 133, 159, 145])
  const rightEye = region(sample, [362, 263, 386, 374])
  const lips = region(sample, [61, 291, 0, 17])
  if (!leftEye || !rightEye || !lips) {
    return null
  }

  const dx = rightEye.center.x - leftEye.center.x
  const dy = rightEye.center.y - leftEye.center.y
  const distance = Math.hypot(dx, dy)
  if (dx <= 0 || distance < 8) {
    return null
  }

  const roll = Math.atan2(dy, dx)
  const center = midpoint(leftEye.center, rightEye.center)
  const left = crop(leftEye, roll, distance, 'eye')
  const right = crop(rightEye, roll, distance, 'eye')
  const mouth = crop(lips, roll, distance, 'mouth')
  if (!left || !right || !mouth) {
    return null
  }

  // При сбое трекера три выреза даже вместе не должны охватить весь кадр.
  const area = (patch: Crop) => patch.width * patch.height
  if (area(left) + area(right) + area(mouth) >= width * height) {
    return null
  }

  // MediaPipe называет стороны относительно человека, а не наблюдателя.
  const score = (value = 0) => Number.isFinite(value) ? clamp(value, 0, 1) : 0
  return {
    motion: { x: center.x / width, y: center.y / height, roll },
    expression: {
      blinkLeft: score(scores.eyeBlinkRight),
      blinkRight: score(scores.eyeBlinkLeft),
      smileLeft: score(scores.mouthSmileRight),
      smileRight: score(scores.mouthSmileLeft),
      jaw: score(scores.jawOpen),
      ...details(sample, leftEye, rightEye),
    },
    crops: { left, right, mouth },
  }
}

const neutral: Pick<FaceMeasurement, 'motion' | 'expression'> = {
  motion: { x: 0.5, y: 0.42, roll: 0 },
  expression: { blinkLeft: 0, blinkRight: 0, smileLeft: 0, smileRight: 0, jaw: 0 },
}

function relative(value: number, baseline: number) {
  // Случайное моргание при калибровке не должно выключить веко.
  const rest = Math.min(0.5, baseline)
  return Math.max(0, (value - rest) / (1 - rest))
}

export class FaceAnimator {
  private origin = neutral
  private previous: (Motion & Details) | null = null
  private lastTime = 0

  calibrate({ motion, expression }: Pick<FaceMeasurement, 'motion' | 'expression'>) {
    this.origin = { motion, expression }
    this.resetMotion()
  }

  reset() {
    this.origin = neutral
    this.resetMotion()
  }

  resetMotion() {
    this.previous = null
  }

  step({ motion, expression }: FaceMeasurement, now: number, settings: FaceSettings): FacePose {
    const { mirror, smoothing } = settings
    const origin = this.origin.motion
    const previous = this.previous
    const dt = Math.max(0, now - this.lastTime)
    const alpha = previous && smoothing > 0 ? 1 - Math.exp(-dt / (1.3 * smoothing)) : 1
    const smooth = (key: keyof Motion, gain: number, limit: number) => {
      const target = clamp((motion[key] - origin[key]) * gain, -limit, limit)
      const start = previous?.[key] ?? target
      return clamp(start + (target - start) * alpha, -limit, limit)
    }

    const x = smooth('x', 0.34, 0.07)
    const y = smooth('y', 0.28, 0.07)
    const roll = smooth('roll', 1, 0.35)
    const extra = this.animateDetails(expression, alpha)
    this.previous = { x, y, roll, ...extra }
    this.lastTime = now

    // Быстрые подмигивания не проходят через фильтр положения головы.
    const coefficient = (key: keyof BasicExpression) => relative(expression[key], this.origin.expression[key])
    return {
      x: mirror ? -x : x,
      y,
      roll: mirror ? -roll : roll,
      blinkLeft: coefficient(mirror ? 'blinkRight' : 'blinkLeft'),
      blinkRight: coefficient(mirror ? 'blinkLeft' : 'blinkRight'),
      smileLeft: coefficient(mirror ? 'smileRight' : 'smileLeft'),
      smileRight: coefficient(mirror ? 'smileLeft' : 'smileRight'),
      jaw: coefficient('jaw'),
      ...(!extra || !mirror ? extra : {
        browLeft: extra.browRight, browRight: extra.browLeft, gazeX: -extra.gazeX || 0, gazeY: extra.gazeY,
      }),
    }
  }

  private animateDetails(expression: FaceMeasurement['expression'], alpha: number) {
    const { browLeft, browRight, gazeX, gazeY } = expression
    if (browLeft === undefined && browRight === undefined && gazeX === undefined && gazeY === undefined) return

    const smooth = (key: keyof Details, noise: number, range: number) => {
      const current = expression[key]
      if (current === undefined || !Number.isFinite(current)) {
        return 0
      }

      // Без калибровки допускаем, что при прямом взгляде радужка выше
      // уголков. После неё порог одинаков по обе стороны от личной нейтрали.
      const baseline = this.origin.expression[key]
      const origin = baseline ?? (key === 'gazeY' ? clamp(current, -.08, 0) : 0)
      const delta = current - origin
      const target = Math.sign(delta) * clamp((Math.abs(delta) - noise) / range, 0, 1)
      const previous = this.previous?.[key] ?? target
      return clamp(previous + (target - previous) * alpha, -1, 1)
    }

    return {
      browLeft: smooth('browLeft', .065, .42),
      browRight: smooth('browRight', .065, .42),
      gazeX: smooth('gazeX', .025, .115),
      gazeY: smooth('gazeY', .015, .065),
    }
  }
}
