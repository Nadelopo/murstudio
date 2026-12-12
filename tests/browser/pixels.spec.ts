import type { Page } from '@playwright/test'
import { markTracker } from './marks'
import { expect, test } from './fixture'
import { button, canvasPixels, inspectCamera, show, syntheticCamera, type CameraWindow } from './synthetic-camera'

async function sample(page: Page) {
  return page.locator('#inserts canvas').evaluate((element: HTMLCanvasElement) => {
    const ctx = element.getContext('2d')!
    function rgb(x: number, y: number) {
      return Array.from(ctx.getImageData(2 * (x - 278), 2 * (y - 330), 1, 1).data.slice(0, 3))
    }

    return {
      centers: [rgb(467, 491), rgb(684, 486), rgb(583, 580)],
      plus: rgb(501, 491),
      minus: rgb(433, 491),
      x: (window as CameraWindow).probe.result?.motion.x,
    }
  })
}

test('движущиеся метки — совпадение снимка и разметки, поворот, зеркало и очистка до следующей отрисовки', async ({ page }) => {
  await markTracker(page)
  await syntheticCamera(page)
  await page.goto('/')
  await show(page, -2)
  await button(page, 'Живое лицо').click()
  await button(page, 'Включить камеру').click()
  await expect(page.locator('main')).toHaveAttribute('data-source', 'camera')
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')

  for (const mirror of [true, false]) {
    const start = (await inspectCamera(page)).processed
    await page.getByRole('checkbox', { name: 'Зеркально' }).setChecked(mirror)
    const positions = new Set<number>()
    for (let i = 1; i <= 8; i++) {
      await page.waitForFunction(count => (window as CameraWindow).probe.processed > count, start + i, { timeout: 4000 })
      const { centers, plus, minus, x } = await sample(page)
      positions.add(x!)
      const [red, blue, yellow] = mirror ? [centers[1], centers[0], centers[2]] : centers
      expect(red[0]).toBeGreaterThan(210)
      expect(red[1]).toBeLessThan(80)
      expect(blue[2]).toBeGreaterThan(210)
      expect(blue[0]).toBeLessThan(85)
      expect(yellow[0]).toBeGreaterThan(220)
      expect(yellow[1]).toBeGreaterThan(130)
      expect(yellow[2]).toBeLessThan(110)
      expect(Math.min(...(mirror ? plus : minus))).toBeGreaterThan(205)
      expect(Math.min(...(mirror ? minus : plus))).toBeLessThan(90)
    }

    expect(positions.size).toBe(2)
    // При задержке кадра студия очищает холст. Проверяем цвета и края на
    // первом видимом образце, не дожидаясь совпадения самих значений.
    let pixels = await canvasPixels(page)
    if (!pixels.visible) {
      expect(pixels.opaque + pixels.feather).toBe(0)
      await expect.poll(async () => {
        pixels = await canvasPixels(page)
        return pixels.visible
      }).toBe(true)
    }
    expect(pixels.unmasked).toBe(0)
    expect(pixels.sourceBackground).toBe(0)
    expect(pixels.feather).toBeGreaterThan(5000)
  }

  const immediate = await button(page, 'Мимика').evaluate(element => {
    (element as HTMLButtonElement).click()
    const canvas = document.querySelector<HTMLCanvasElement>('#inserts canvas')!
    const ctx = canvas.getContext('2d')!
    return {
      alpha: ctx.getImageData(0, 0, canvas.width, canvas.height).data.some(value => value !== 0),
      visibility: document.querySelector('#inserts')!.getAttribute('visibility'),
    }
  })
  expect(immediate).toEqual({ alpha: false, visibility: 'hidden' })
  await expect.poll(async () => (await inspectCamera(page)).result).toBeTruthy()
  expect((await canvasPixels(page)).opaque).toBe(0)
})
