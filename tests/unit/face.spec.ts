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

describe('Брови и взгляд', () => {
  function looking(dx: number, dy: number, roll = 0, scores: Record<string, number> = {}) {
    const sample = frame(roll, 400, 189, {
      browOuterUpLeft: .1, browOuterUpRight: .1, browDownLeft: 0, browDownRight: 0,
      ...scores,
    })
    for (const [index, center] of [[468, -50], [473, 50]]) {
      sample.points[index] = {
        x: (400 + (center + dx) * Math.cos(roll) - dy * Math.sin(roll)) / sample.width,
        y: (189 + (center + dx) * Math.sin(roll) + dy * Math.cos(roll)) / sample.height,
      }
    }

    return sample
  }

  it.each([-.3, 0, .28])('отделяет наклон %s от взгляда и отражает стороны один раз', roll => {
    const animator = new FaceAnimator()
    animator.calibrate(measure(looking(0, -3)))
    const straight = animator.step(measure(looking(0, -3, roll)), 0, direct)
    expect(straight).toMatchObject({ gazeX: 0, gazeY: 0, browLeft: 0, browRight: 0 })

    const sample = measure(looking(6, -1, roll, { browOuterUpRight: .4, browDownLeft: .3 }))
    const facing = animator.step(sample, 10, direct)
    expect(facing.gazeX).toBeGreaterThan(.7)
    expect(facing.gazeY).toBeGreaterThan(.3)
    expect(facing.browLeft).toBeGreaterThan(.5)
    expect(facing.browRight).toBeLessThan(-.5)
    expect(facing.smileLeft + facing.smileRight).toBe(0)
    const mirror = animator.step(sample, 20, reflected)
    expect(mirror.gazeX).toBeCloseTo(-facing.gazeX!)
    expect(mirror.gazeY).toBeCloseTo(facing.gazeY!)
    expect(mirror.browLeft).toBeCloseTo(facing.browRight!)
    expect(mirror.browRight).toBeCloseTo(facing.browLeft!)
  })

  it('сглаживает во времени, отсекает дрожание и сбрасывает историю при калибровке', () => {
    const animator = new FaceAnimator()
    const smooth = { ...direct, smoothing: 100 }
    const center = measure(looking(-2, -3))
    animator.calibrate(center)
    const noise = measure(looking(-1, -3.5, 0, { browOuterUpLeft: .15 }))
    expect(animator.step(noise, 0, smooth)).toMatchObject({ gazeX: 0, gazeY: 0, browRight: 0 })
    const side = measure(looking(12, -8, 0, { browOuterUpLeft: .8 }))
    const pose = animator.step(side, 65, smooth)
    expect(pose.gazeX).toBeCloseTo(1 - Math.exp(-.5))
    expect(pose.browRight).toBeCloseTo(pose.gazeX!)
    animator.calibrate(side)
    expect(animator.step(side, 66, smooth)).toMatchObject({ gazeX: 0, gazeY: 0, browRight: 0 })
    expect(animator.step(center, 67, direct)).toMatchObject({ gazeX: -1, gazeY: 1, browRight: -1 })
    animator.reset()
    expect(animator.step(side, 68, smooth)).toMatchObject({ gazeX: 1, gazeY: -1, browRight: 1 })
  })

  it.each([
    ['веко', (sample: FaceSample) => { sample.scores.eyeBlinkLeft = .8 }],
    ['щель', (sample: FaceSample) => { sample.points[159] = sample.points[145] }],
    ['нет точки', (sample: FaceSample) => { sample.points.length = 469 }],
    ['вне глаза', (sample: FaceSample) => { sample.points[468] = sample.points[33] }],
    ['расхождение', (sample: FaceSample) => { sample.points[468] = looking(-7, 2).points[468] }],
  ] as const)(
    'при слабом сигнале радужки сразу возвращает только взгляд в нейтраль — %s',
    (_, weaken) => {
      const animator = new FaceAnimator()
      const sample = looking(7, 2, 0, { browOuterUpRight: .8, jawOpen: .7 })
      expect(animator.step(measure(sample), 0, direct).gazeX).toBeGreaterThan(.8)
      weaken(sample)

      const weak = measure(sample)
      expect(weak.expression).not.toHaveProperty('gazeX')
      expect(weak.expression).not.toHaveProperty('gazeY')
      const pose = animator.step(weak, 1, { ...direct, smoothing: 100 })
      expect(pose).toMatchObject({ gazeX: 0, gazeY: 0, browLeft: 1, jaw: .7 })
      animator.calibrate(weak)
      expect(animator.step(measure(looking(0, -3)), 2, direct).gazeY).toBe(0)
    },
  )

  it('ошибка одной брови не затрагивает вторую и радужки', () => {
    const animator = new FaceAnimator()
    const weak = looking(-8, 0, 0, { browOuterUpLeft: NaN, browOuterUpRight: .7 })
    const pose = animator.step(measure(weak), 0, direct)
    expect(pose).toMatchObject({ browLeft: 1, browRight: 0, gazeX: -1 })
    expect(Object.values(pose).every(Number.isFinite)).toBe(true)
  })
})
