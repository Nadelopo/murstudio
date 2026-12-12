import { describe, expect, it } from 'vitest'
import { dragRegion, nudge, symmetricEye } from '../../src/art/faceEditing'
import type { Region } from '../../src/art/model'

const eye: Region = {
  x: .25, y: .6, width: .2, height: .3, angle: 90, enabled: true, backing: '#aabbcc',
}
const wide = { width: 800, height: 400 }
const start = { x: 200, y: 180 }

describe('редактор лица', () => {
  it('ограничивает центр у краёв и возвращает точное начало жеста', () => {
    const outside = dragRegion(eye, 'move', start, { x: -220, y: 850 }, wide)
    expect(outside).toEqual({ ...eye, x: 0, y: 1 })
    expect(dragRegion(eye, 'move', start, start, wide)).toBe(eye)
  })

  it('учитывает пропорции рисунка и оси повёрнутого слоя при растягивании', () => {
    const next = dragRegion(eye, 'resize', start, { x: 180, y: 260 }, wide)
    expect(next.width).toBeCloseTo(.4)
    expect(next.height).toBeCloseTo(.4)
    expect(next.x).toBe(eye.x)
    expect(next.y).toBe(eye.y)
    const outside = dragRegion(eye, 'resize', start, { x: 1000, y: 1050 }, wide)
    expect(outside.width).toBe(1)
    expect(outside.height).toBe(.02)
  })

  it('поворачивает вокруг центра, сохраняя диапазон угла', () => {
    const next = dragRegion(eye, 'rotate', start, { x: 260, y: 300 }, wide)
    expect(next).toEqual({ ...eye, angle: -135 })
  })

  it('переносит на второй глаз только отражённую геометрию', () => {
    const target = { ...eye, x: .8, width: .1, enabled: false, backing: null }
    expect(symmetricEye(eye, target)).toEqual({ ...eye, x: .75, angle: -90, enabled: false, backing: null })
    expect(eye.x).toBe(.25)
  })

  it('перемещает с клавиатуры на пиксели оригинала при любой пропорции', () => {
    expect(nudge(eye, 'ArrowLeft', 1, wide).x).toBeCloseTo(.25 - 1 / 800)
    expect(nudge(eye, 'ArrowDown', 10, wide).y).toBeCloseTo(.6 + 10 / 400)
    expect(nudge(eye, 'ArrowRight', 1, { width: 1, height: 2000 }).x).toBe(1)
    expect(nudge(eye, 'ArrowUp', 10, { width: 1, height: 2000 }).y).toBeCloseTo(.595)
  })
})
