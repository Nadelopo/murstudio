import type { Page } from '@playwright/test'
import { cameraMessage } from '../../web/shared/phoneControls'
import { btn, calibrate, connectOutput, enable, expect, pair, test } from './connected'
import { inspectCamera } from './synthetic-camera'

// Идентификаторы сессий остаются в браузере. В тест возвращаются только
// счётчик запуска камеры и признаки прохождения/нарушения протокола.
type Probe = typeof window & {
  controls: {
    capture: number
    violation: boolean
    request?: string
    delivered: boolean
  }
}

async function observe(output: Page, role: 'studio' | 'obs') {
  await output.addInitScript(role => {
    const controls: Probe['controls'] = { capture: 0, violation: false, delivered: false }
    Object.assign(window, { controls })
    let wait = 0
    const watched = new WeakSet<RTCDataChannel>()
    RTCDataChannel.prototype.send = new Proxy(RTCDataChannel.prototype.send, {
      apply(send, channel: RTCDataChannel, args) {
        if (channel.label === 'mur-v1') {
          if (!watched.has(channel)) {
            watched.add(channel)
            channel.addEventListener('message', ({ data }) => {
              const { control, kind, seq } = JSON.parse(data)
              if (kind === 'pong' && wait && seq === wait) controls.delivered = true
              if (!control) return
              if (control.kind !== (role === 'studio' ? 'camera' : 'layout') ||
                  /deviceId|groupId|Фронтальная|Задняя|Микрофон/.test(data)) {
                controls.violation = true
              }
              if (control.kind === 'camera') controls.capture = control.value.capture
            })
          }
          const ping = JSON.parse(args[0])
          if (controls.request && ping.kind === 'ping' && ping.generation) {
            const packet = JSON.parse(controls.request)
            controls.request = undefined
            packet.session = ping.session
            packet.generation = ping.generation
            // Канал упорядочен. Ответ на следующий ping подтверждает,
            // что команда уже дошла до телефона, даже если он её отклонил.
            wait = ping.seq
            Reflect.apply(send, channel, [JSON.stringify(packet)])
          }
        }
        return Reflect.apply(send, channel, args)
      },
    })
  }, role)
}

function capture(panel: Page) {
  return panel.evaluate(() => (window as Probe).controls.capture)
}

async function requestStop(output: Page, capture: number) {
  const command = cameraMessage('x'.repeat(22), 1, { kind: 'stopCamera', capture })
  if (!command) throw new Error('Неверная команда теста')
  await output.evaluate(command => {
    const { controls } = window as Probe
    controls.delivered = false
    controls.request = command
  }, command)
  await expect.poll(() => output.evaluate(() => (window as Probe).controls.delivered)).toBe(true)
}

