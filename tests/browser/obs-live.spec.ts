import type { Page } from '@playwright/test'
import { test, expect } from './fixture'
import { button, canvasPixels, inspectCamera, syntheticCamera } from './synthetic-camera'

// Этот сервер принудительно подменяет оба устройства, включая отдельный процесс.
async function open(page: Page, legacy = true) {
  if (legacy) {
    await page.addInitScript(() => localStorage.setItem('mur.legacy', 'true'))
  }
  const panel = page.waitForResponse(r => r.url().endsWith('/_mur/panel'))
  await page.goto('/')
  expect(await (await panel).headerValue('x-murstudio-inputs')).toBe('synthetic')
}

async function submit(page: Page, code = '549216') {
  const dialog = page.getByRole('dialog')
  const field = dialog.getByLabel('Код из терминала')
  await field.fill(code)
  await button(page, 'Включить вывод').click()
  await expect.poll(() => field.evaluateAll(nodes => nodes.map(n => (n as HTMLInputElement).value).join(''))).toBe('')
}

async function running(page: Page) {
  await expect(page.getByRole('dialog')).toBeHidden({ timeout: 35000 })
  await expect(page.locator('main')).toHaveAttribute('data-streaming', 'true')
}

async function fakeMic(page: Page, label = 'Тестовый микрофон') {
  await page.addInitScript(name => {
    Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
      configurable: true,
      value: async () => [{ label: name, kind: 'audioinput', deviceId: 'original-mic', groupId: 'audio' }],
    })
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      async value(constraints: MediaStreamConstraints) {
        if (constraints.video || !constraints.audio) throw new Error('Включён неверный вход')

        const sound = new AudioContext()
        const input = sound.createOscillator()
        const output = sound.createMediaStreamDestination()
        input.connect(output)
        input.start()
        await sound.resume()
        const mic = output.stream.getAudioTracks()[0]
        Object.defineProperty(mic, 'label', { value: name })
        Object.assign(window, { mic })
        return output.stream
      },
    })
  }, label)
}

function micState(page: Page) {
  return page.evaluate(() => (window as typeof window & { mic: MediaStreamTrack }).mic.readyState)
}

test('отказ приватной сцены не отдаёт захват старому /obs даже при отправке PIN с клавиатуры', async ({
  page, context,
}) => {
  const commands: string[] = []
  page.on('request', request => {
    if (request.url().endsWith('/_mur/command')) {
      commands.push(request.postDataJSON().action)
    }
  })
  await page.routeWebSocket('**/signal', socket => {
    socket.onMessage(() => socket.send(JSON.stringify({ type: 'error', code: 'capacity' })))
  })
  await fakeMic(page)
  await open(page, false)
  const viewer = await context.newPage()
  await viewer.goto('/obs')
  await button(page, 'Включить микрофон').click()
  await button(page, 'Вывод в OBS').click()
  await expect(page.getByRole('dialog')).toContainText('Слишком много подключений')
  const pin = page.getByLabel('Код из терминала')
  await pin.fill('549216')
  await expect(button(page, 'Включить вывод')).toBeDisabled()
  await pin.press('Enter')
  expect(commands).toEqual([])
  expect(await micState(page)).toBe('live')
  await expect(viewer.locator('#cat')).toBeHidden()
})

test('передача камеры по коду, калибровка, очистка повторов и остановка из новой панели', async ({ page, context }) => {
  test.setTimeout(80000)
  test.info().annotations.push({ type: 'expected-command-rejection' })
  await page.setViewportSize({ width: 1586, height: 992 })
  await syntheticCamera(page)
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
      configurable: true,
      value: async () => [{ label: 'Тестовая камера', kind: 'videoinput', deviceId: 'original-cam', groupId: 'usb' }],
    })
    Object.defineProperty(MediaStreamTrack.prototype, 'label', { get: () => 'Тестовая камера' })
  })
  await open(page)
  const viewer = await context.newPage()
  await viewer.goto('/obs')
  await page.bringToFront()
  await button(page, 'Живое лицо').click()
  await button(page, 'Выбрать персонажа').click()
  await button(page, 'Картошка').click()
  await button(page, 'Включить камеру').click()
  const main = page.locator('main')
  await expect(main).toHaveAttribute('data-source', 'camera', { timeout: 20000 })
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible', { timeout: 10000 })
  await button(page, 'Калибровать').click()
  await expect(page.locator('.performance')).toHaveText(/\d+ FPS\d+ мс640×480/)
  await expect(button(page, 'Выключить камеру')).toBeVisible()
  await page.mouse.move(1, 1)
  await page.screenshot({ path: test.info().outputPath('camera.png') })
  await button(page, 'Вывод в OBS').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Адрес для OBS')).toHaveValue(viewer.url())
  await expect(dialog.getByText('Подключено источников · 1')).toBeVisible()
  await expect(button(page, 'Включить вывод')).toBeDisabled()
  await page.screenshot({ path: test.info().outputPath('obs-output.png') })
  await submit(page, '000000')
  await expect(dialog.getByRole('alert')).toContainText('Проверьте код')
  expect((await inspectCamera(page)).state).toBe('live')
  await expect(viewer.locator('#cat')).toBeHidden()
  await submit(page)
  await running(page)
  expect((await inspectCamera(page)).state).toBe('ended')
  await expect(page.getByText('Нейтральное положение сохранено')).toBeVisible()
  await expect(page.getByLabel('Разрешение камеры')).toBeDisabled()
  await expect(viewer.locator('#cat')).toHaveAttribute('data-character', 'potato')
  const mask = viewer.locator('#inserts')
  await expect(mask).toHaveAttribute('visibility', 'visible', { timeout: 10000 })
  const values = await canvasPixels(viewer)
  expect(values.centers).toEqual([255, 255, 255])
  expect(values.sourceBackground).toBe(0)
  expect(values.unmasked).toBe(0)
  await expect(main).toHaveAttribute('data-frozen', 'true', { timeout: 8500 })
  await expect(mask).toHaveAttribute('visibility', 'hidden')
  expect((await canvasPixels(viewer)).opaque).toBe(0)
  await expect(mask).toHaveAttribute('visibility', 'visible')

  await button(page, 'Мимика').click()
  await expect(main).toHaveAttribute('data-mode', 'avatar')
  await expect(mask).toHaveAttribute('visibility', 'hidden')
  await button(page, 'Сбросить настройки').click()
  await expect(page.getByText('Смотрите прямо, расслабьте лицо')).toBeVisible()
  await button(page, 'Калибровать').click()
  await expect(page.getByText('Нейтральное положение сохранено')).toBeVisible()
  await button(page, 'Живое лицо').click()
  await expect(mask).toHaveAttribute('visibility', 'visible')
  await page.goto('/mark.svg')
  await expect(viewer.locator('#cat')).toBeVisible()
  await open(page)
  await running(page)
  await expect(main).toHaveAttribute('data-source', 'camera')
  await expect(main).toHaveAttribute('data-mode', 'cutout')
  expect((await inspectCamera(page)).requests).toEqual([])
  await button(page, 'Выключить камеру').click()
  await expect(viewer.locator('#cat')).toBeHidden()
  await expect(viewer.locator('#eye-left')).toBeHidden()
  await expect(main).toHaveAttribute('data-streaming', 'false')
  await expect(main).toHaveAttribute('data-source', 'stopped')
  await expect(button(page, 'Включить камеру')).toBeEnabled()
})

