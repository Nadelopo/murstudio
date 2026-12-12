import { expect, it } from 'vitest'
import { demoFrame } from '../../src/core/demo'
import { measureFace } from '../../src/core/face'
import { defaults } from '../../src/core/settings'
import { placements } from '../../src/scene/cutout'
import { headOffsetY } from '../../src/scene/render'
import character from '../../src/scene/cat.svg?raw'

it('вмещает крайние размеры и смещения всех трёх масок даже при широко открытом рте', () => {
  const tag = character.match(/<foreignObject id="inserts"[^>]+>/)![0]
  const attr = (name: string) => Number(tag.match(new RegExp(name + '="(\\d+)"'))![1])
  const { crops } = measureFace(demoFrame(0).sample)!
  crops.mouth.width = 224
  for (const item of Object.values(crops)) {
    item.height = item.width
  }

  for (const x of [-30, 30]) {
    for (const y of [-30, 30]) {
      const mask = { x, y, size: 130 }
      const targets = placements(crops, { ...defaults(), eyes: mask, mouth: mask })
      for (const { dest } of targets) {
        expect(dest.x - dest.width / 2).toBeGreaterThan(attr('x'))
        expect(dest.y - dest.height / 2).toBeGreaterThan(attr('y'))
        expect(dest.x + dest.width / 2).toBeLessThan(attr('x') + attr('width'))
        expect(dest.y + dest.height / 2).toBeLessThan(attr('y') + attr('height'))
      }
    }
  }
})

it('при максимальном наклоне и сдвиге не срезает верхушки ушей в OBS', () => {
  for (let i = -35; i <= 35; i++) {
    const roll = i / 100
    for (const x of [335, 780]) {
      const top = 498 + (x - 561) * Math.sin(roll) + (184 - 498) * Math.cos(roll)
      expect(top + headOffsetY(-0.07, roll)).toBeGreaterThan(134)
    }
  }
  expect(headOffsetY(0, 0)).toBe(0)
})

it('переставляет глаза при отражении, не меняет направления смещения на экране', () => {
  const { crops } = measureFace(demoFrame(1900).sample)!
  const settings = defaults()
  const original = placements(crops, settings)
  expect(original[0].crop).toBe(crops.right)
  expect(original[1].crop).toBe(crops.left)
  settings.face.mirror = false
  settings.eyes.x = 13
  settings.eyes.y = -7
  const corrected = placements(crops, settings)
  expect(corrected[0].crop).toBe(crops.left)
  expect(corrected[1].crop).toBe(crops.right)
  for (const index of [0, 1]) {
    expect(corrected[index].dest.x - original[index].dest.x).toBe(13)
    expect(corrected[index].dest.y - original[index].dest.y).toBe(-7)
  }
  expect(corrected[2]).toEqual(original[2])
})

it('регулирует две маски глаз вместе и отдельно маску губ', () => {
  const { crops } = measureFace(demoFrame(820).sample)!
  const settings = defaults()
  const original = placements(crops, settings)
  settings.mouth.size = 120
  settings.mouth.y = 21
  const bigger = placements(crops, settings)
  expect(bigger.slice(0, 2)).toEqual(original.slice(0, 2))
  expect(bigger[2].dest.width).toBeCloseTo(original[2].dest.width * 1.2)
  expect(bigger[2].dest.y - original[2].dest.y).toBe(21)
})
