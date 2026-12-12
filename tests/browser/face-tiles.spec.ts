import type { Page } from '@playwright/test'
import { btn, connectOutput, expect, pair, test } from './connected'
import { canvasPixels, inspectCamera, show } from './synthetic-camera'
import { markTracker } from './marks'
import { loadArt, value } from './art'
import { enable, repeat } from '../web/media'

type Wire = typeof window & {
  audit: {
    count: number
    poses: number
    streak: number
    invalid: number
    bytes: number
    sample?: ArrayBuffer
    peers: RTCPeerConnection[]
    hold: boolean
  }
}

const allow = 'Показать глаза и рот в эфире'
const inserts = (obs: Page) => obs.locator('#inserts')

async function connect(page: Page, phone: Page, obs: Page, cutout = true) {
  await phone.addInitScript(() => {
    const audit: Wire['audit'] = { count: 0, poses: 0, streak: 0, invalid: 0, bytes: 0, peers: [], hold: false }
    Object.assign(window, { audit })
    window.RTCPeerConnection = class extends window.RTCPeerConnection {
      constructor(config?: RTCConfiguration) {
        super(config)
        audit.peers.push(this)
      }
    }
    const stamps = new Map<number, string>()
    RTCDataChannel.prototype.send = new Proxy(RTCDataChannel.prototype.send, {
      apply(send, channel: RTCDataChannel, args) {
        const [packet] = args
        if (typeof packet === 'string') {
          const value = JSON.parse(packet)
          if (value.kind === 'lost') {
            audit.streak = 0
          }
          if (value.kind === 'pose') {
            audit.poses++
            audit.streak++
            stamps.set(value.seq, [value.session, value.generation, value.capturedAt].join('/'))
            stamps.delete(value.seq - 24)
            if (Object.keys(value.pose).length !== 8 || packet.length > 1024) {
              audit.invalid++
            }
          }
        } else if (packet instanceof ArrayBuffer) {
          const data = new DataView(packet)
          const session = String.fromCharCode(...new Uint8Array(packet, 2, 22))
          const key = [session, data.getFloat64(24, true), data.getFloat64(40, true)].join('/')
          if (channel.label !== 'mur-webp-v1' || channel.ordered || channel.maxRetransmits !== 0 ||
              packet.byteLength > 48 * 1024 || data.getUint16(0) !== 0x4631 ||
              stamps.get(data.getFloat64(32, true)) !== key || performance.now() - data.getFloat64(40, true) >= 300) {
            audit.invalid++
          }
          if (audit.hold) return

          audit.count++
          audit.bytes += packet.byteLength
          audit.sample = packet
        } else {
          audit.invalid++
        }
        return Reflect.apply(send, channel, args)
      },
    })
  })
  await page.goto('/')
  await btn(page, cutout ? 'Живое лицо' : 'Мимика').click()
  await connectOutput(page, obs)
  await btn(page, 'Телефон').click()
  await pair(page, phone)
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
}

function counts(phone: Page) {
  return phone.evaluate(() => {
    const { peers, count, poses, streak, bytes, invalid } = (window as Wire).audit
    return { count, poses, streak, bytes, invalid, tracks: peers.flatMap(pc => pc.getSenders()).length }
  })
}

async function share(phone: Page, obs: Page) {
  const before = await counts(phone)
  await btn(phone, allow).click({ timeout: 8500 })
  await expect(phone.getByText('Глаза и рот в эфире')).toBeVisible()
  await expect.poll(async () => (await counts(phone)).count).toBeGreaterThan(before.count)
  await expect(inserts(obs)).toHaveAttribute('visibility', 'visible')
  await expect(phone.getByText('Глаза и рот в эфире')).toBeVisible()
}

async function cleared(phone: Page, obs: Page) {
  await expect(inserts(obs)).toHaveAttribute('visibility', 'hidden')
  const after = await counts(phone)
  await expect(btn(phone, allow)).toBeVisible()
  expect((await canvasPixels(obs)).opaque).toBe(0)
  // После поворота события экрана и первый кадр приходят в разном порядке.
  // Проверяем четыре новые позы подряд без сброса и без отправки вырезов.
  await expect.poll(async () => {
    const { streak, poses } = await counts(phone)
    return Math.min(streak, poses - after.poses)
  }).toBeGreaterThan(3)
  expect((await counts(phone)).count).toBe(after.count)
  await expect(inserts(obs)).toHaveAttribute('visibility', 'hidden')
}

