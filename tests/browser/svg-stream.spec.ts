import type { Page } from '@playwright/test'
import { btn, calibrate, connectOutput, desktopCamera, enable, expect, pair, test } from './connected'
import { canvasPixels, expression, inspectCamera, show } from './synthetic-camera'
import { loadArt } from './art'
import { command, drawing, part, snapshot } from './svg-face'

type Audit = {
  short: number
  extended: number
  binary: number
  invalid: number
  hold: boolean
  pause: boolean
}
type Receiver = typeof window & { audit: Audit }

async function watchPhone(phone: Page) {
  await phone.addInitScript(() => {
    const audit: Audit = { short: 0, extended: 0, binary: 0, invalid: 0, hold: false, pause: false }
    Object.assign(window, { audit })
    const stamps = new Map<string, number>()
    RTCDataChannel.prototype.send = new Proxy(RTCDataChannel.prototype.send, {
      apply(send, channel, args) {
        const [raw] = args
        if (typeof raw === 'string') {
          const message = JSON.parse(raw)
          if (message.kind === 'pose') {
            if (audit.pause) return
            const values = Object.values(message.pose)
            if (values.every(Number.isFinite) && message.v === 2 && values.length === 12) {
              audit.extended++
            } else if (values.every(Number.isFinite) && message.v === 1 && values.length === 8) {
              audit.short++
            } else {
              audit.invalid++
            }
            stamps.set(message.session + message.seq, message.capturedAt)
            stamps.delete(message.session + (message.seq - 24))
          }
        } else if (raw instanceof ArrayBuffer) {
          if (audit.hold || audit.pause) return
          const session = String.fromCharCode(...new Uint8Array(raw, 2, 22))
          const packet = new DataView(raw)
          if (channel.label !== 'mur-webp-v1' || stamps.get(session + packet.getFloat64(32, true)) !== packet.getFloat64(40, true)) {
            audit.invalid++
          }
          audit.binary++
        }
        return Reflect.apply(send, channel, args)
      },
    })
  })
}

const audit = (phone: Page) => phone.evaluate(() => (window as Receiver).audit)
const hero = (page: Page) => page.locator('#cat')
const author = (page: Page, role: string) => part(hero(page), role)

async function setup(page: Page, withRule = true) {
  const editor = await loadArt(page, drawing())
  if (withRule) {
    await command(editor, 'Реакции').click()
    const dialog = page.getByRole('dialog', { name: 'Реакции', exact: true })
    await dialog.locator('input[type=file]').setInputFiles('docs/examples/ears-wink.json')
    await expect(dialog.getByLabel('Событие', { exact: true })).toHaveValue('wink')
    await command(dialog, 'В черновик').click()
  }
  await command(editor, 'Применить').click()
  await expect(editor).toHaveCount(0)
  await expect(author(page, 'eye-left')).toHaveCount(1)
}