test('фоновый голос работает без панели, новый тип входа требует ручного запуска', async ({ page, context }) => {
  test.setTimeout(50000)
  await fakeMic(page)
  await open(page)
  const viewer = await context.newPage()
  await viewer.goto('/obs')
  await button(page, 'Включить микрофон').click()
  await expect(button(page, 'Выключить микрофон')).toBeVisible()
  await button(page, 'Вывод в OBS').click()
  await submit(page)
  await running(page)
  expect(await micState(page)).toBe('ended')
  await expect(page.getByRole('meter')).not.toHaveAttribute('aria-valuenow', '0')
  await expect(viewer.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  await page.goto('/mark.svg')
  const eye = viewer.locator('#eye-left')
  await viewer.waitForFunction(() => document.getElementById('eye-left')?.getAttribute('visibility') === 'hidden',
    undefined, { timeout: 8000, polling: 25 })
  await expect(eye).toHaveAttribute('visibility', 'visible')
  await open(page)
  await running(page)
  await expect(button(page, 'Выключить микрофон')).toBeEnabled()
  await button(page, 'Мимика').click()
  await expect(page.locator('main')).toHaveAttribute('data-source', 'stopped')
  await expect(button(page, 'Включить камеру')).toBeEnabled()
  await expect(viewer.locator('#cat')).toBeHidden()
})

test('без подписчиков фон сам завершается, новая вкладка остаётся в демо', async ({ page }) => {
  test.setTimeout(50000)
  await fakeMic(page)
  await open(page)
  await button(page, 'Включить микрофон').click()
  await expect(button(page, 'Выключить микрофон')).toBeVisible()
  await button(page, 'Вывод в OBS').click()
  await submit(page)
  await running(page)
  await page.goto('/mark.svg')
  // 1,25 с только на тестовом сервере, ещё 1,25 с на освобождение процесса.
  await page.waitForTimeout(2500)
  await open(page)
  await button(page, 'Вывод в OBS').click()
  await expect(button(page, 'Включить вывод')).toBeEnabled()
  await expect(page.locator('main')).toHaveAttribute('data-source', 'demo')
  await expect(page.locator('main')).toHaveAttribute('data-streaming', 'false')
})

test('при потере выбранного устройства фон не захватывает другое по умолчанию', async ({ page }) => {
  test.setTimeout(50000)
  test.info().annotations.push({ type: 'expected-command-rejection' })
  await fakeMic(page, 'Пропавший микрофон')
  await open(page)
  await button(page, 'Включить микрофон').click()
  await expect(button(page, 'Выключить микрофон')).toBeVisible()
  await button(page, 'Вывод в OBS').click()
  await submit(page)
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('однозначно определить', { timeout: 30000 })
  expect(await micState(page)).toBe('ended')
  await expect(page.locator('main')).toHaveAttribute('data-streaming', 'false')
  await expect(page.locator('main')).toHaveAttribute('data-source', 'stopped')
  await button(page, 'Повторить выбор устройства').click()
  await expect(button(page, 'Включить микрофон')).toBeFocused()
  await button(page, 'Демо').click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await open(page)
  await button(page, 'Вывод в OBS').click()
  await expect(button(page, 'Включить вывод')).toBeEnabled()
  await expect(page.locator('[role="alert"]')).toHaveCount(0)
})