test.beforeEach(() => test.setTimeout(80000))

test('вырезы только после согласия, одна камера и одна пара при смене режимов, скрытие и стоп', async ({ page, phone, obs }) => {
  await connect(page, phone, obs, false)
  await enable(phone)
  await show(phone, 2)
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  expect(await counts(phone)).toMatchObject({ count: 0, tracks: 0, invalid: 0 })
  expect((await inspectCamera(phone)).returnedImages).toBe(0)
  await btn(page, 'Живое лицо').click()
  await expect(btn(phone, allow)).toBeEnabled()
  await cleared(phone, obs)
  expect((await counts(phone)).count).toBe(0)
  await phone.screenshot({ path: test.info().outputPath('phone-fitting.png'), fullPage: true })
  await share(phone, obs)
  await expect(page.locator('.pairing')).toContainText('Глаза и рот в эфире')
  await page.screenshot({ path: test.info().outputPath('studio-cutout.png'), animations: 'disabled' })
  await phone.screenshot({ path: test.info().outputPath('phone-cutout.png'), fullPage: true })
  await obs.screenshot({ path: test.info().outputPath('obs-cutout.png'), omitBackground: true })
  await btn(page, 'Компьютер').click()
  await btn(page, 'Мимика').click()
  await expect(page.locator('.performance')).toContainText('Глаза и рот с телефона в эфире')
  await btn(page, 'Телефон').click()
  await expect(page.locator('main')).toHaveAttribute('data-mode', 'cutout')
  await btn(phone, 'Скрыть лицо').click()
  await cleared(phone, obs)
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  expect((await inspectCamera(phone)).state).toBe('live')
  await share(phone, obs)
  await btn(page, 'Мимика').click()
  await expect(btn(phone, allow)).toHaveCount(0)
  await expect(inserts(obs)).toHaveAttribute('visibility', 'hidden')
  const before = await counts(phone)
  await expect.poll(async () => (await counts(phone)).poses).toBeGreaterThan(before.poses + 4)
  expect((await counts(phone)).count).toBe(before.count)
  await btn(page, 'Живое лицо').click()
  await cleared(phone, obs)
  await share(phone, obs)
  expect((await inspectCamera(phone)).workers).toBe(1)
  expect(await phone.evaluate(() => (window as Wire).audit.peers.length)).toBe(1)
  expect(await counts(phone)).toMatchObject({ invalid: 0, tracks: 0 })
  await btn(phone, 'Стоп').click()
  await expect(inserts(obs)).toHaveAttribute('visibility', 'hidden')
  expect((await inspectCamera(phone)).state).toBe('ended')
})

test('глаза меняются местами, фон и метки вне масок не выходят в канал, позиции задаёт герой', async ({
  page, phone, obs,
}) => {
  await markTracker(phone)
  await connect(page, phone, obs)
  await show(phone, -2)
  await enable(phone)
  for (const mirror of [true, false]) {
    if (!mirror) {
      await btn(phone, 'Зеркало').click()
      await cleared(phone, obs)
    }
    await share(phone, obs)
    const details = await phone.evaluate(async () => {
      const data = (window as Wire).audit.sample!
      const tile = await createImageBitmap(new Blob([data.slice(48)], { type: 'image/webp' }))
      const canvas = document.createElement('canvas')
      canvas.width = tile.width
      canvas.height = tile.height
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(tile, 0, 0)
      tile.close()
      const { width, height } = canvas
      const rgba = ctx.getImageData(0, 0, width, height).data
      let leaked = 0
      let green = 0
      let feather = 0
      for (let i = 0; i < rgba.length; i += 4) {
        const a = rgba[i + 3]
        if (!a) continue

        const x = ((i / 4 % 160) + 0.5 - 80) / 80
        const y = (Math.floor(i / 4 / width) + 0.5 - 56) / 56
        if (x * x + y * y > 1.02) leaked++
        if (a < 245) feather++
        if (a > 80 && rgba[i] < 100 && rgba[i + 1] > 170 && rgba[i + 2] > 70) green++
      }
      const colors = [80, 240, 400].map(x => Array.from(ctx.getImageData(x, 56, 1, 1).data))
      return { width, height, leaked, green, colors, feather, profile: new TextDecoder().decode(data).includes('ICCP') }
    })
    expect(details).toMatchObject({ width: 480, height: 112, leaked: 0, green: 0, profile: false })
    expect(details.feather).toBeGreaterThan(5000)
    const [red, blue, mouth] = mirror ? [details.colors[1], details.colors[0], details.colors[2]] : details.colors
    expect(red[0]).toBeGreaterThan(200)
    expect(blue[2]).toBeGreaterThan(200)
    expect(mouth[1]).toBeGreaterThan(125)
    const pixels = await canvasPixels(obs)
    expect(pixels.centers).toEqual([255, 255, 255])
    expect(pixels.unmasked + pixels.sourceBackground).toBe(0)
    expect(pixels.feather).toBeGreaterThan(5000)
  }
  await btn(phone, 'Скрыть лицо').click()
  await cleared(phone, obs)
  const editor = await loadArt(page)
  await value(editor, 'Положение X, %', 39)
  await editor.getByRole('button', { name: 'Симметрия глаз' }).click()
  await editor.getByRole('button', { name: 'Применить' }).click()
  await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'custom')
  await share(phone, obs)
  const centers = await obs.locator('#inserts canvas').evaluate((canvas: HTMLCanvasElement) => {
    const ctx = canvas.getContext('2d')!
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    let sum = 0
    let weight = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] < 190 || data[i + 1] > 100 || data[i + 3] < 220) continue

      sum += (i / 4 % canvas.width) / 2 + 123
      weight++
    }
    return sum / weight
  })
  expect(Math.abs(centers - (548 + (0.39 - 0.5) * 640))).toBeLessThan(3)
  expect(await counts(phone)).toMatchObject({ invalid: 0, tracks: 0 })
})

