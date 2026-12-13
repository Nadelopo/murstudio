import type { Page } from '@playwright/test'
import { btn, expect, test } from './fixture'
import { cameraPair, enable, repeat } from './media'
import { inspectCamera, show } from '../browser/synthetic-camera'

async function neutral(obs: Page) {
  await expect(obs.locator('#lid-left')).toHaveAttribute('visibility', 'hidden')
  await expect(obs.locator('#lid-right')).toHaveAttribute('visibility', 'hidden')
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'none')
  await expect(obs.locator('#head')).toHaveAttribute('transform', 'translate(0.00 0.00) rotate(0.00 561 498)')
}

async function assertPrivacy(phone: Page, obs: Page) {
  expect((await inspectCamera(phone)).returnedImages).toBe(0)
  for (const page of [phone, obs]) {
    const stats = await page.evaluate(() => {
      const { connections, signalTypes, sent } = window.networkTest
      const poseKeys = ['x', 'y', 'roll', 'blinkLeft', 'blinkRight', 'smileLeft', 'smileRight', 'jaw'].sort()
      const valid = sent.every(raw => {
        if (raw === 'binary' || raw.length > 1024) return false
        const packet = JSON.parse(raw)
        const extra: Record<string, string[]> = {
          pose: ['capturedAt', 'pose'], wink: ['capturedAt'], lost: ['capturedAt'], idle: ['capturedAt'], ping: ['sentAt'],
          pong: ['sentAt', 'through'],
        }
        if (!Object.hasOwn(extra, packet.kind)) return false
        const keys = ['kind', 'v', 'session', 'seq', ...extra[packet.kind]].sort()
        if (keys.join(',') !== Object.keys(packet).sort().join(',') || packet.v !== 1 ||
            !/^[a-zA-Z0-9_-]{22}$/.test(packet.session) || !Number.isSafeInteger(packet.seq)) return false
        if (!Number.isFinite(packet.capturedAt ?? packet.sentAt)) return false
        if (packet.kind === 'pong' && !Number.isSafeInteger(packet.through)) return false
        if (packet.kind !== 'pose') return true
        return Object.keys(packet.pose).sort().join(',') === poseKeys.join(',') &&
          Object.values(packet.pose).every(value => Number.isFinite(value))
      })
      return {
        valid, activity: sent.length > 0, pose: sent.some(raw => raw.includes('"kind":"pose"')),
        media: connections.some(pc => pc.getTransceivers().length || pc.getSenders().length || pc.getReceivers().length),
        signal: signalTypes.every(t => ['viewer', 'join', 'resume', 'status', 'lease', 'signal', 'retry'].includes(t)),
      }
    })
    expect(stats).toEqual({ valid: true, activity: true, pose: page === phone, media: false, signal: true })
  }
  await expect(obs.locator('video, audio, input, button, .phrase, .qr')).toHaveCount(0)
  await expect(obs.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
}

test('управляет лицом через MediaPipe без панели при часах телефона +5 мин', async ({ open }) => {
  test.setTimeout(65000)
  const { panel, phone, obs } = await cameraPair(open, 300000)
  const files: string[] = []
  phone.on('response', r => { if (r.ok()) files.push(new URL(r.url()).pathname) })
  await panel.close()
  await enable(phone)
  const prepared = await inspectCamera(phone)
  expect(prepared.requests).toHaveLength(1)
  expect(prepared.requests[0]).toMatchObject({ audio: false, video: { facingMode: { ideal: 'user' } } })
  expect(files.includes('/models/face_landmarker.task') && files.some(path => path.endsWith('.wasm'))).toBe(true)
  expect(await phone.locator('video').evaluate((video: HTMLVideoElement) => video.muted && video.videoWidth > 0)).toBe(true)
  await btn(phone, 'Калибровать').click()
  await expect(phone.getByText('Откалибровано', { exact: true })).toBeVisible()

  await show(phone, 4)
  await expect(obs.locator('#lid-left')).toHaveAttribute('visibility', 'visible')
  await expect(obs.locator('#lid-right')).toHaveAttribute('visibility', 'hidden')
  await btn(phone, 'Зеркало').click()
  await expect(obs.locator('#lid-left')).toHaveAttribute('visibility', 'hidden')
  await expect(obs.locator('#lid-right')).toHaveAttribute('visibility', 'visible')
  await show(phone, 3)
  await expect(obs.locator('#lid-left')).toHaveAttribute('visibility', 'visible')
  await expect(obs.locator('#lid-right')).toHaveAttribute('visibility', 'visible')
  await show(phone, 2, 0.19)
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  await expect(obs.locator('#head')).toHaveAttribute('transform', /rotate\((?:[6-9]|1\d)\./)
  await show(phone, 5)
  await expect(obs.locator('#lip-edge')).toHaveAttribute('d', /^M-6\d -\d/)
  await assertPrivacy(phone, obs)
  await show(phone, -1)
  await expect(phone.getByText('Лицо не видно')).toBeVisible()
  await neutral(obs)
  await assertPrivacy(phone, obs)
  await show(phone, 2, 0.13)
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  await repeat(phone)
  await expect(phone.getByText('Кадр завис')).toBeVisible()
  await neutral(obs)
  await expect.poll(async () => (await inspectCamera(phone)).duplicates).toBeGreaterThan(1)
  await show(phone, 2, -0.17)
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  await btn(phone, 'Скрыть лицо').click()
  await neutral(obs)
  await expect(phone.locator('video')).toHaveCount(0)
  expect((await inspectCamera(phone)).state).toBe('ended')
  await enable(phone)
  await show(phone, 2)
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  await btn(phone, 'Стоп').click()
  await neutral(obs)
  expect((await inspectCamera(phone)).state).toBe('ended')
  await expect(phone.getByRole('status')).toHaveText('Нет подключения')
})

test('отказ, выбор входа, поворот, блокировка и ручной возврат при −5 мин', async ({ open }) => {
  test.setTimeout(65000)
  const { panel, phone, obs } = await cameraPair(open, -300000, 'Картошка')
  await panel.close()
  await phone.evaluate(() => { document.body.dataset.deny = 'true' })
  await btn(phone, 'Включить камеру').click()
  await expect(phone.getByRole('alert')).toContainText('Доступ к камере запрещён')
  expect((await inspectCamera(phone)).workers).toBe(0)
  await phone.evaluate(() => { delete document.body.dataset.deny })
  await enable(phone)
  await expect(phone.locator('select option')).toHaveCount(3)
  await phone.getByLabel('Камера', { exact: true }).selectOption('rear')
  await expect.poll(async () => (await inspectCamera(phone)).requests.length).toBe(2)
  expect((await inspectCamera(phone)).requests[1]).toMatchObject({ audio: false, video: { deviceId: { exact: 'rear' } } })
  await btn(phone, 'Калибровать').click()
  await expect(phone.getByText('Откалибровано', { exact: true })).toBeVisible()
  await phone.setViewportSize({ width: 844, height: 390 })
  await phone.evaluate(() => window.dispatchEvent(new Event('orientationchange')))
  await expect(phone.getByText('Откалибровано', { exact: true })).toHaveCount(0)
  await show(phone, 2, 0.1)
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  await obs.reload()
  await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'potato')
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 10000 })
  expect((await inspectCamera(phone)).state).toBe('live')
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline', { timeout: 10000 })
  expect((await inspectCamera(phone)).requests.length).toBe(2)
  await phone.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await neutral(obs)
  expect((await inspectCamera(phone)).state).toBe('ended')
  await phone.evaluate(() => {
    Reflect.deleteProperty(document, 'visibilityState')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(phone.getByRole('alert')).toContainText('Камера выключена')
  await expect(btn(phone, 'Включить камеру')).toBeVisible()
  expect((await inspectCamera(phone)).requests.length).toBe(2)
  await enable(phone)
  await show(phone, 4)
  await expect(obs.locator('#lid-left')).toHaveAttribute('visibility', 'visible')
  await assertPrivacy(phone, obs)
  await btn(phone, 'Стоп').click()
  await neutral(obs)
})
