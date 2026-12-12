import { inspectCamera } from '../browser/synthetic-camera'
import { btn, expect, test } from './fixture'
import { cameraPair, enable } from './media'

test('первый запуск мимики выдерживает загрузку WASM дольше 20 секунд', async ({ open }) => {
  test.setTimeout(60_000)
  const { phone, panel } = await cameraPair(open)
  await panel.close()
  let delayed = false
  await phone.context().route('**/*.wasm', async route => {
    delayed = true
    await new Promise(resolve => setTimeout(resolve, 21_000))
    await route.continue()
  })

  await btn(phone, 'Включить камеру').click()
  await expect(btn(phone, 'Калибровать')).toBeEnabled({ timeout: 36_000 })
  expect(delayed).toBe(true)
  expect((await inspectCamera(phone)).requests).toHaveLength(1)
  await btn(phone, 'Стоп').click()
  expect((await inspectCamera(phone)).state).toBe('ended')
})

test('отмена и ошибка загрузки модели освобождают камеру и допускают повторный запуск', async ({ open }) => {
  const { phone } = await cameraPair(open)
  const model = '**/models/face_landmarker.task'
  const context = phone.context()
  await context.route(model, async route => {
    await btn(phone, 'Отменить включение').click()
    await route.abort()
  }, { times: 1 })
  await btn(phone, 'Включить камеру').click()
  await expect.poll(async () => (await inspectCamera(phone)).state).toBe('ended')
  await expect(phone.getByRole('alert')).toHaveCount(0)

  await context.route(model, route => route.fulfill({ status: 503, body: '' }), { times: 1 })
  await btn(phone, 'Включить камеру').click()
  await expect(phone.getByRole('alert')).toContainText('Не удалось загрузить')
  expect((await inspectCamera(phone)).state).toBe('ended')
  await enable(phone)
  await btn(phone, 'Стоп').click()
})
