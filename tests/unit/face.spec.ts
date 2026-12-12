import { describe, expect, it } from 'vitest'
import { FaceAnimator, masksFit, measureFace, type FaceSample, type Point } from '../../src/core/face'

const direct = { mirror: false, smoothing: 0 }
const reflected = { mirror: true, smoothing: 0 }

function frame(roll = 0, x = 400, y = 189, scores: Record<string, number> = {}): FaceSample {
  const width = 800
  const height = 450
  const points: Point[] = []
  const add = (index: number, dx: number, dy: number) => {
    points[index] = {
      x: (x + dx * Math.cos(roll) - dy * Math.sin(roll)) / width,
      y: (y + dx * Math.sin(roll) + dy * Math.cos(roll)) / height,
    }
  }

  add(33, -75, 0)
  add(133, -25, 0)
  add(159, -50, -9)
  add(145, -50, 8)
  add(362, 25, 0)
  add(263, 75, 0)
  add(386, 50, -9)
  add(374, 50, 8)
  add(61, -36, 100)
  add(291, 36, 100)
  add(0, 0, 88)
  add(17, 0, 112)

  return { width, height, points, scores }
}

function measure(sample: FaceSample) {
  const measurement = measureFace(sample)
  if (!measurement) {
    throw new Error('Валидные точки отклонены')
  }

  return measurement
}

describe('Маски Face Cutout', () => {
  it('проверяет край повёрнутых масок, включая запас за уголками глаз', () => {
    const straight = measure(frame(0, 76))
    expect(masksFit(straight.crops, 800, 450)).toBe(false)
    const close = measure(frame(-0.2, 80))
    expect(masksFit(close.crops, 800, 450)).toBe(false)
    expect(masksFit(measure(frame(0.25)).crops, 800, 450)).toBe(true)
    const low = measure(frame(0, 400, 334))
    expect(masksFit(low.crops, 800, 450)).toBe(false)
  })

  it.each([-0.5, 0, 0.4])('сохраняют центры и масштаб в широком кадре при наклоне %s рад', (roll) => {
    const { crops } = measure(frame(roll))

    for (const [cut, x, y] of [[crops.left, -50, 0], [crops.right, 50, 0], [crops.mouth, 0, 100]] as const) {
      expect(cut.x).toBeCloseTo(400 + x * Math.cos(roll) - y * Math.sin(roll))
      expect(cut.y).toBeCloseTo(189 + x * Math.sin(roll) + y * Math.cos(roll))
      expect(cut.angle).toBeCloseTo(roll)
    }

    expect(crops.left.width).toBeCloseTo(75)
    expect(crops.right.width).toBeCloseTo(75)
    expect(crops.mouth.width).toBeGreaterThan(72)
  })

  it('при закрытом глазе не сжимают веко и опускают центр вслед за нижней губой', () => {
    const sample = frame()
    const initial = measure(sample).crops
    sample.points[159] = sample.points[145]!
    sample.points[17] = { x: 0.5, y: (189 + 160) / 450 }

    const { left, right, mouth } = measure(sample).crops
    expect(left).toEqual(initial.left)
    expect(right).toEqual(initial.right)
    expect(mouth.width).toEqual(initial.mouth.width)
    expect(mouth.height).toBeGreaterThan(160 - 88)
    expect(mouth.y).toBeCloseTo(189 + (88 + 160) / 2)
  })

  it('отбрасывает неполный, вырожденный и недостоверный набор точек', () => {
    const sample = frame()
    expect(measureFace({ ...sample, points: [] })).toBeNull()
    expect(measureFace({ ...sample, width: 0 })).toBeNull()
    expect(measureFace({ ...sample, height: Infinity })).toBeNull()

    for (const x of [NaN, Infinity, -0.5, 1.01]) {
      sample.points[33] = { x, y: 0.5 }
      expect(measureFace(sample)).toBeNull()
    }

    const noMouth = frame()
    noMouth.points[291] = noMouth.points[61]!
    expect(measureFace(noMouth)).toBeNull()
    const noEyes = frame()
    noEyes.points[33] = noEyes.points[362]!
    noEyes.points[133] = noEyes.points[263]!
    expect(measureFace(noEyes)).toBeNull()
  })

  it('отклоняет ошибочную разметку, захватывающую весь исходный кадр', () => {
    const sample = frame()
    sample.points[33] = { x: 0.1, y: 0.42 }
    sample.points[133] = { x: 0.2, y: 0.42 }
    sample.points[362] = { x: 0.8, y: 0.42 }
    sample.points[263] = { x: 0.9, y: 0.42 }
    sample.points[61] = { x: 0, y: 0.5 }
    sample.points[291] = { x: 1, y: 0.5 }
    sample.points[0] = { x: 0.5, y: 0 }
    sample.points[17] = { x: 0.5, y: 1 }
    expect(measureFace(sample)).toBeNull()
  })
})

