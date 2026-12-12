import { inspectCamera, show } from '../browser/synthetic-camera'
import { btn, expect, setup, test } from './fixture'
import { cameraPair, enable } from './media'

test('выбор персонажа не продлевает захват без получателя', async ({ open }) => {
  test.setTimeout(45000)
  const { panel, phone, obs } = await cameraPair(open)
  await enable(phone)
  await obs.close()
  await expect(phone.getByRole('status')).toHaveText('Ждём OBS')
  expect((await inspectCamera(phone)).state).toBe('live')
  const start = performance.now()
  // Меняем настройки через 3 с. Повторный pair(null) не должен сдвинуть остановку.
  await phone.evaluate(() => new Promise(resolve => setTimeout(resolve, 3000)))
  await btn(panel, 'Панда').click()
  await expect(btn(panel, 'Панда')).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => (await inspectCamera(phone)).state, {
    timeout: 6600, intervals: [150, 200],
  }).toBe('ended')
  expect(performance.now() - start).toBeLessThan(10300)
  await expect(phone.locator('video')).toHaveCount(0)
})

test('явный отзыв действующей ссылки выключает локальный поток сразу', async ({ open }) => {
  const { panel, phone, obs } = await cameraPair(open)
  await enable(phone)
  await show(phone, 3)
  await expect(obs.locator('#lid-left')).toHaveAttribute('visibility', 'visible')
  await btn(panel, 'Отозвать ссылку').click()
  await panel.getByRole('dialog').getByRole('button', { name: 'Отозвать' }).click()
  await expect(phone.getByRole('status')).toHaveText('Ждём OBS')
  await expect.poll(async () => (await inspectCamera(phone)).state, { timeout: 1500 }).toBe('ended')
  await expect(obs.locator('#lid-left')).toHaveAttribute('visibility', 'hidden')
  await expect(obs.locator('#lid-right')).toHaveAttribute('visibility', 'hidden')
})

test('сворачивание отменяет тестовое подмигивание и без захвата камеры', async ({ open }) => {
  const { phone, obs } = await setup(open)
  await btn(phone, 'Подмигнуть').click()
  await phone.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(await phone.evaluate(() => window.networkTest.sent.some(text => JSON.parse(text).kind === 'lost'))).toBe(true)
  await expect(obs.locator('#lid-left')).toHaveAttribute('visibility', 'hidden')
  expect(await phone.evaluate(() => window.networkTest.inputCalls)).toBe(0)
})