async function pupils(page: Page, sign: -1 | 1) {
  await expect.poll(async () => {
    const transform = await author(page, 'pupil-left').getAttribute('transform')
    return sign * Number(transform?.match(/translate\(([^ ]+)/)?.[1] ?? 0)
  }, { timeout: 9000 }).toBeGreaterThan(3)
}

async function covered(page: Page) {
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible', { timeout: 15000 })
  await expect.poll(async () => (await canvasPixels(page)).opaque).toBeGreaterThan(500)
  for (const role of ['eye-left', 'eye-right', 'pupil-left', 'lid-left', 'mouth', 'mouth-open']) {
    await expect(author(page, role)).toBeHidden()
  }
  await expect(author(page, 'brow-left')).toBeVisible()
}

async function revealed(page: Page) {
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
  await expect.poll(async () => (await canvasPixels(page)).opaque).toBe(0)
  await expect(author(page, 'mouth-open')).toBeVisible()
  await expect(author(page, 'eye-right')).toBeVisible()
}

test('ПК → телефон → ПК, числовая поза, локальная модель, калибровка и сохранение подключения', async ({
  page, phone, obs,
}) => {
  test.setTimeout(110000)
  await desktopCamera(page)
  await watchPhone(phone)
  await page.goto('/')
  await btn(page, 'Мимика').click()
  const url = await connectOutput(page, obs)
  await setup(page)
  await btn(page, 'Включить камеру').click()
  await calibrate(page)
  await expression(page, -12)
  await pupils(page, 1)
  await expression(page, 12)
  await pupils(page, -1)
  await expression(page, 0, 287)
  await expect(author(page, 'brow-left')).toHaveAttribute('transform', /translate\(0 -/)
  await show(page, 2, .15)
  await expect(author(page, 'mouth-open')).toBeVisible()
  await expect(author(page, 'head')).toHaveAttribute('transform', /rotate\(/)
  await btn(page, 'Живое лицо').click()
  await covered(page)
  await btn(page, 'Мимика').click()
  await revealed(page)
  await btn(page, 'Телефон').click()
  await pair(page, phone)
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
  expect((await inspectCamera(page)).state).toBe('ended')
  await enable(phone, 'Только мимика')
  await calibrate(page)
  await expect.poll(async () => (await audit(phone)).extended).toBeGreaterThan(6)
  await expression(phone, -12)
  await pupils(page, 1)
  await pupils(obs, 1)
  await page.getByLabel('Зеркально').uncheck()
  await pupils(page, -1)
  await pupils(obs, -1)
  await expression(phone, 0, 287)
  await expect(author(obs, 'brow-right')).toHaveAttribute('transform', /translate\(0 -/)
  await show(phone, 2)
  await btn(page, 'Живое лицо').click()
  await revealed(page)
  await revealed(obs)
  expect((await inspectCamera(phone)).returnedImages).toBe(0)
  expect(await audit(phone)).toMatchObject({ binary: 0, invalid: 0 })
  await btn(page, 'Мимика').click()
  const editor = await loadArt(page, drawing('face-simple'))
  await expect(author(obs, 'head')).toHaveCount(1)
  await command(editor, 'Применить').click()
  await expect(author(obs, 'head')).toHaveCount(0)
  const prior = (await audit(phone)).short
  await expect.poll(async () => (await audit(phone)).short).toBeGreaterThan(prior + 4)
  await expect(author(obs, 'mouth-open')).toBeVisible()
  expect((await inspectCamera(phone)).requests).toHaveLength(1)
  expect(await audit(phone)).toMatchObject({ binary: 0, invalid: 0 })
  await setup(page, false)
  const old = (await audit(phone)).extended
  await expect.poll(async () => (await audit(phone)).extended).toBeGreaterThan(old + 5)
  await btn(page, 'Компьютер').click()
  await btn(page, 'Включить камеру').click()
  await expect.poll(async () => (await inspectCamera(phone)).state).toBe('ended')
  await expect(page.locator('main')).toHaveAttribute('data-source', 'camera', { timeout: 20000 })
  await show(page, 0)
  await calibrate(page)
  await btn(page, 'Вывод в OBS').click()
  expect(await page.getByLabel('Адрес для OBS').inputValue() === url).toBe(true)
  await page.getByLabel('Код из терминала').fill('549216')
  const [started] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/_mur/command') &&
      response.request().postDataJSON()?.action === 'start'),
    btn(page, 'Включить вывод').click(),
  ])
  expect(await started.json(), 'Команда запуска фоновой камеры').toEqual({})
  expect(started.ok()).toBe(true)
  await expect(page.locator('main')).toHaveAttribute('data-streaming', 'true', { timeout: 30000 })
  await expect(author(obs, 'mouth-open')).toBeVisible({ timeout: 15000 })
  await page.close()
  await obs.reload()
  await expect(author(obs, 'mouth-open')).toBeVisible({ timeout: 15000 })
  await expect(author(obs, 'head')).toHaveAttribute('transform', /rotate\(/)
})

test('одно подмигивание вращает уши, потеря вырезов, скрытие лица и стоп после закрытия панели', async ({
  page, obs, phone,
}) => {
  test.setTimeout(85000)
  await watchPhone(phone)
  await page.goto('/')
  await btn(page, 'Мимика').click()
  await connectOutput(page, obs)
  await setup(page)
  await btn(page, 'Телефон').click()
  await pair(page, phone)
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
  await enable(phone)
  await calibrate(page)
  const ears = obs.locator('[data-layer=ears]')
  await ears.evaluate(node => {
    const marks = document.body.dataset
    marks.turns = '0'
    new MutationObserver(records => {
      for (const r of records) {
        if (r.oldValue === null) marks.turns = String(Number(marks.turns) + 1)
      }
    }).observe(node, { attributeFilter: ['transform'], attributeOldValue: true })
  })
  await show(phone, 4)
  await expect(author(obs, 'lid-left')).toBeVisible()
  await expect(author(obs, 'eye-right')).toBeVisible()
  await expect(obs.locator('body')).toHaveAttribute('data-turns', '1')
  await expect.poll(() => ears.getAttribute('transform')).toBeNull()
  await expect(author(obs, 'lid-left')).toBeVisible()
  await snapshot(obs, 'svg-obs-wink')
  await show(phone, 2, .15)
  await revealed(obs)
  expect(await audit(phone)).toMatchObject({ binary: 0, invalid: 0 })
  await btn(page, 'Живое лицо').click()
  await covered(page)
  await covered(obs)
  await snapshot(obs, 'svg-obs-live')
  await expect.poll(async () => (await audit(phone)).binary).toBeGreaterThan(4)
  await phone.evaluate(() => { (window as Receiver).audit.hold = true })
  await revealed(obs)
  await revealed(page)
  await expect(obs.locator('body')).toHaveAttribute('data-turns', '1')
  await phone.evaluate(() => { (window as Receiver).audit.hold = false })
  await covered(obs)
  await page.close()
  await obs.reload()
  await covered(obs)
  await btn(phone, 'Скрыть лицо').click()
  await expect(phone.getByText('Передача только мимики', { exact: true })).toBeVisible()
  await revealed(obs)
  const before = await audit(phone)
  expect(before.invalid).toBe(0)
  await expect.poll(async () => (await audit(phone)).extended).toBeGreaterThan(before.extended + 5)
  expect((await audit(phone)).binary).toBe(before.binary)
  expect(await phone.locator('[data-art], [data-face-role]')).toHaveCount(0)
  await phone.evaluate(() => { (window as Receiver).audit.pause = true })
  await expect(author(obs, 'mouth-open')).toBeHidden({ timeout: 1000 })
  await expect.poll(() => author(obs, 'head').getAttribute('transform')).toBeNull()
  await phone.evaluate(() => { (window as Receiver).audit.pause = false })
  await revealed(obs)
  await btn(phone, 'Стоп').click()
  await expect(phone.getByRole('status')).toHaveText('Нет подключения')
  await expect(author(obs, 'mouth-open')).toBeHidden()
  await expect(author(obs, 'eye-left')).toBeVisible()
  expect((await inspectCamera(phone)).state).toBe('ended')
})

test('голос с тестового микрофона управляет раскрытием рта, веки моргают парой', async ({ page }) => {
  test.setTimeout(35000)
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      async value(constraints: MediaStreamConstraints) {
        if (constraints.video || !constraints.audio) throw new Error('Ожидался только звук')

        const sound = new AudioContext()
        const input = sound.createOscillator()
        const gain = sound.createGain()
        const output = sound.createMediaStreamDestination()
        gain.gain.value = 0
        input.connect(gain).connect(output)
        input.start()
        await sound.resume()
        window.addEventListener('gain', event => { gain.gain.value = Number((event as CustomEvent).detail) })
        return output.stream
      },
    })
  })
  await page.goto('/')
  await setup(page)
  await btn(page, 'Включить микрофон').click()
  await expect(page.locator('main')).toHaveAttribute('data-source', 'microphone')
  await expect(author(page, 'mouth-open')).toBeHidden()
  await page.evaluate(() => {
    const left = document.querySelector('[data-face-role=lid-left]')!
    const right = document.querySelector('[data-face-role=lid-right]')!
    new MutationObserver(() => {
      if (left.getAttribute('visibility') === 'visible' && right.getAttribute('visibility') === 'visible') {
        document.body.dataset.blinked = 'yes'
      }
    }).observe(left, { attributeFilter: ['visibility'] })
    window.dispatchEvent(new CustomEvent('gain', { detail: .15 }))
  })
  await expect(author(page, 'mouth-open')).toBeVisible()
  await expect(page.locator('body')).toHaveAttribute('data-blinked', 'yes', { timeout: 13000 })
  expect(await page.locator('[data-layer=ears]').getAttribute('transform')).toBeNull()
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('gain', { detail: 0 })))
  await expect(author(page, 'mouth-open')).toBeHidden()
})
