import type { Page } from '@playwright/test'
import { btn, calibrate, connectOutput, enable, expect, pair, test } from './connected'
import { canvasPixels, inspectCamera, show } from './synthetic-camera'
import { markTracker } from './marks'
import { loadArt, value } from './art'
import { repeat } from '../web/media'

type Wire = typeof window & {
  audit: {
    count: number
    sessions: Set<string>
    cutoff: number
    poses: number
    streak: number
    invalid: number
    bytes: number
    sample?: ArrayBuffer
    peers: RTCPeerConnection[]
    hold: boolean
  }
}

const inserts = (obs: Page) => obs.locator('#inserts')

async function connect(page: Page, phone: Page, obs?: Page, cutout = true) {
  await phone.addInitScript(() => {
    const audit: Wire['audit'] = {
      count: 0, poses: 0, streak: 0, invalid: 0, bytes: 0, peers: [], hold: false, sessions: new Set(), cutoff: 0,
    }
    Object.assign(window, { audit })
    window.RTCPeerConnection = class extends window.RTCPeerConnection {
      constructor(config?: RTCConfiguration) {
        super(config)
        audit.peers.push(this)
      }
    }
    const stamps = new Map<string, string>()
    RTCDataChannel.prototype.send = new Proxy(RTCDataChannel.prototype.send, {
      apply(send, channel: RTCDataChannel, args) {
        const [packet] = args
        if (typeof packet === 'string') {
          const value = JSON.parse(packet)
          if (value.kind === 'lost' || value.kind === 'idle') {
            audit.streak = 0
          }
          if (value.kind === 'pose') {
            audit.poses++
            audit.streak++
            stamps.set(value.session + value.seq, [value.session, value.generation, value.capturedAt].join('/'))
            stamps.delete(value.session + (value.seq - 24))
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
              stamps.get(session + data.getFloat64(32, true)) !== key ||
              data.getFloat64(40, true) < audit.cutoff || performance.now() - data.getFloat64(40, true) >= 300) {
            audit.invalid++
          }
          if (audit.hold) return

          audit.sessions.add(session)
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
  if (obs) await connectOutput(page, obs)
  await btn(page, 'Телефон').click()
  await pair(page, phone)
  await expect(phone.getByRole('status')).toHaveText(obs ? 'Подключено' : 'В студии', { timeout: 16000 })
}

function counts(phone: Page) {
  return phone.evaluate(() => {
    const { peers, count, poses, streak, bytes, invalid, sessions } = (window as Wire).audit
    return {
      count, poses, streak, bytes, invalid, tracks: peers.flatMap(pc => pc.getSenders()).length,
      sessions: sessions.size, peers: peers.length,
    }
  })
}

async function visible(...outputs: Page[]) {
  for (const output of outputs) {
    await expect(inserts(output)).toHaveAttribute('visibility', 'visible', { timeout: 12000 })
    await expect.poll(async () => (await canvasPixels(output)).opaque).toBeGreaterThan(0)
  }
}

async function hidden(...outputs: Page[]) {
  for (const output of outputs) {
    await expect(inserts(output)).toHaveAttribute('visibility', 'hidden')
    await expect.poll(async () => (await canvasPixels(output)).opaque).toBe(0)
  }
}

async function numeric(phone: Page, ...outputs: Page[]) {
  await hidden(...outputs)
  const after = await counts(phone)
  // Свежие позы приходят и после отключения вырезов. На двух каналах
  // восемь поз требуют не менее четырёх новых кадров с камеры.
  await expect.poll(async () => {
    const { streak, poses } = await counts(phone)
    return Math.min(streak, poses - after.poses)
  }).toBeGreaterThanOrEqual(8)
  expect((await counts(phone)).count).toBe(after.count)
  await hidden(...outputs)
}

test.beforeEach(() => test.setTimeout(80000))

test('показ в студии до OBS, настройка с ПК и подключение вывода без второго запуска камеры', async ({
  page, phone, obs,
}) => {
  await connect(page, phone)
  await expect(page.locator('.pairing')).toContainText('В студии')
  await expect(btn(phone, 'Подмигнуть')).toBeEnabled()
  await expect(btn(page, 'Калибровать')).toBeDisabled()
  await hidden(page)
  expect((await inspectCamera(phone)).requests).toHaveLength(0)
  await enable(phone)
  await visible(page)
  expect(await counts(phone)).toMatchObject({ sessions: 1, peers: 1, tracks: 0, invalid: 0 })
  await expect(btn(phone, 'Калибровать')).toHaveCount(0)
  await expect(btn(phone, 'Зеркало')).toHaveCount(0)
  await expect(phone.locator('select, input[type=range], .strip')).toHaveCount(0)
  await calibrate(page)
  await page.screenshot({ path: test.info().outputPath('studio-before-obs.png'), animations: 'disabled' })
  for (const [width, height] of [[1366, 768], [1024, 768], [390, 844], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    const panel = page.getByRole('complementary', { name: 'Управление' })
    await expect.poll(() => panel.evaluate(node =>
      Math.max(node.scrollWidth - node.clientWidth, document.documentElement.scrollWidth - innerWidth),
    )).toBeLessThan(2)
    await expect(btn(page, 'Калибровать')).toBeEnabled()
    await expect(page.getByRole('slider', { name: 'Размер глаз' })).toBeVisible()
    if (width >= 1366) {
      await expect(page.getByRole('slider', { name: 'Смещение глаз по вертикали' })).toBeInViewport()
    }
    if (width !== 1440) {
      await page.screenshot({ path: test.info().outputPath('studio-remote-' + width + '.png'), fullPage: true })
    }
  }
  await connectOutput(page, obs)
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
  await visible(page, obs)
  expect(await counts(phone)).toMatchObject({ sessions: 2, peers: 2, tracks: 0, invalid: 0 })
  const slider = (name: string) => page.getByRole('slider', { name, exact: true })
  const smoothing = slider('Сглаживание')
  const size = slider('Размер глаз')
  const offset = slider('Смещение глаз по горизонтали')
  await smoothing.press('End')
  await size.press('Home')
  await offset.press('End')
  await expect(smoothing).toHaveValue('100')
  await expect(size).toHaveValue('70')
  await expect(offset).toHaveValue('30')
  // При сдвиге вправо на 30 точек и размере 70 % у левого края
  // исходной маски должен исчезнуть непрозрачный пиксель.
  const alpha = (output: Page) => output.locator('#inserts canvas').evaluate((canvas: HTMLCanvasElement) => {
    const ctx = canvas.getContext('2d')!
    const pixel = (x: number) => ctx.getImageData((x - 278) * 2, (491 - 330) * 2, 1, 1).data[3]
    return [pixel(427), pixel(497)]
  })
  for (const output of [page, obs]) {
    await expect.poll(() => alpha(output)).toEqual([0, 255])
  }
  await btn(page, 'Сбросить настройки').click()
  await expect(size).toHaveValue('100')
  await expect(offset).toHaveValue('0')
  await expect(smoothing).toHaveValue('35')
  for (const output of [page, obs]) await expect.poll(() => alpha(output)).toEqual([255, 255])
  // Вкладка подготовки камеры ПК не меняет текущий источник и не
  // должна оставлять вырезы в OBS после выбора режима «Мимика».
  await btn(page, 'Компьютер').click()
  await btn(page, 'Мимика').click()
  await numeric(phone, page, obs)
  await expect(btn(page, 'Компьютер')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('main')).toHaveAttribute('data-mode', 'avatar')
  await btn(page, 'Живое лицо').click()
  await visible(page, obs)
  await expect(btn(page, 'Компьютер')).toHaveAttribute('aria-pressed', 'true')
  await btn(page, 'Телефон').click()
  await obs.close()
  await expect(phone.getByRole('status')).toHaveText('В студии', { timeout: 16000 })
  await visible(page)
  expect((await inspectCamera(phone)).requests).toHaveLength(1)
  expect((await inspectCamera(phone)).workers).toBe(1)
  await btn(phone, 'Стоп').click()
  await hidden(page)
})

test('только мимика запрещает вырезы до нового разрешения, выключение отзывает доступ на обеих сторонах', async ({
  page, phone, obs,
}) => {
  await connect(page, phone, obs, false)
  await enable(phone, 'Только мимика')
  await expect(phone.getByText('Передача только мимики', { exact: true })).toBeVisible()
  await show(phone, 2)
  await btn(page, 'Живое лицо').click()
  await numeric(phone, page, obs)
  await expect(phone.getByText('Передача только мимики', { exact: true })).toBeVisible()
  for (const output of [page, obs]) {
    await expect(output.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  }
  expect(await counts(phone)).toMatchObject({ count: 0, tracks: 0, invalid: 0 })
  expect((await inspectCamera(phone)).returnedImages).toBe(0)
  await btn(phone, 'Выключить камеру').click()
  await expect.poll(async () => (await inspectCamera(phone)).state).toBe('ended')
  await enable(phone)
  await visible(page, obs)
  await btn(phone, 'Выключить камеру').click()
  await hidden(page, obs)
  await expect(btn(page, 'Калибровать')).toBeDisabled()
  await btn(page, 'Мимика').click()
  await btn(page, 'Живое лицо').click()
  await expect(btn(phone, 'Включить камеру')).toBeEnabled()
  const after = await counts(phone)
  await enable(phone, 'Только мимика')
  await numeric(phone, page, obs)
  expect((await counts(phone)).count).toBe(after.count)
  expect((await inspectCamera(phone)).requests).toHaveLength(3)
})

test('ПК переключает живое лицо и мимику на обоих выходах, без повторного запуска камеры', async ({
  page, phone, obs,
}) => {
  await connect(page, phone, obs, false)
  await enable(phone)
  await show(phone, 2)
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  await numeric(phone, page, obs)
  expect((await counts(phone)).count).toBe(0)
  expect((await inspectCamera(phone)).returnedImages).toBe(0)
  await btn(page, 'Живое лицо').click()
  await visible(page, obs)
  await page.screenshot({ path: test.info().outputPath('studio-cutout.png'), animations: 'disabled' })
  await phone.screenshot({ path: test.info().outputPath('phone-cutout.png'), fullPage: true })
  await obs.screenshot({ path: test.info().outputPath('obs-cutout.png'), omitBackground: true })
  await btn(page, 'Компьютер').click()
  await expect(page.locator('main')).toHaveAttribute('data-mode', 'cutout')
  await visible(page, obs)
  await btn(page, 'Мимика').click()
  await numeric(phone, page, obs)
  await btn(page, 'Телефон').click()
  await expect(page.locator('main')).toHaveAttribute('data-mode', 'avatar')
  await numeric(phone, page, obs)
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  expect((await inspectCamera(phone)).state).toBe('live')
  await btn(page, 'Живое лицо').click()
  await visible(page, obs)
  expect((await inspectCamera(phone)).workers).toBe(1)
  expect((await inspectCamera(phone)).requests).toHaveLength(1)
  expect(await counts(phone)).toMatchObject({ invalid: 0, tracks: 0, peers: 2, sessions: 2 })
  await btn(phone, 'Стоп').click()
  await hidden(page, obs)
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
      await page.getByRole('checkbox', { name: 'Зеркально' }).uncheck()
    }
    await visible(page, obs)
    for (const output of [page, obs]) {
      await expect.poll(() => output.locator('#inserts canvas').evaluate((canvas: HTMLCanvasElement) => {
        const [red, , blue] = canvas.getContext('2d')!.getImageData((467 - 278) * 2, (491 - 330) * 2, 1, 1).data
        return red > 200 ? 'red' : blue > 200 ? 'blue' : ''
      })).toBe(mirror ? 'blue' : 'red')
    }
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
  await btn(page, 'Мимика').click()
  await numeric(phone, page, obs)
  const editor = await loadArt(page)
  await value(editor, 'Положение X, %', 39)
  await editor.getByRole('button', { name: 'Симметрия глаз' }).click()
  await editor.getByRole('button', { name: 'Применить' }).click()
  await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'custom')
  await btn(page, 'Живое лицо').click()
  await visible(page, obs)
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

test('поворот, потеря лица, повтор кадров и обновление OBS не требуют нового запуска, скрытие требует', async ({
  page, phone, obs,
}) => {
  await connect(page, phone, obs)
  await enable(phone)
  await visible(page, obs)
  await calibrate(page)
  await phone.setViewportSize({ width: 844, height: 390 })
  await phone.evaluate(() => window.dispatchEvent(new Event('orientationchange')))
  await expect(page.locator('.calibration')).toContainText('Смотрите прямо')
  await visible(page, obs)
  await phone.screenshot({ path: test.info().outputPath('phone-landscape.png'), fullPage: true })
  await phone.setViewportSize({ width: 320, height: 568 })
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await phone.screenshot({ path: test.info().outputPath('phone-small.png'), fullPage: true })
  await show(phone, -1)
  await expect(phone.getByText('Лицо не видно')).toBeVisible()
  await expect(btn(page, 'Калибровать')).toBeDisabled()
  await hidden(page, obs)
  const after = await counts(phone)
  const lost = (await inspectCamera(phone)).processed
  await expect.poll(async () => (await inspectCamera(phone)).processed).toBeGreaterThan(lost + 3)
  expect((await counts(phone)).count).toBe(after.count)
  await show(phone, 5)
  await visible(page, obs)
  await repeat(phone)
  await expect(phone.getByText('Кадр завис')).toBeVisible()
  await expect(btn(page, 'Калибровать')).toBeDisabled()
  await hidden(page, obs)
  await repeat(phone, false)
  await visible(page, obs)
  await obs.reload()
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 15000 })
  await visible(page, obs)
  expect((await inspectCamera(phone)).requests).toHaveLength(1)
  await phone.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await hidden(page, obs)
  await expect.poll(async () => (await inspectCamera(phone)).state).toBe('ended')
  await phone.evaluate(() => {
    Reflect.deleteProperty(document, 'visibilityState')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(btn(phone, 'Включить камеру')).toBeEnabled()
  await hidden(page, obs)
  expect((await inspectCamera(phone)).requests).toHaveLength(1)
  await enable(phone)
  await visible(page, obs)
  await btn(page, 'Вывод в OBS').click()
  await btn(page, 'Отозвать ссылку').click()
  await btn(page, 'Отозвать').click()
  await expect(obs.locator('#cat')).toBeHidden()
  expect((await canvasPixels(obs)).opaque).toBe(0)
  await expect.poll(async () => (await inspectCamera(phone)).state).toBe('ended')
})

test('занятый канал вырезов пропускает кадры и восстанавливает только актуальный показ', async ({
  page, phone, obs,
}) => {
  await connect(page, phone, obs)
  await enable(phone)
  await visible(page, obs)
  await phone.evaluate(() => {
    (window as Wire).audit.cutoff = performance.now()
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
  await numeric(phone, page, obs)
  await phone.evaluate(() => window.dispatchEvent(new Event('drain-queue')))
  await visible(page, obs)
  expect((await counts(phone)).invalid).toBe(0)
  await btn(phone, 'Стоп').click()
  await hidden(page, obs)
})

for (const side of ['phone', 'obs', 'studio']) {
  test('мимика при недоступности WebP на стороне ' + side + ', исправный канал независим', async ({ page, phone, obs }) => {
    const blocked = side === 'phone' ? phone : side === 'obs' ? obs : page
    await blocked.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.toBlob
      HTMLCanvasElement.prototype.toBlob = function (callback) {
        original.call(this, callback, 'image/png')
      }
    })
    await connect(page, phone, obs)
    await enable(phone)
    await show(phone, 2)
    if (side === 'phone') {
      await numeric(phone, page, obs)
      expect(await counts(phone)).toMatchObject({ count: 0, invalid: 0, tracks: 0 })
    } else {
      await visible(side === 'obs' ? page : obs)
      await hidden(blocked)
      expect(await counts(phone)).toMatchObject({ sessions: 1, invalid: 0, tracks: 0 })
    }
    for (const output of side === 'phone' ? [page, obs] : [blocked]) {
      await expect(output.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
    }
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
  await visible(page, obs)
  await obs.evaluate(() => {
    const mask = document.querySelector('#inserts')!
    const now = performance.now()
    const root = document.body.dataset
    new MutationObserver(() => {
      if (mask.getAttribute('visibility') === 'hidden') {
        root.expired = String(performance.now() - now)
      } else if (root.expired) {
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
  await btn(page, 'Мимика').click()
  await numeric(phone, page, obs)
  await obs.evaluate(() => window.dispatchEvent(new Event('release-webp')))
  await numeric(phone, page, obs)
  expect(await obs.evaluate(() => document.body.dataset.ghost)).toBeUndefined()
})

test('запоздалый кадр кодировщика не проходит после отзыва и повторного разрешения', async ({ page, phone, obs }) => {
  await connect(page, phone, obs)
  await enable(phone)
  await visible(page, obs)
  await phone.evaluate(() => {
    const original = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
      if (this.width === 480 && this.height === 112) {
        HTMLCanvasElement.prototype.toBlob = original
        original.call(this, blob => {
          document.body.dataset.encoding = 'yes'
          window.addEventListener('release-webp', () => callback(blob), { once: true })
        }, type, quality)
      } else {
        original.call(this, callback, type, quality)
      }
    }
  })
  await expect(phone.locator('body')).toHaveAttribute('data-encoding', 'yes')
  await btn(phone, 'Выключить камеру').click()
  await hidden(page, obs)
  await phone.evaluate(() => { (window as Wire).audit.cutoff = performance.now() })
  await enable(phone)
  await visible(page, obs)
  const before = await counts(phone)
  await phone.evaluate(() => window.dispatchEvent(new Event('release-webp')))
  await expect.poll(async () => (await counts(phone)).count).toBeGreaterThan(before.count)
  expect((await counts(phone)).invalid).toBe(0)
  await btn(page, 'Отключить телефон').click()
  await btn(page, 'Отключить').click()
  await expect(inserts(obs)).toHaveAttribute('visibility', 'hidden')
  await expect.poll(async () => (await inspectCamera(phone)).state).toBe('ended')
})

test('редактор при показе не перезапускает камеру и оба получателя видят своего персонажа', async ({
  page, phone, obs,
}) => {
  await connect(page, phone, obs)
  await enable(phone)
  await visible(page, obs)
  const before = await counts(phone)
  const editor = await loadArt(page)
  await editor.getByRole('button', { name: 'Применить' }).click()
  await expect(editor).toHaveCount(0)
  for (const output of [page, obs]) {
    await expect(output.locator('#cat')).toHaveAttribute('data-character', 'custom')
  }
  await visible(page, obs)
  await expect.poll(async () => (await counts(phone)).count).toBeGreaterThan(before.count)
  expect(await counts(phone)).toMatchObject({ sessions: 2, peers: 2, tracks: 0, invalid: 0 })
  expect((await inspectCamera(phone)).workers).toBe(1)
  await obs.screenshot({ path: test.info().outputPath('obs-phone-whale.png'), omitBackground: true })
  await page.close()
  await expect.poll(() => phone.evaluate(() => (window as Wire).audit.peers
    .filter(peer => peer.connectionState === 'connected').length)).toBe(1)
  const sent = (await counts(phone)).count
  await expect.poll(async () => (await counts(phone)).count).toBeGreaterThan(sent + 4)
  await visible(obs)
  expect((await inspectCamera(phone)).requests).toHaveLength(1)
  await btn(phone, 'Стоп').click()
  await hidden(obs)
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
  await visible(page, obs)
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
  await btn(phone, 'Скрыть лицо').click()
  await numeric(phone, page, obs)
  expect(await hero.getAttribute('data-count')).toBe('1')
})
