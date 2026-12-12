import type { Page } from '@playwright/test'
import { test, expect } from './fixture'
import { button, canvasPixels, inspectCamera, show, syntheticCamera, type CameraWindow } from './synthetic-camera'

function angle(page: Page) {
  return page.locator('#head').evaluate(head => (head as SVGGElement).transform.baseVal.getItem(1).angle)
}

test('калибровка обнуляет наклон, сохраняется между режимами и сбрасывается по кнопке', async ({ page }) => {
  await syntheticCamera(page)
  await page.goto('/')
  await button(page, 'Мимика').click()
  await show(page, 0, 0.22)
  await button(page, 'Включить камеру').click()
  await expect(page.locator('main')).toHaveAttribute('data-source', 'camera', { timeout: 15000 })
  await expect.poll(() => angle(page)).toBeLessThan(-8)
  await button(page, 'Калибровать').click()
  await expect(page.getByText('Нейтральное положение сохранено')).toBeVisible()
  await expect.poll(async () => Math.abs(await angle(page))).toBeLessThan(1.5)
  await button(page, 'Живое лицо').click()
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')
  expect(Math.abs(await angle(page))).toBeLessThan(1.5)
  await show(page, 0, -0.2)
  await expect.poll(() => angle(page)).toBeGreaterThan(18)
  await button(page, 'Сбросить настройки').click()
  await expect.poll(() => angle(page)).toBeLessThan(16)
  await expect.poll(() => angle(page)).toBeGreaterThan(8)
  await button(page, 'Выключить камеру').click()
  expect(await angle(page)).toBe(0)
  expect((await inspectCamera(page)).state).toBe('ended')
  await expect(button(page, 'Калибровать')).toBeDisabled()
})

test('остановка, повторный вход, демо, завершение дорожки и уход со страницы освобождают камеру', async ({ page }) => {
  test.setTimeout(50000)
  await syntheticCamera(page)
  await page.goto('/')
  await button(page, 'Живое лицо').click()
  const main = page.locator('main')
  for (const action of ['Выключить камеру', 'Демо', 'ended', 'pagehide']) {
    await button(page, 'Включить камеру').click()
    await expect(main).toHaveAttribute('data-source', 'camera', { timeout: 16000 })
    await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')

    if (action === 'ended') {
      await page.evaluate(() => {
        const stream = (window as CameraWindow).probe.stream!
        stream.getVideoTracks()[0].dispatchEvent(new Event('ended'))
      })
      await expect(page.getByRole('alert')).toContainText('Устройство отключено')
    } else if (action === 'pagehide') {
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')))
    } else {
      await button(page, action).click()
    }

    expect((await inspectCamera(page)).state).toBe('ended')
    if (action === 'Демо') {
      await expect(main).toHaveAttribute('data-source', 'demo')
    } else {
      await expect(main).toHaveAttribute('data-source', 'stopped')
      expect((await canvasPixels(page)).opaque).toBe(0)
      await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
    }
  }

  expect((await inspectCamera(page)).workers).toBe(4)
  await page.reload()
  await expect(main).toHaveAttribute('data-source', 'demo')
  await expect(main).toHaveAttribute('data-mode', 'voice')
  expect((await inspectCamera(page)).requests).toEqual([])
})

test('недоступная модель оставляет нейтральную сцену, голос и повторный вход работают', async ({ page }) => {
  test.setTimeout(45000)
  const model = '**/models/face_landmarker.task'
  await syntheticCamera(page)
  await page.route(model, route => route.fulfill({ status: 404, body: 'model missing' }))
  await page.goto('/')
  await button(page, 'Живое лицо').click()
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')
  await button(page, 'Включить камеру').click()
  await expect(page.getByRole('alert')).toContainText('распознавание лица', { timeout: 25000 })
  await expect(page.locator('main')).toHaveAttribute('data-source', 'stopped')
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
  expect((await inspectCamera(page)).state).toBe('ended')
  expect((await canvasPixels(page)).opaque).toBe(0)

  await button(page, 'Голос').click()
  await button(page, 'Демо').click()
  await expect(page.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  expect((await inspectCamera(page)).workers).toBe(1)
  await page.unroute(model)
  await button(page, 'Мимика').click()
  await button(page, 'Включить камеру').click()
  await expect(page.locator('main')).toHaveAttribute('data-source', 'camera', { timeout: 15000 })
  await expect(button(page, 'Калибровать')).toBeEnabled()
  expect((await inspectCamera(page)).workers).toBe(2)
})