test('остановка доступна только панели и только для текущего запуска камеры', async ({ page, phone, obs }) => {
  test.setTimeout(80000)
  let exposed = false
  for (const browser of [phone, page, obs]) {
    browser.on('websocket', socket => {
      socket.on('framesent', ({ payload }) => {
        // Сигнализация не должна получить ни бинарный кадр, ни команды
        // камеры, ни положение лица. В отчёт не выводим содержимое пакета.
        if (typeof payload !== 'string' || /"(control|deviceId|groupId|pose|capturedAt)"\s*:/.test(payload)) {
          exposed = true
        }
      })
    })
  }
  await observe(page, 'studio')
  await observe(obs, 'obs')
  await page.goto('/')
  await btn(page, 'Живое лицо').click()
  await connectOutput(page, obs)
  await btn(page, 'Телефон').click()
  await pair(page, phone)
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
  await enable(phone)
  await expect.poll(() => capture(page)).toBeGreaterThan(0)
  const first = await capture(page)
  await expect(obs.locator('#inserts')).toHaveAttribute('visibility', 'visible')
  await requestStop(obs, first)
  expect((await inspectCamera(phone)).state).toBe('live')
  await btn(phone, 'Выключить камеру').click()
  await expect(btn(phone, 'Включить камеру')).toBeEnabled()
  await enable(phone)
  await expect.poll(() => capture(page)).toBeGreaterThan(first)
  await requestStop(page, first)
  expect((await inspectCamera(phone)).state).toBe('live')
  await requestStop(page, await capture(page))
  await expect.poll(async () => (await inspectCamera(phone)).state).toBe('ended')
  for (const output of [page, obs]) {
    await expect(output.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
    expect(await output.evaluate(() => (window as Probe).controls.violation)).toBe(false)
  }
  expect((await inspectCamera(phone)).requests).toHaveLength(2)
  expect(exposed).toBe(false)
})

test('камеру и разрешение выбирают на ПК, повторный запуск захвата сохраняет ограничение мимикой', async ({
  page, phone,
}) => {
  test.setTimeout(90000)
  await page.goto('/')
  await btn(page, 'Живое лицо').click()
  await btn(page, 'Телефон').click()
  await pair(page, phone)
  await expect(phone.getByRole('status')).toHaveText('В студии', { timeout: 16000 })
  await enable(phone, 'Только мимика')
  await calibrate(page)
  const camera = page.getByRole('combobox', { name: 'Камера телефона', exact: true })
  const resolution = page.getByRole('combobox', { name: 'Разрешение камеры телефона', exact: true })
  await camera.selectOption('1')
  await expect.poll(async () => (await inspectCamera(phone)).requests.length).toBe(2)
  await expect(btn(page, 'Калибровать')).toBeEnabled({ timeout: 24000 })
  await expect(page.locator('.calibration')).toContainText('Смотрите прямо')
  await resolution.selectOption('1280x720')
  await expect.poll(async () => (await inspectCamera(phone)).requests.length).toBe(3)
  await calibrate(page)
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
  const result = await inspectCamera(phone)
  expect(result.requests[1]).toMatchObject({ audio: false, video: { deviceId: { exact: 'rear' } } })
  expect(result.requests[2]).toMatchObject({
    audio: false, video: { deviceId: { exact: 'rear' }, width: { ideal: 1280 }, height: { ideal: 720 } },
  })
  expect(result.returnedImages).toBe(0)
  expect(result.state).toBe('live')
  await btn(phone, 'Стоп').click()
  await expect.poll(async () => (await inspectCamera(phone)).state).toBe('ended')
})

test('отмена на ПК во время запроса разрешения останавливает и запоздалый трек', async ({ page, phone }) => {
  await page.goto('/')
  await btn(page, 'Мимика').click()
  await btn(page, 'Телефон').click()
  await pair(page, phone)
  await expect(btn(page, 'Подмигнуть')).toBeEnabled({ timeout: 16000 })

  await phone.evaluate(() => {
    const media = navigator.mediaDevices
    const original = media.getUserMedia.bind(media)
    const pending = new Promise<void>(resolve => {
      window.addEventListener('grant-test-camera', () => resolve(), { once: true })
    })
    Object.defineProperty(media, 'getUserMedia', {
      value: async (constraints: MediaStreamConstraints) => {
        await pending
        return original(constraints)
      },
    })
  })
  await btn(phone, 'Включить камеру').click()
  await btn(page, 'Отменить включение').click()
  await expect(btn(phone, 'Включить камеру')).toBeEnabled()
  await phone.evaluate(() => window.dispatchEvent(new Event('grant-test-camera')))
  await expect.poll(async () => (await inspectCamera(phone)).state).toBe('ended')
  expect((await inspectCamera(phone)).workers).toBe(0)
  await expect(btn(page, 'Калибровать')).toBeDisabled()
  await enable(phone)
  await calibrate(page)
  expect((await inspectCamera(phone)).requests).toHaveLength(2)
  await btn(phone, 'Стоп').click()
})

test('команда выбора объектива не открывает другую камеру после смены порядка устройств', async ({ page, phone }) => {
  test.setTimeout(80000)
  await page.goto('/')
  await btn(page, 'Мимика').click()
  await btn(page, 'Телефон').click()
  await pair(page, phone)
  await enable(phone)
  const camera = page.getByRole('combobox', { name: 'Камера телефона', exact: true })
  await expect(camera).toHaveValue('0')
  await page.evaluate(() => {
    RTCDataChannel.prototype.send = new Proxy(RTCDataChannel.prototype.send, {
      apply(send, channel, args) {
        if (typeof args[0] === 'string' && JSON.parse(args[0]).control?.kind === 'device') {
          window.addEventListener('release-device-request', () => Reflect.apply(send, channel, args), { once: true })
          RTCDataChannel.prototype.send = send
          document.body.dataset.held = 'yes'
          return
        }
        return Reflect.apply(send, channel, args)
      },
    })
  })
  await camera.selectOption('1')
  await expect(page.locator('body')).toHaveAttribute('data-held', 'yes')
  await phone.evaluate(async () => {
    const media = navigator.mediaDevices
    const changed = (await media.enumerateDevices()).reverse()
    Object.defineProperty(media, 'enumerateDevices', { value: async () => changed })
    media.dispatchEvent(new Event('devicechange'))
  })
  await expect(camera).toHaveValue('1')
  await page.evaluate(() => window.dispatchEvent(new Event('release-device-request')))
  // Следующая команда идёт в том же упорядоченном канале.
  await calibrate(page)
  expect((await inspectCamera(phone)).requests).toHaveLength(1)
  await camera.selectOption('0')
  await expect.poll(async () => (await inspectCamera(phone)).requests.length).toBe(2)
  expect((await inspectCamera(phone)).requests[1].video).toMatchObject({ deviceId: { exact: 'rear' } })
  await btn(phone, 'Стоп').click()
})
