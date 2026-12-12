import { expect, it } from 'vitest'
import { demoFrame } from '../../src/core/demo'
import { measureFace } from '../../src/core/face'

it('все синтетические кадры пригодны для рабочего расчёта масок и позы', () => {
  const tiles = new Set<number>()
  const tilts: number[] = []
  for (let ms = 0; ms < 18800; ms += 66) {
    const { sample, tile } = demoFrame(ms)
    const face = measureFace(sample)
    expect(face).not.toBeNull()
    expect(face!.crops.left.x).toBeLessThan(face!.crops.right.x)
    expect(face!.crops.mouth.y).toBeGreaterThan(face!.crops.left.y)
    tiles.add(tile)
    tilts.push(face!.motion.roll)
  }

  expect(tiles.size).toBe(6)
  expect(Math.max(...tilts)).toBeGreaterThan(0.13)
  expect(Math.min(...tilts)).toBeLessThan(-0.13)
})

it('по отдельности подмигивает обеими сторонами и меняет ширину улыбки', () => {
  const at = (ms: number) => measureFace(demoFrame(ms).sample)!
  expect(at(1900).expression).toMatchObject({ blinkRight: 1, blinkLeft: 0 })
  expect(at(6530).expression).toMatchObject({ blinkRight: 0, blinkLeft: 1 })
  expect(at(820).crops.mouth.width).toBeGreaterThan(at(0).crops.mouth.width)
})