test('поворот, потеря лица, повтор кадров, блокировка, обновление OBS и отзыв отменяют согласие', async ({
  page, phone, obs,
}) => {
  await connect(page, phone, obs)
  await enable(phone)
  await share(phone, obs)
  await phone.setViewportSize({ width: 844, height: 390 })
  await phone.evaluate(() => window.dispatchEvent(new Event('orientationchange')))
  await cleared(phone, obs)
  await phone.screenshot({ path: test.info().outputPath('phone-landscape.png'), fullPage: true })
  await phone.setViewportSize({ width: 320, height: 568 })
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await phone.screenshot({ path: test.info().outputPath('phone-small.png'), fullPage: true })
  await cleared(phone, obs)
  await expect(phone.getByText('Лицо в кадре', { exact: true })).toBeVisible()
  await share(phone, obs)
  await show(phone, -1)
  await expect(inserts(obs)).toHaveAttribute('visibility', 'hidden')
  await expect(phone.getByText('Лицо не видно')).toBeVisible()
  await show(phone, 5)
  await cleared(phone, obs)
  await share(phone, obs)
  await repeat(phone)
  await expect(phone.getByText('Кадр завис')).toBeVisible()
  await expect(inserts(obs)).toHaveAttribute('visibility', 'hidden')
  await repeat(phone, false)
  await cleared(phone, obs)
  await share(phone, obs)
  await obs.reload()
  await expect(inserts(obs)).toHaveAttribute('visibility', 'hidden')
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 15000 })
  await cleared(phone, obs)
  await share(phone, obs)
  await phone.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(inserts(obs)).toHaveAttribute('visibility', 'hidden')
  expect((await inspectCamera(phone)).state).toBe('ended')
  await phone.evaluate(() => {
    Reflect.deleteProperty(document, 'visibilityState')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await enable(phone)
  await cleared(phone, obs)
  await share(phone, obs)
  await btn(page, 'Вывод в OBS').click()
  await btn(page, 'Отозвать ссылку').click()
  await btn(page, 'Отозвать').click()
  await expect(obs.locator('#cat')).toBeHidden()
  await expect.poll(async () => (await inspectCamera(phone)).state).toBe('ended')
  expect((await canvasPixels(obs)).opaque).toBe(0)
})

test('занятый канал вырезов показывает причину и не сохраняет нажатие до освобождения', async ({
  page, phone, obs,
}) => {
  await connect(page, phone, obs)
  await enable(phone)
  await cleared(phone, obs)
  await phone.evaluate(() => {
    const api = RTCDataChannel.prototype
    const original = Object.getOwnPropertyDescriptor(api, 'bufferedAmount')!
    Object.defineProperty(api, 'bufferedAmount', {
      configurable: true,
      get(this: RTCDataChannel) {
        return this.label === 'mur-webp-v1' ? 1 : original.get!.call(this)
      },
    })
    window.addEventListener('drain-queue', () => Object.defineProperty(api, 'bufferedAmount', original), { once: true })
  })
  await btn(phone, allow).click()
  const notice = phone.getByText('Канал занят. Повторите показ.')
  await expect(notice).toBeVisible()
  await phone.screenshot({ path: test.info().outputPath('phone-busy.png'), fullPage: true })
  await phone.evaluate(() => window.dispatchEvent(new Event('drain-queue')))
  await cleared(phone, obs)
  expect((await counts(phone)).count).toBe(0)
  await share(phone, obs)
  await expect(notice).toHaveCount(0)
  await btn(phone, 'Стоп').click()
  await expect(inserts(obs)).toHaveAttribute('visibility', 'hidden')
})

