import type { Page } from '@playwright/test'
import { test, expect } from './fixture'
import { button, canvasPixels, inspectCamera, show, syntheticCamera } from './synthetic-camera'

async function openCamera(page: Page) {
  const resources: string[] = []
  page.on('response', response => {
    if (response.ok()) {
      resources.push(response.url())
    }
  })
  await syntheticCamera(page)
  await page.goto('/')
  await button(page, 'Мимика').click()
  await button(page, 'Включить камеру').click()

  await expect(page.locator('main')).toHaveAttribute('data-source', 'camera', { timeout: 20000 })
  await expect.poll(async () => (await inspectCamera(page)).result, { timeout: 12000 }).toBeTruthy()

  expect(resources.some(url => url.endsWith('/models/face_landmarker.task'))).toBe(true)
  expect(resources.some(url => url.endsWith('.wasm'))).toBe(true)
}

test('настоящий Face Landmarker читает локальный WASM и распознаёт тестовое лицо в VIDEO', async ({ page }) => {
  test.setTimeout(50000)
  await openCamera(page)
  const info = await inspectCamera(page)
  expect(info.workers).toBe(1)
  expect(info.requests).toHaveLength(1)
  expect(info.requests[0].audio).toBe(false)
  expect(info.state).toBe('live')
  expect(info.returnedImages).toBe(0)
  expect((await canvasPixels(page)).opaque).toBe(0)
  expect(await page.locator('video').count()).toBe(0)

  await show(page, 4)
  await expect.poll(async () => (await inspectCamera(page)).result?.expression.blinkRight).toBeGreaterThan(0.45)
  await expect(page.locator('#lid-left')).toHaveAttribute('visibility', 'visible')
  await expect(page.locator('#lid-right')).toHaveAttribute('visibility', 'hidden')
  await page.getByRole('checkbox', { name: 'Зеркально' }).uncheck()
  await expect(page.locator('#lid-right')).toHaveAttribute('visibility', 'visible')
  await expect(page.locator('#lid-left')).toHaveAttribute('visibility', 'hidden')
  await show(page, 2, 0.18)
  await expect.poll(async () => (await inspectCamera(page)).result?.expression.jaw).toBeGreaterThan(0.3)
  await expect(page.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  await expect.poll(async () => (await inspectCamera(page)).result?.motion.roll).toBeGreaterThan(0.11)
  const before = await page.locator('#lip-edge').getAttribute('d')
  await show(page, 5)
  await expect.poll(async () => (await inspectCamera(page)).result?.expression.smileLeft).toBeGreaterThan(0.8)
  await expect(page.locator('#lip-edge')).not.toHaveAttribute('d', before!)
  await show(page, 3)
  await expect(page.locator('#lid-left')).toHaveAttribute('visibility', 'visible')
  await expect(page.locator('#lid-right')).toHaveAttribute('visibility', 'visible')
  expect((await inspectCamera(page)).returnedImages).toBe(0)

  await show(page, 0)
  await button(page, 'Живое лицо').click()
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')
  await expect(page.locator('#features')).toHaveAttribute('display', 'none')
  const mask = await canvasPixels(page)
  expect(mask.centers).toEqual([255, 255, 255])
  expect(mask.opaque).toBeGreaterThan(20000)
  expect(mask.feather).toBeGreaterThan(5000)
  expect(mask.sourceBackground).toBe(0)
  expect(mask.unmasked).toBe(0)
  await expect(page.locator('main')).toHaveAttribute('data-frozen', 'false')
  const visibleText = () => page.locator('body').innerText()
  await expect.poll(visibleText).toMatch(/FPS/i)
  await expect.poll(visibleText).toMatch(/\d\s*мс/i)
  await page.keyboard.press('f')
  await expect(page.locator('main')).toHaveAttribute('data-obs', 'true')
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')
  expect(await visibleText()).not.toMatch(/FPS|мс/i)
  await page.keyboard.press('Escape')
  await expect.poll(visibleText).toMatch(/FPS/i)

  await show(page, -1)
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
  expect((await canvasPixels(page)).opaque).toBe(0)
  await expect(page.locator('#features')).toHaveAttribute('display', 'inline')
  await show(page, 1)
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')
  await show(page, 1, 0, true)
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'hidden', { timeout: 1200 })
  expect((await canvasPixels(page)).feather).toBe(0)
  await expect(button(page, 'Калибровать')).toBeDisabled()
  await show(page, 4, 0.12)
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')
  await button(page, 'Мимика').click()
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
  expect((await canvasPixels(page)).opaque).toBe(0)
  const after = await inspectCamera(page)
  expect(after.workers).toBe(1)
  expect(after.requests).toHaveLength(1)
  expect(after.returnedImages).toBeGreaterThan(0)
  expect(after.state).toBe('live')
  await button(page, 'Голос').click()
  await expect(page.locator('main')).toHaveAttribute('data-source', 'stopped')
  expect((await inspectCamera(page)).state).toBe('ended')
})

test('выдерживает минуту с активной камерой без внешних запросов и накопления очереди', async ({ page }) => {
  test.setTimeout(100000)
  await openCamera(page)
  await button(page, 'Живое лицо').click()
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')

  const start = await inspectCamera(page)
  const metrics = await page.evaluate(async () => {
    const begin = performance.now()
    const target = document.querySelector('#head')!
    const values = window as typeof window & { probe: { angle: number } }
    let changes = 0
    const observer = new MutationObserver(() => { changes++ })
    observer.observe(target, { attributes: true, attributeFilter: ['transform'] })
    // Интервал штатной фоновой задачи библиотеки составляет 60 с.
    while (performance.now() - begin < 62000) {
      values.probe.angle = Math.sin((performance.now() - begin) / 610) * 0.13
      await new Promise(requestAnimationFrame)
    }

    observer.disconnect()
    return { changes, seconds: (performance.now() - begin) / 1000 }
  })

  const finish = await inspectCamera(page)
  const fps = (finish.processed - start.processed) / metrics.seconds
  const drawRate = metrics.changes / metrics.seconds
  console.log('Обновлений позы/с', drawRate.toFixed(1), 'Расчётов/с', fps.toFixed(1))
  expect(fps).toBeGreaterThan(1)
  expect(fps).toBeLessThan(15.5)
  expect(drawRate).toBeGreaterThan(fps)
  expect(finish.requests).toHaveLength(1)
  expect(finish.workers).toBe(1)
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')
  await button(page, 'Выключить камеру').click()
  expect((await inspectCamera(page)).state).toBe('ended')
  expect((await canvasPixels(page)).opaque).toBe(0)
})
