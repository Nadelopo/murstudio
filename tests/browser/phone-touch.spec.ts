import { devices, type Page } from '@playwright/test'
import { mobile } from '../support/addresses'
import { testCamera } from '../web/media'
import { btn, connectOutput, expect, invitation, isolated, test, visit } from './connected'
import { inspectCamera } from './synthetic-camera'

async function controls(phone: Page, filename: string) {
  const stop = btn(phone, 'Стоп')
  await expect(stop).toBeVisible()
  await expect.poll(() => phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThan(2)
  await expect.poll(() => phone.evaluate(() => document.querySelector('.phone')!.scrollWidth - innerWidth)).toBeLessThan(2)
  await expect(stop).toBeInViewport({ ratio: .95 })
  await phone.screenshot({ path: test.info().outputPath(filename + '.png'), scale: 'css', animations: 'disabled' })
}

// Оба профиля работают в настольном Chromium. Проверяем сенсорное управление,
// размеры полезной области и поворот экрана, без имитации результатов Safari.
for (const name of ['Pixel 7', 'iPhone 13']) {
  test('Chromium, сенсорный профиль ' + name + ' — от QR до вырезов, поворота и остановки', async ({
    browser, page, obs,
  }) => {
    test.setTimeout(60000)
    const device = devices[name]
    const screen = await browser.newPage({
      ...device, baseURL: mobile, serviceWorkers: 'block', permissions: [], ignoreHTTPSErrors: true,
    })
    await isolated(screen, mobile, async phone => {
      await testCamera(phone)
      await page.goto('/')
      await btn(page, 'Живое лицо').click()
      await connectOutput(page, obs)
      await btn(page, 'Телефон').click()
      await visit(phone, await invitation(page))
      await expect(phone).toHaveTitle('Мурстудия · Мимика')
      await btn(phone, 'Подключиться').tap()
      await expect(phone.locator('.phrase')).toBeVisible()
      expect(await phone.locator('.phrase').textContent() === await page.locator('.phrase').textContent()).toBe(true)
      await btn(page, 'Подтвердить телефон').click()
      await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
      const inserts = obs.locator('#inserts')
      await expect(inserts).toHaveAttribute('visibility', 'hidden')
      await expect(btn(phone, 'Включить камеру')).toHaveAccessibleDescription(/вырезы глаз и рта в студию и OBS/)
      await expect(btn(phone, 'Только мимика')).toHaveAccessibleDescription(/менять камеру.*с ПК/)
      expect((await inspectCamera(phone)).requests).toHaveLength(0)
      await controls(phone, 'touch-consent')
      await btn(phone, 'Включить камеру').tap()
      await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible', { timeout: 24000 })
      await expect(inserts).toHaveAttribute('visibility', 'visible')
      await expect(btn(phone, 'Выключить камеру')).toBeVisible()
      await controls(phone, 'touch-portrait')

      const { width, height } = device.viewport
      await phone.setViewportSize({ width: height, height: width })
      const before = (await inspectCamera(phone)).processed
      await expect.poll(async () => (await inspectCamera(phone)).processed).toBeGreaterThan(before + 1)
      await expect(phone.getByText('Лицо в кадре', { exact: true })).toBeVisible()
      await expect(inserts).toHaveAttribute('visibility', 'visible')
      await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')
      await controls(phone, 'touch-landscape')
      await btn(phone, 'Стоп').tap()
      await expect(phone.getByRole('status')).toHaveText('Нет подключения')
      await expect(inserts).toHaveAttribute('visibility', 'hidden')
      await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
      await expect.poll(async () => (await inspectCamera(phone)).state).toBe('ended')
      expect((await inspectCamera(phone)).requests).toHaveLength(1)
    })
  })
}
