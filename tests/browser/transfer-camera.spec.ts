import type { Page } from '@playwright/test'
import { btn, expect, invitation, pair, test } from './connected'
import { inspectCamera, syntheticCamera } from './synthetic-camera'

async function takeOver(first: Page) {
  const second = await first.context().newPage()
  await syntheticCamera(second)
  await second.goto('/')
  await expect(second.locator('.pairing')).toContainText('Прежний QR')
  await expect(btn(first, 'Возобновить управление')).toBeVisible()
  await expect(first.locator('.qr canvas')).toHaveCount(0)
  expect((await inspectCamera(second)).requests).toHaveLength(0)
  return second
}

test('перехват управления останавливает локальную камеру ещё до подтверждения телефона в другой вкладке', async ({
  page, phone,
}) => {
  test.setTimeout(60000)
  await syntheticCamera(page)
  await page.goto('/')
  await btn(page, 'Мимика').click()
  await btn(page, 'Включить камеру').click()
  await expect(btn(page, 'Калибровать')).toBeEnabled({ timeout: 24000 })
  await btn(page, 'Телефон').click()
  const qr = await invitation(page)
  await expect(page.locator('main')).toHaveAttribute('data-streaming', 'false')
  expect((await inspectCamera(page)).state).toBe('live')

  const second = await takeOver(page)
  await expect.poll(async () => (await inspectCamera(page)).state).toBe('ended')
  await expect(page.locator('main')).toHaveAttribute('data-source', 'stopped')
  await pair(second, phone, qr)
  await expect(phone.getByRole('status')).toHaveText('В студии', { timeout: 16000 })
  expect((await inspectCamera(page)).requests).toHaveLength(1)
  expect((await inspectCamera(phone)).requests).toHaveLength(0)
  await btn(phone, 'Стоп').click()
  await expect(phone.getByRole('status')).toHaveText('Нет подключения')
})

test('запоздалое разрешение камеры в прежней вкладке освобождает дорожку до запуска трекера', async ({ page }) => {
  await syntheticCamera(page)
  await page.goto('/')
  await btn(page, 'Мимика').click()
  // Задерживаем ответ стандартного API, не меняя обработчики студии.
  await page.evaluate(() => {
    const media = navigator.mediaDevices
    const capture = media.getUserMedia.bind(media)
    Object.defineProperty(media, 'getUserMedia', {
      configurable: true,
      value: async (constraints: MediaStreamConstraints) => {
        await new Promise(resolve => window.addEventListener('grant-test-camera', resolve, { once: true }))
        return capture(constraints)
      },
    })
  })
  await btn(page, 'Включить камеру').click()
  await expect(page.locator('main')).toHaveAttribute('data-source', 'requesting')
  await btn(page, 'Телефон').click()
  await invitation(page)
  await expect(page.locator('main')).toHaveAttribute('data-source', 'requesting')
  const second = await takeOver(page)

  await page.evaluate(() => window.dispatchEvent(new Event('grant-test-camera')))
  await expect.poll(async () => (await inspectCamera(page)).state).toBe('ended')
  const capture = await inspectCamera(page)
  expect(capture.requests).toHaveLength(1)
  expect(capture.workers).toBe(0)
  await expect(page.locator('main')).toHaveAttribute('data-source', 'stopped')
  await btn(second, 'Отменить QR').click()
  await expect(btn(second, 'Подключить по QR')).toBeVisible()
})
