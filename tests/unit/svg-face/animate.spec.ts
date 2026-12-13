import { describe, expect, it } from 'vitest'
import type { FacePose } from '../../../src/core/face'
import { axes, blinkMotion, browMotion, mouthMotion, pupilTravel } from '../../../src/svg-face/animate'
import { defaultSvgFace } from '../../../src/svg-face/bindings'
import { transformPoint } from '../../../src/svg-face/matrix'

const rest: FacePose = {
  x: 0, y: 0, roll: 0, jaw: 0, blinkLeft: 0, blinkRight: 0, smileLeft: 0, smileRight: 0,
}
const eye = { x: 31, y: 25, width: 40, height: 20, angle: 0 }
const pupil = { ...eye, width: 12, height: 12 }
const settings = defaultSvgFace()
const lips = { ...eye, width: 100, height: 0 }

describe('Мимика авторского рисунка', () => {
  it('масштабирует глаз по его локальной вертикали, с монотонным закрытием', () => {
    const frame = axes({ ...eye, angle: 90 })
    expect(transformPoint(frame, { x: 0, y: 10 })).toEqual({ x: 21, y: 25 })
    expect(blinkMotion(.07)).toEqual({ shut: false, height: 1 })
    expect(blinkMotion(.3).height).toBeLessThan(blinkMotion(.2).height)
    expect(blinkMotion(.45)).toEqual({ shut: true, height: 0 })
    expect(blinkMotion(1)).toEqual({ shut: true, height: 0 })
    expect(blinkMotion(0)).toEqual({ shut: false, height: 1 })
  })

  it('не выводит взгляд из движения головы, ограничивает и горизонталь, и вертикаль', () => {
    const travel = pupilTravel(eye, pupil)
    const full = { ...settings, pupilRange: 1, gazeSensitivity: 2 }
    expect(travel({ ...rest, roll: .3, x: .07, y: -.07 }, full)).toEqual({ x: 0, y: 0 })
    expect(travel({ ...rest, gazeX: 1 }, full)).toEqual({ x: 14, y: 0 })
    expect(travel({ ...rest, gazeY: -1 }, full)).toEqual({ x: 0, y: -4 })
    const { x, y } = travel({ ...rest, gazeX: 1, gazeY: 1 }, full)
    expect(Math.hypot(x / 14, y / 4)).toBeCloseTo(1)
    expect(travel({ ...rest, gazeX: 1 }, { ...full, pupilRange: 0 }).x).toBe(0)
    expect(travel({ ...rest, gazeY: 1 }, { ...full, gazeSensitivity: 0 }).y).toBe(0)
  })

  it('сохраняет смещённый центр зрачка в повёрнутом глазу', () => {
    const travel = pupilTravel({ ...eye, angle: 90 }, { ...pupil, angle: 90, y: eye.y + 6 })
    expect(travel(rest, settings)).toEqual({ x: 0, y: 0 })
    expect(travel({ ...rest, gazeX: 1 }, settings).x).toBeCloseTo(8 * settings.pupilRange)
    expect(travel({ ...rest, gazeX: -1 }, settings).x).toBeCloseTo(-20 * settings.pupilRange)
    expect(pupilTravel(eye, eye)({ ...rest, gazeX: 1, gazeY: 1 }, settings)).toEqual({ x: 0, y: 0 })
  })

  it('возвращает только недоступную бровь в покой и ограничивает усиление', () => {
    expect(Math.abs(browMotion(undefined, 2, 40, true).offset)).toBe(0)
    const left = browMotion(.5, 2, 40, true)
    const right = browMotion(1, 2, 40, false)
    expect(left.offset).toBeCloseTo(-9.2)
    expect(left.offset).toBe(right.offset)
    expect(left.angle).toBe(-right.angle)
    expect(browMotion(-1, 1, 40, false).offset).toBeCloseTo(9.2)
  })

  it('открывает вниз даже прямую линию, учитывая высоту и положение', () => {
    const mouth = { ...settings.mouth, height: .4, offsetX: .25, offsetY: -.2 }
    const still = mouthMotion(rest, lips, mouth)
    expect(still).toMatchObject({ open: 0, opening: '', smile: false, scale: 1 })
    const open = mouthMotion({ ...rest, jaw: 1 }, lips, mouth)
    expect(open).toMatchObject({ open: 1, opening: 'M-50 0 Q0 0 50 0 Q0 80 -50 0Z', x: 25, y: -20 })
    const half = mouthMotion({ ...rest, jaw: .42 }, lips, mouth)
    expect(half.open).toBeCloseTo(.5)
    expect(mouthMotion(rest, lips, mouth)).toEqual(still)
  })

  it('отдельно поднимает уголки, сохраняет форму объёмных губ', () => {
    const left = mouthMotion({ ...rest, smileLeft: 1, jaw: .5 }, lips, settings.mouth)
    const right = mouthMotion({ ...rest, smileRight: 1, jaw: .5 }, lips, settings.mouth)
    expect(left.angle).toBe(-right.angle)
    expect(left.opening).toContain(left.top)
    expect(left.top).not.toBe(right.top)
    expect(left.smile).toBe(true)
    const full = mouthMotion({ ...rest, smileRight: 1 }, { ...lips, height: 14 }, settings.mouth)
    expect(full.smile).toBe(false)
    expect(full.scale).toBeGreaterThan(1)
  })
})
