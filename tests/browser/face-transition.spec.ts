import type { Page } from '@playwright/test'
import { btn, calibrate, connectOutput, desktopCamera, enable, expect, pair, test } from './connected'
import { show } from './synthetic-camera'

// Считаем положения головы в самом SVG, включая переходы между снимками.
async function observe(page: Page) {
  await page.locator('#head').evaluate(head => {
    const angles: number[] = []
    const record = () => {
      const angle = head.getAttribute('transform')?.match(/rotate\(([-.\d]+)/)?.[1]
      if (angle) angles.push(Math.abs(Number(angle)))
    }
    new MutationObserver(record).observe(head, { attributeFilter: ['transform'] })
    Object.assign(window, { angles })
  })
}

async function intermediate(page: Page) {
  return page.evaluate(() => {
    const { angles } = window as Window & typeof globalThis & { angles: number[] }
    return angles.splice(0)
  })
}

async function checkMotion(camera: Page, outputs: Page[]) {
  const head = (page: Page) => page.locator('#head')
  const tilted = /rotate\(-?(?:9|1\d)\./
  await show(camera, 2, .22)
  for (const page of outputs) {
    await expect(head(page)).toHaveAttribute('transform', tilted)
    await observe(page)
  }
  await show(camera, -1)
  for (const page of outputs) {
    await expect(head(page)).toHaveAttribute('transform', /rotate\(0\.00 /)
    await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
    const angles = await intermediate(page)
    expect(angles.filter(a => a > 1 && a < 8).length, 'Уход ' + angles).toBeGreaterThan(1)
  }
  await show(camera, 2, -.22)
  for (const page of outputs) {
    await expect(head(page)).toHaveAttribute('transform', tilted)
    const angles = await intermediate(page)
    expect(angles.filter(a => a > 1 && a < 8).length, 'Возврат ' + angles).toBeGreaterThan(1)
  }
}

test('камера ПК плавно отпускает наклон и подхватывает его после потери лица', async ({ page }) => {
  await desktopCamera(page)
  await page.goto('/')
  await btn(page, 'Мимика').click()
  await btn(page, 'Включить камеру').click()
  await calibrate(page)
  await checkMotion(page, [page])
})

test('телефон плавно возвращает голову с вырезами в студии и OBS', async ({ page, phone, obs }) => {
  test.setTimeout(60000)
  await page.goto('/')
  await btn(page, 'Живое лицо').click()
  await connectOutput(page, obs)
  await btn(page, 'Телефон').click()
  await pair(page, phone)
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
  await enable(phone)
  await calibrate(page)
  await expect(obs.locator('#inserts')).toHaveAttribute('visibility', 'visible')
  await checkMotion(phone, [page, obs])
  await expect(obs.locator('#inserts')).toHaveAttribute('visibility', 'visible')
})