describe('Поза и мимика Avatar', () => {
  it('сопоставляет анатомические стороны экранным и ровно один раз отражает наклон и движение', () => {
    const animator = new FaceAnimator()
    const face = measure(frame(0.25, 460, 220, { eyeBlinkRight: 1, jawOpen: 0.72, mouthSmileLeft: 0.8 }))
    const a = animator.step(face, 0, direct)
    const b = animator.step(face, 70, reflected)

    expect(a).toMatchObject({ blinkLeft: 1, blinkRight: 0, smileLeft: 0, smileRight: 0.8, jaw: 0.72 })
    expect(b).toMatchObject({ blinkLeft: 0, blinkRight: 1, smileLeft: 0.8, smileRight: 0, jaw: 0.72 })
    expect(a.x).toBeGreaterThan(0)
    expect(a.y).toBeGreaterThan(0)
    expect(a.roll).toBeCloseTo(0.25)
    expect(b.roll).toBeCloseTo(-0.25)
    expect(b.x).toBeCloseTo(-a.x)
    expect(b.y).toBeCloseTo(a.y)
    expect(face.crops.left.angle).toBeCloseTo(0.25)
    expect(face.crops.left.x).toBeLessThan(face.crops.right.x)
  })

  it('второе веко моргает независимо, даже при максимальном сглаживании головы', () => {
    const animator = new FaceAnimator()
    const smooth = { ...direct, smoothing: 100 }
    animator.step(measure(frame()), 0, smooth)
    const pose = animator.step(measure(frame(0.3, 440, 220, { eyeBlinkLeft: 1, mouthSmileRight: 1 })), 67, smooth)
    expect(pose).toMatchObject({ blinkLeft: 0, blinkRight: 1, smileLeft: 1, smileRight: 0 })
    expect(pose.roll).toBeGreaterThan(0)
    expect(pose.roll).toBeLessThan(0.3)

    const still = measure(frame())
    for (let t = 134; t < 10_000; t += 67) {
      expect(animator.step(still, t, smooth)).toMatchObject({ blinkLeft: 0, blinkRight: 0, jaw: 0 })
    }
  })

  it('привязывает сглаживание ко времени, сброс убирает следы предыдущей позы', () => {
    const smooth = { ...direct, smoothing: 35 }
    const start = measure(frame())
    const target = measure(frame(-0.24, 460, 200))
    const animator = new FaceAnimator()
    animator.step(start, 0, smooth)
    const a = animator.step(target, 100, smooth)
    animator.resetMotion()
    expect(animator.step(start, 110, smooth).roll).toBeCloseTo(0)
    animator.step(target, 160, smooth)
    const b = animator.step(target, 210, smooth)

    expect(a.roll).toBeCloseTo(b.roll)
    expect(a.x).toBeCloseTo(b.x)
    expect(a.y).toBeCloseTo(b.y)
    expect(a.roll).toBeLessThan(-0.19)
    expect(a.roll).toBeGreaterThan(-0.24)
  })

  it('калибрует наклон, центр, открытие и покой лица независимо от переключения зеркала', () => {
    const animator = new FaceAnimator()
    const rest = measure(frame(0.15, 500, 220, { jawOpen: 0.15, eyeBlinkLeft: 0.1, mouthSmileRight: 0.16 }))
    animator.step(measure(frame()), 0, reflected)
    animator.calibrate(rest)
    const pose = animator.step(rest, 60, { ...direct, smoothing: 100 })
    expect(pose).toEqual({ x: 0, y: 0, roll: 0, blinkLeft: 0, blinkRight: 0, jaw: 0, smileLeft: 0, smileRight: 0 })
    const moved = measure(frame(0.25, 550, 240, { jawOpen: 1, eyeBlinkLeft: 1, mouthSmileRight: 1 }))
    const change = animator.step(moved, 130, reflected)
    expect(change.roll).toBeCloseTo(-0.1)
    expect(change.x).toBeLessThan(0)
    expect(change.y).toBeGreaterThan(0)
    expect(change).toMatchObject({ blinkLeft: 1, smileRight: 1, jaw: 1 })

    animator.resetMotion()
    expect(animator.step(rest, 200, direct)).toEqual(pose)
    animator.reset()
    expect(animator.step(rest, 270, direct).roll).toBeCloseTo(0.15)
  })

  it('удерживает кота на сцене и не выдаёт NaN при повреждённых коэффициентах', () => {
    const face = measure(frame(-0.6, 125, 50, { jawOpen: 2, mouthSmileLeft: NaN, eyeBlinkRight: -2 }))
    const pose = new FaceAnimator().step(face, 0, direct)
    expect(pose).toMatchObject({ x: -0.07, y: -0.07, roll: -0.35, jaw: 1, smileRight: 0, blinkLeft: 0 })
  })
})