for (const side of ['phone', 'obs']) {
  test('если WebP недоступен на стороне ' + side + ', мимика работает и вырезов нет', async ({ page, phone, obs }) => {
    await (side === 'phone' ? phone : obs).addInitScript(() => {
      const original = HTMLCanvasElement.prototype.toBlob
      HTMLCanvasElement.prototype.toBlob = function (callback) {
        original.call(this, callback, 'image/png')
      }
    })
    await connect(page, phone, obs)
    await enable(phone)
    await expect(phone.getByRole('alert')).toContainText('Работает рисованная мимика')
    await expect(page.locator('.pairing')).toContainText('Вырезы недоступны')
    await show(phone, 2)
    await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
    await expect(btn(phone, allow)).toHaveCount(0)
    expect(await counts(phone)).toMatchObject({ count: 0, invalid: 0, tracks: 0 })
  })
}

test('вырезу не продлевают жизнь свежие позы, старый WebP после сброса не попадает на экран', async ({
  page, phone, obs,
}) => {
  await phone.addInitScript(() => {
    const read = Date.now
    Date.now = () => read() + 300000
  })
  await connect(page, phone, obs)
  await enable(phone)
  await show(phone, 2)
  await share(phone, obs)
  await obs.evaluate(() => {
    const mask = document.querySelector('#inserts')!
    const now = performance.now()
    const root = document.body.dataset
    new MutationObserver(() => {
      if (mask.getAttribute('visibility') === 'hidden') {
        root.expired = String(performance.now() - now)
      } else {
        root.ghost = 'yes'
      }
    }).observe(mask, { attributeFilter: ['visibility'] })
  })
  await phone.evaluate(() => { (window as Wire).audit.hold = true })
  await expect(inserts(obs)).toHaveAttribute('visibility', 'hidden', { timeout: 1000 })
  const measured = await obs.evaluate(() => Number(document.body.dataset.expired))
  console.info('Убрали вырезы после остановки двоичного канала, мс', measured.toFixed(1))
  expect(measured).toBeLessThan(355)
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  await obs.evaluate(() => {
    const decode = window.createImageBitmap
    window.createImageBitmap = new Proxy(decode, {
      apply(target, self, args) {
        const image = Reflect.apply(target, self, args)
        if (!(args[0] instanceof Blob)) return image

        document.body.dataset.decoding = 'yes'
        return new Promise(resolve => {
          window.addEventListener('release-webp', () => resolve(image), { once: true })
        })
      },
    })
  })
  await phone.evaluate(() => { (window as Wire).audit.hold = false })
  await expect(obs.locator('body')).toHaveAttribute('data-decoding', 'yes')
  await btn(phone, 'Скрыть лицо').click()
  await expect(page.locator('.pairing')).toContainText('В эфире только мимика')
  await obs.evaluate(() => window.dispatchEvent(new Event('release-webp')))
  await cleared(phone, obs)
  expect(await obs.evaluate(() => document.body.dataset.ghost)).toBeUndefined()
})

test('на выходе кодировщика новое согласие не разрешает старый кадр', async ({ page, phone, obs }) => {
  await connect(page, phone, obs)
  await enable(phone)
  await expect(btn(phone, allow)).toBeEnabled()
  await phone.evaluate(() => {
    const original = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
      HTMLCanvasElement.prototype.toBlob = original
      original.call(this, blob => {
        document.body.dataset.encoding = 'yes'
        window.addEventListener('release-webp', () => callback(blob), { once: true })
      }, type, quality)
    }
  })
  await btn(phone, allow).click()
  await expect(phone.locator('body')).toHaveAttribute('data-encoding', 'yes')
  await btn(phone, 'Скрыть лицо').click()
  await expect(inserts(obs)).toHaveAttribute('visibility', 'hidden')
  expect((await counts(phone)).count).toBe(0)
  await share(phone, obs)
  const before = await phone.evaluate(() => {
    const audit = (window as Wire).audit
    const seq = new DataView(audit.sample!).getFloat64(32, true)
    window.dispatchEvent(new Event('release-webp'))
    return seq
  })
  await expect.poll(async () => phone.evaluate(() =>
    new DataView((window as Wire).audit.sample!).getFloat64(32, true))).toBeGreaterThan(before)
  expect((await counts(phone)).invalid).toBe(0)
  await btn(page, 'Отключить телефон').click()
  await btn(page, 'Отключить').click()
  await expect(inserts(obs)).toHaveAttribute('visibility', 'hidden')
  await expect.poll(async () => (await inspectCamera(phone)).state).toBe('ended')
})

