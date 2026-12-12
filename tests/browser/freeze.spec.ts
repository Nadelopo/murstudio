import type { Page } from '@playwright/test'
import { expect, test } from './fixture'
import { button, canvasPixels, inspectCamera, show, syntheticCamera, type CameraWindow } from './synthetic-camera'

async function repeatPixels(page: Page) {
  const start = await page.evaluate(() => {
    const probe = (window as CameraWindow).probe
    probe.repeat = true
    return probe.duplicates
  })

  // Каждый duplicate — отдельный кадр, прошедший проверку mediaTime.
  await expect.poll(async () => (await inspectCamera(page)).duplicates).toBeGreaterThan(start + 1)
  await expect(page.locator('main')).toHaveAttribute('data-frozen', 'true', { timeout: 1500 })
}

async function expectNeutral(page: Page) {
  await expect(page.locator('main')).toHaveAttribute('data-frozen', 'true')
  await expect(page.locator('#features')).toHaveAttribute('display', 'inline')
  await expect(page.locator('#mouth-opening')).toHaveAttribute('display', 'none')
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
  expect((await canvasPixels(page)).opaque).toBe(0)
  await expect(button(page, 'Калибровать')).toBeDisabled()
}

test('зависшая картинка с растущим mediaTime очищает оба режима до изменения пикселей', async ({ page }) => {
  test.setTimeout(50000)
  await syntheticCamera(page)
  await page.goto('/')
  await button(page, 'Мимика').click()
  await show(page, 2, 0.18)
  await button(page, 'Включить камеру').click()
  const main = page.locator('main')
  await expect(main).toHaveAttribute('data-source', 'camera', { timeout: 20000 })
  await expect(page.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  await expect(button(page, 'Калибровать')).toBeEnabled()
  await repeatPixels(page)
  await expectNeutral(page)
  const frozen = await inspectCamera(page)

  await button(page, 'Живое лицо').click()
  await expect.poll(async () => (await inspectCamera(page)).duplicates).toBeGreaterThan(frozen.duplicates + 2)
  await expectNeutral(page)
  expect((await inspectCamera(page)).processed).toBe(frozen.processed)

  await show(page, 0)
  await expect(main).toHaveAttribute('data-frozen', 'false')
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')
  expect((await canvasPixels(page)).opaque).toBeGreaterThan(20000)
  await repeatPixels(page)
  await expectNeutral(page)
  const cutout = await inspectCamera(page)
  await expect.poll(async () => (await inspectCamera(page)).duplicates).toBeGreaterThan(cutout.duplicates + 2)
  expect((await inspectCamera(page)).returnedImages).toBe(cutout.returnedImages)
  await show(page, 1)
  await expect(main).toHaveAttribute('data-frozen', 'false')
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')
  await button(page, 'Мимика').click()
  await show(page, 2)
  await expect(page.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  const recovered = await inspectCamera(page)
  expect(recovered.workers).toBe(1)
  expect(recovered.requests).toHaveLength(1)
  expect(recovered.state).toBe('live')
})
