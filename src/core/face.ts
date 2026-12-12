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

type Expression = {
  blinkLeft: number
  blinkRight: number
  smileLeft: number
  smileRight: number
  jaw: number
}

type Motion = Point & { roll: number }
export type FacePose = Motion & Expression

// Стороны в исходном кадре. Зеркало применяется только на выходе.
export type FaceMeasurement = {
  motion: Motion
  expression: Expression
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
    },
    crops: { left, right, mouth },
  }
}

const neutral = {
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
  private previous: Motion | null = null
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
      return start + (target - start) * alpha
    }

    const x = smooth('x', 0.34, 0.07)
    const y = smooth('y', 0.28, 0.07)
    const roll = smooth('roll', 1, 0.35)
    this.previous = { x, y, roll }
    this.lastTime = now

    // Быстрые подмигивания не проходят через фильтр положения головы.
    const coefficient = (key: keyof Expression) => relative(expression[key], this.origin.expression[key])
    return {
      x: mirror ? -x : x,
      y,
      roll: mirror ? -roll : roll,
      blinkLeft: coefficient(mirror ? 'blinkRight' : 'blinkLeft'),
      blinkRight: coefficient(mirror ? 'blinkLeft' : 'blinkRight'),
      smileLeft: coefficient(mirror ? 'smileRight' : 'smileLeft'),
      smileRight: coefficient(mirror ? 'smileLeft' : 'smileRight'),
      jaw: coefficient('jaw'),
    }
  }
}