test('редактор во время показа не включает вырезы после разрыва и не перезапускает камеру', async ({
  page, phone, obs,
}) => {
  await connect(page, phone, obs)
  await enable(phone)
  await share(phone, obs)
  await phone.evaluate(() => {
    const target = document.querySelector('.tracking')!
    const body = document.body
    const history = new Set<string>()
    const mark = () => {
      history.add(target.textContent ?? '')
      body.dataset.tracking = [...history].join('/')
    }
    new MutationObserver(mark).observe(target, { childList: true, subtree: true, characterData: true })
    const send = RTCDataChannel.prototype.send
    RTCDataChannel.prototype.send = new Proxy(send, {
      apply(target, channel, args) {
        if (typeof args[0] === 'string' && JSON.parse(args[0]).kind === 'lost') {
          body.dataset.reset = 'yes'
        }
        return Reflect.apply(target, channel, args)
      },
    })
    mark()
  })
  const editor = await loadArt(page)
  await editor.getByRole('button', { name: 'Применить' }).click()
  await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'custom')
  const history = await phone.evaluate(() => ({
    states: document.body.dataset.tracking,
    reset: document.body.dataset.reset,
    peers: (window as Wire).audit.peers.length,
  }))
  console.info('Камера при замене героя', history)
  expect(history.peers).toBe(1)
  expect((await inspectCamera(phone)).workers).toBe(1)
  if (history.reset) {
    expect(history.states).toMatch(/Кадр завис|Лицо не видно/)
    await cleared(phone, obs)
    await share(phone, obs)
  }
  await expect(inserts(obs)).toHaveAttribute('visibility', 'visible')
  await obs.screenshot({ path: test.info().outputPath('obs-phone-whale.png'), omitBackground: true })
})

test('потеря только вырезов не запускает повторный прыжок при удержании жеста', async ({ page, phone, obs }) => {
  await connect(page, phone, obs)
  await btn(page, 'Выбрать персонажа').click()
  await page.locator('.gallery').getByRole('button', { name: 'Реакции' }).click()
  const modal = page.getByRole('dialog', { name: 'Реакции' })
  await modal.locator('input[type=file]').setInputFiles({
    name: 'jump.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      on: 'smile', target: 'hero', action: 'jump', height: 45, durationMs: 180, cooldownMs: 5000,
    })),
  })
  await expect(modal.getByLabel('Событие', { exact: true })).toHaveValue('smile')
  await btn(page, 'Применить реакции').click()
  await expect(modal).toHaveCount(0)
  await enable(phone)
  await share(phone, obs)
  const hero = obs.locator('#reaction-hero')
  await hero.evaluate(node => {
    const group = node as SVGGElement
    let count = 0
    new MutationObserver(changes => {
      for (const change of changes) {
        if (change.oldValue === null) {
          group.dataset.count = String(++count)
        }
      }
    }).observe(group, { attributeFilter: ['transform'], attributeOldValue: true })
  })
  await show(phone, 5)
  await expect(hero).toHaveAttribute('data-count', '1')
  await expect.poll(() => hero.getAttribute('transform')).toBeNull()
  await phone.evaluate(() => { (window as Wire).audit.hold = true })
  await expect(inserts(obs)).toHaveAttribute('visibility', 'hidden')
  const before = await counts(phone)
  await expect.poll(async () => (await counts(phone)).poses).toBeGreaterThan(before.poses + 6)
  expect(await hero.getAttribute('data-count')).toBe('1')
  await phone.evaluate(() => { (window as Wire).audit.hold = false })
  await expect(inserts(obs)).toHaveAttribute('visibility', 'visible')
  expect(await hero.getAttribute('data-count')).toBe('1')
})
