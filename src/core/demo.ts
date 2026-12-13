import type { FaceSample, Point } from './face'

const size = 512
const left = [33, 133, 159, 145]
const right = [362, 263, 386, 374]
const mouth = [61, 291, 0, 17]

// Контрольные точки шести синтетических снимков в локальных координатах тайла.
// Каждая четвёрка задаёт два уголка, верхнюю и нижнюю границы.
const openLeft = [145, 202, 223, 207, 183, 184, 183, 214]
const openRight = [299, 207, 377, 201, 336, 184, 336, 214]
const closedLeft = [145, 214, 223, 210, 184, 221, 184, 222]
const closedRight = [298, 210, 377, 214, 336, 221, 336, 222]
const lips = [
  [204, 367, 320, 367, 260, 348, 260, 397],
  [204, 366, 320, 365, 260, 343, 260, 409],
  [206, 364, 320, 364, 260, 339, 260, 440],
  [204, 367, 320, 367, 260, 348, 260, 397],
  [205, 367, 338, 348, 260, 345, 260, 392],
  [182, 342, 342, 338, 260, 328, 260, 404],
]

function pulse(t: number, center: number, radius: number) {
  return Math.max(0, 1 - ((t - center) / radius) ** 2)
}

export function demoFrame(elapsed: number) {
  const phase = elapsed % 9400
  const t = elapsed / 1000
  const wink = pulse(phase, 1900, 440)
  const otherWink = pulse(phase, 6530, 385)
  const blink = Math.max(pulse(phase, 4140, 165), pulse(phase, 8660, 170))
  const smile = Math.max(pulse(phase, 820, 920), pulse(phase, 5500, 840))
  const speaking = phase > 2200 && phase < 8100
  const jaw = speaking ? (1 + Math.sin(9 * t)) * (0.32 + 0.13 * Math.sin(17 * t)) : 0
  const angle = 0.145 * Math.sin(1.7 * t) + 0.035 * Math.sin(3.2 * t)
  const x = 20 * Math.sin(1.55 * t)
  const y = 10 * Math.cos(2.1 * t)
  const reflected = otherWink > 0.4

  let tile = 0
  if (blink > 0.5) {
    tile = 3
  } else if (wink > 0.4 || reflected) {
    tile = 4
  } else if (smile > 0.4) {
    tile = 5
  } else if (jaw > 0.55) {
    tile = 2
  } else if (jaw > 0.1) {
    tile = 1
  }

  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const direction = reflected ? -1 : 1
  const matrix = {
    a: direction * cos, b: direction * sin, c: -sin, d: cos,
    e: 256 + x - direction * cos * 260 + sin * 204,
    f: 212 + y - direction * sin * 260 - cos * 204,
  }
  const points: Point[] = []
  function setRegion(ids: number[], coords: number[]) {
    for (const [i, id] of ids.entries()) {
      const index = reflected && i < 2 ? 1 - i : i
      const u = coords[2 * index]
      const v = coords[2 * index + 1]
      points[id] = {
        x: (matrix.a * u + matrix.c * v + matrix.e) / size,
        y: (matrix.b * u + matrix.d * v + matrix.f) / size,
      }
    }
  }

  setRegion(reflected ? right : left, tile === 3 ? closedLeft : openLeft)
  setRegion(reflected ? left : right, tile === 3 || tile === 4 ? closedRight : openRight)
  setRegion(mouth, lips[tile])

  // Отдельные движения в демо. Угол и положение головы задаются выше,
  // зрачки двигаются между уголками уже повёрнутых глаз.
  const gazeX = .12 * (pulse(phase, 3020, 670) - pulse(phase, 7430, 620))
  const gazeY = -.05 - .055 * pulse(phase, 4640, 440)
  function setIris(index: number, [start, end]: number[]) {
    const a = points[start]
    const b = points[end]
    points[index] = {
      x: (a.x + b.x) / 2 + gazeX * (b.x - a.x) - gazeY * (b.y - a.y),
      y: (a.y + b.y) / 2 + gazeX * (b.y - a.y) + gazeY * (b.x - a.x),
    }
  }
  setIris(468, left)
  setIris(473, right)

  const sample: FaceSample = {
    points, width: size, height: size,
    scores: {
      eyeBlinkLeft: Math.max(blink, wink),
      eyeBlinkRight: Math.max(blink, otherWink),
      mouthSmileLeft: Math.max(smile, wink * 0.85),
      mouthSmileRight: Math.max(smile, otherWink * 0.85),
      browOuterUpLeft: .42 * pulse(phase, 3020, 520),
      browOuterUpRight: .42 * pulse(phase, 7430, 520),
      browDownLeft: 0,
      browDownRight: 0,
      jawOpen: jaw,
    },
  }

  return { tile, matrix, sample }
}
