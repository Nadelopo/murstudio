import { afterEach, expect, it, vi } from 'vitest'
import { customLayout, layouts, originalLayer, stageBox } from '../../src/art/geometry'
import { fromPng } from '../../src/art/model'
import { characters } from '../../src/core/characters'
import { demoFrame } from '../../src/core/demo'
import { measureFace } from '../../src/core/face'
import { Cutout } from '../../src/scene/cutout'
import { FaceTiles } from '../../src/scene/fragments'

function context() {
  const canvas = { width: 0, height: 0, getContext: vi.fn() }
  const ctx = {
    canvas, drawImage: vi.fn(), clearRect: vi.fn(), save: vi.fn(), restore: vi.fn(),
    setTransform: vi.fn(), resetTransform: vi.fn(), translate: vi.fn(), rotate: vi.fn(), scale: vi.fn(),
    fillRect: vi.fn(), createRadialGradient: () => ({ addColorStop: vi.fn() }),
  }
  canvas.getContext.mockReturnValue(ctx)
  return ctx
}

function scene(character: string, box = originalLayer) {
  const root = { dataset: { character } } as unknown as SVGSVGElement
  const layer = context()
  layer.canvas.width = box.width * 2
  layer.canvas.height = box.height * 2
  const units = (value: number) => ({ baseVal: { value } })
  const container = {
    ownerSVGElement: root, querySelector: () => layer.canvas,
    width: units(box.width), height: units(box.height), x: units(box.x), y: units(box.y),
  } as unknown as SVGForeignObjectElement

  return { root, layer, masks: new Cutout(container) }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

it('копирует в три ячейки только вырезки и очищает оба холста при ошибке камеры', () => {
  const atlas = context()
  const patch = context()
  const createElement = vi.fn().mockReturnValueOnce(atlas.canvas).mockReturnValueOnce(patch.canvas)
  vi.stubGlobal('document', { createElement })

  const tiles = new FaceTiles()
  const image = {} as ImageBitmap
  const { crops } = measureFace(demoFrame(1900).sample)!
  tiles.draw(image, crops, true)
  expect(tiles.canvas).toMatchObject({ width: 480, height: 112 })
  expect(patch.canvas).toMatchObject({ width: 160, height: 112 })
  expect(atlas.drawImage.mock.calls).toEqual([0, 160, 320].map(x => [patch.canvas, x, 0]))
  expect(patch.translate.mock.calls.filter(([x]) => x < 0))
    .toEqual([crops.right, crops.left, crops.mouth].map(({ x, y }) => [-x, -y]))
  expect(patch.scale).toHaveBeenNthCalledWith(1, -160 / crops.right.width, 112 / crops.right.height)
  expect(patch.rotate).toHaveBeenNthCalledWith(1, -crops.right.angle)
  expect(patch.fillRect).toHaveBeenCalledTimes(3)

  patch.drawImage.mockReturnValueOnce(undefined).mockImplementationOnce(() => { throw new Error('stale') })
  expect(() => tiles.draw(image, crops, false)).toThrow('stale')
  expect(patch.clearRect).toHaveBeenLastCalledWith(0, 0, 160, 112)
  expect(atlas.clearRect).toHaveBeenLastCalledWith(0, 0, 480, 112)
  expect(patch.clearRect.mock.invocationCallOrder.at(-1)).toBeGreaterThan(patch.drawImage.mock.invocationCallOrder.at(-1)!)
  expect(atlas.clearRect.mock.invocationCallOrder.at(-1)).toBeGreaterThan(atlas.drawImage.mock.invocationCallOrder.at(-1)!)
})

it.each(characters)('укладывает вырезки в координатах головы встроенного героя $name', ({ id }) => {
  const { layer, masks } = scene(id)
  masks.fragments({} as ImageBitmap)
  expect(layer.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0)
  expect(layer.translate.mock.calls).toEqual([[-278, -330], [467, 491], [684, 486], [583, 580]])
  expect(layer.drawImage.mock.calls.map(args => args.slice(1, 5))).toEqual([
    [0, 0, 160, 112], [160, 0, 160, 112], [320, 0, 160, 112],
  ])
})

it.each(characters)('меняет размер и положение вырезок телефона без обрезки у героя $name', ({ id }) => {
  const { layer, masks } = scene(id)
  const atlas = {} as ImageBitmap
  for (const x of [-30, 30]) {
    for (const y of [-30, 30]) {
      for (const size of [70, 130]) {
        layer.translate.mockClear()
        layer.drawImage.mockClear()
        const eyes = { x, y, size }
        const mouth = { x: -x, y: -y, size: 200 - size }
        masks.fragments(atlas, { eyes, mouth })
        expect(layer.translate.mock.calls).toEqual([
          [-278, -330], [467 + x, 491 + y], [684 + x, 486 + y], [583 - x, 580 - y],
        ])
        for (const [i, mask] of [eyes, eyes, mouth].entries()) {
          const [cx, cy] = layer.translate.mock.calls[i + 1]
          const [dx, dy, width, height] = layer.drawImage.mock.calls[i].slice(-4)
          expect(width).toBeCloseTo((i === 2 ? 186 : 183) * mask.size / 100)
          expect(height).toBeCloseTo((i === 2 ? 128 : 130) * mask.size / 100)
          expect(dx).toBe(-width / 2)
          expect(dy).toBe(-height / 2)
          expect(cx + dx).toBeGreaterThanOrEqual(originalLayer.x)
          expect(cy + dy).toBeGreaterThanOrEqual(originalLayer.y)
          expect(cx + dx + width).toBeLessThanOrEqual(originalLayer.x + originalLayer.width)
          expect(cy + dy + height).toBeLessThanOrEqual(originalLayer.y + originalLayer.height)
        }
      }
    }
  }
})

it('пропускает отключённый глаз без смещения ячеек и применяет поворот из редактора', () => {
  const { root, layer, masks } = scene('custom', stageBox)
  const hero = fromPng({ width: 400, height: 400, data: '' }, 'Тест')
  hero.face.left.enabled = false
  hero.face.right.angle = -30
  const layout = customLayout(hero)
  layouts.set(root, layout)
  const image = {} as ImageBitmap
  masks.fragments(image, {
    eyes: { x: 30, y: -30, size: 130 },
    mouth: { x: -30, y: 30, size: 70 },
  })
  expect(layout).toEqual(customLayout(hero))
  const { x, y, width, height } = layout.right
  expect(layer.translate.mock.calls).toEqual([[-123, -134], [x, y], [layout.mouth.x, layout.mouth.y]])
  expect(layer.rotate).toHaveBeenNthCalledWith(1, -Math.PI / 6)
  expect(layer.drawImage).toHaveBeenNthCalledWith(1, image, 160, 0, 160, 112, -width / 2, -height / 2, width, height)
  expect(layer.drawImage.mock.calls[1][1]).toBe(320)

  layout.right.enabled = layout.mouth.enabled = false
  masks.fragments(image)
  expect(layer.clearRect).toHaveBeenCalledTimes(2)
  expect(layer.drawImage).toHaveBeenCalledTimes(2)
})
