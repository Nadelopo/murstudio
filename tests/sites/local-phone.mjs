// Node 24. Запускайте с отдельным процессом студии и пустой базой сцен.
// node tests/sites/local-phone.mjs http://localhost:4713 https://localhost:4832
// Для настоящего сайта вместо второго адреса укажите URL сайта и добавьте --hosted.
import { fileURLToPath } from 'node:url'
import { chromium, expect as baseExpect } from '@playwright/test'
import jsQR from 'jsqr'
import { button, canvasPixels, inspectCamera, show, syntheticCamera } from '../browser/synthetic-camera.ts'

const expect = baseExpect.configure({ timeout: 24000 })
const [studio, site, ...options] = process.argv.slice(2)
const hosted = options.includes('--hosted')
const prefix = 'test-results/sites/local-' + (hosted ? 'hosted' : 'preview')
const fixture = fileURLToPath(new URL('../../src/media/expressions.png', import.meta.url))
const photo = '/__test/expressions.png'
const errors = new Set()
let browser
let panel
let created
let signals = 0
let stage = 'origins'

function step(name) {
  stage = name
  console.log('STEP', name)
}

function check(ok, label) {
  if (!ok) {
    errors.add(label)
    throw new Error('test failed')
  }
}

function signaling(data) {
  return typeof data === 'string' && data.length <= 65536 &&
    !/data:image|;base64,|"((device|group)Id|pose|control|capturedAt|image|bitmap|landmarks)"\s*:|m=(audio|video)/i.test(data)
}

async function open(role, profile) {
  const phone = role === 'phone'
  const origin = phone ? site : studio
  const context = profile ?? await browser.newContext({
    baseURL: origin, viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: phone, hasTouch: phone, ignoreHTTPSErrors: phone && !hosted,
    acceptDownloads: false, permissions: [], serviceWorkers: 'block',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(24000)
  page.on('pageerror', () => errors.add(role + '-error'))
  if (process.env.MUR_TRACE === '1') {
    page.on('response', response => {
      if (!response.ok()) console.log('HTTP', role, response.request().resourceType(), response.status())
      if (phone && response.url() === site + '/local-signal') {
        const request = response.request()
        const ms = Math.round(request.timing().responseStart)
        const commands = request.postDataJSON().messages.map(m => m.type + (m.nonce ?? ''))
        response.json().then(reply => {
          const events = reply.messages?.map(m => m.type + (m.nonce ?? m.code ?? ''))
          console.log('SIGNAL', Date.now(), ms, commands.join(','), '>', events?.join(','))
        }).catch(() => {})
      }
    })
    page.on('requestfailed', request => console.log('NETWORK', role, request.resourceType(), request.failure()?.errorText))
  }
  page.on('websocket', socket => {
    if (phone || socket.url() !== studio.replace('http:', 'ws:') + '/signal') {
      errors.add(role + '-unexpected-websocket')
    }
    socket.on('framesent', ({ payload }) => {
      if (!signaling(payload)) {
        errors.add(role + '-signaling')
      }
    })
    if (role === 'panel') {
      socket.on('framereceived', ({ payload }) => {
        try {
          const notice = JSON.parse(payload)
          if (notice.type === 'created' && !created && /^[\w-]{22}$/.test(notice.scene)) {
            created = notice.scene
          }
        } catch {
          errors.add('unexpected-notice')
        }
      })
    }
  })
  if (!profile) await context.route('**/*', route => {
    const req = route.request()
    const url = new URL(req.url())
    if (['blob:', 'data:'].includes(url.protocol)) {
      return route.continue()
    }
    if (url.origin !== origin) {
      errors.add(role + '-external')
      return route.abort('blockedbyclient')
    }
    if (phone && url.pathname === photo) {
      return route.fulfill({ path: fixture, contentType: 'image/png' })
    }
    if (phone && req.method() === 'POST' && !(hosted && url.pathname.startsWith('/cdn-cgi/challenge-platform/'))) {
      if (url.pathname !== '/local-signal' || url.search || !signaling(req.postData())) {
        errors.add('unexpected-phone-post')
        return route.abort('blockedbyclient')
      }
      signals++
    }
    return route.continue()
  })
  await page.addInitScript(isPhone => {
    const devices = navigator.mediaDevices
    const deny = () => { throw new Error('unexpected capture') }
    Object.defineProperty(devices, 'enumerateDevices', { value: async () => isPhone ?
      [{ kind: 'videoinput', deviceId: 'front', label: 'Фронтальная' }] : [] })
    if (!isPhone) {
      Object.defineProperty(devices, 'getUserMedia', { value: deny })
    }
    const peers = window.testPeers = []
    window.RTCPeerConnection = class extends window.RTCPeerConnection {
      constructor(config) {
        super(config)
        peers.push(this)
      }
    }
  }, phone)
  if (phone) {
    await syntheticCamera(page, photo, '#d7d4d2')
  }
  return page
}

async function visit(page, address, path) {
  const origin = path === '/obs' ? studio : site
  const url = new URL(address)
  check(url.origin === origin && url.pathname === path && !url.search && !url.username && !url.password &&
    /^#[\w-]{22}\.[\w-]{43}$/.test(url.hash), 'private-link')
  await page.goto(address, { waitUntil: 'domcontentloaded' })
  await page.waitForURL(u => u.origin === origin && u.pathname === path && !u.hash)
}

async function invitation() {
  await button(panel, 'Подключить по QR').click()
  const data = await panel.locator('.qr canvas').evaluate(canvas => {
    const { width, height } = canvas
    const rgba = canvas.getContext('2d').getImageData(0, 0, width, height).data
    let bytes = ''
    for (let i = 0; i < rgba.length; i += 8192) {
      bytes += String.fromCharCode(...rgba.slice(i, i + 8192))
    }
    return { width, height, image: btoa(bytes) }
  })
  const code = jsQR(new Uint8ClampedArray(Buffer.from(data.image, 'base64')), data.width, data.height)
  check(code?.data, 'invalid-qr')
  check(created && !code.data.includes(created), 'local-scene-in-qr')
  return code.data
}

async function verify() {
  check(options.every(x => x === '--hosted') && /^http:\/\/localhost:[1-9]\d{0,4}$/.test(studio) &&
    new URL(studio).origin === studio, 'local-studio-only')
  check(hosted ? site === 'https://murstudio.firexvue.chatgpt.site' :
    /^https:\/\/(?:127\.0\.0\.1|localhost):[1-9]\d{0,4}$/.test(site) && new URL(site).origin === site, 'site-origin')
  step('studio')
  browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--disable-background-networking', '--use-fake-device-for-media-stream'] })
  panel = await open('panel')
  const phone = await open('phone')
  await panel.goto('/')
  check(await panel.evaluate(() => localStorage.getItem('mur.web.owner') === null), 'fresh-owner')
  await button(panel, 'Мимика').click()
  await button(panel, 'Телефон').click()
  await expect(button(panel, 'Подключить по QR')).toBeEnabled({ timeout: 36000 }).catch(async reason => {
    console.log('READINESS', await panel.locator('.connection-help').allTextContents())
    throw reason
  })
  await expect(panel.locator('body')).not.toContainText(/MUR_TLS|MUR_WEB_ORIGIN|\.crt/)
  await panel.screenshot({ path: prefix + '-connect.png', animations: 'disabled', fullPage: true })

  step('cancel')
  const unused = await invitation()
  await button(panel, 'Отменить QR').click()
  await expect(panel.locator('.qr')).toHaveCount(0)
  await visit(phone, unused, '/local-phone')
  await button(phone, 'Подключиться').click()
  await expect(phone.getByRole('status')).toHaveText('Нет подключения')
  check(!(await inspectCamera(phone)).requests.length, 'cancelled-capture')

  step('pair')
  await visit(phone, await invitation(), '/local-phone')
  check(created, 'new-scene')
  await button(phone, 'Подключиться').click()
  await expect(phone.locator('.phrase')).toBeVisible()
  await expect(panel.locator('.phrase')).toBeVisible()
  const phrase = await phone.locator('.phrase').textContent()
  check(phrase && phrase === await panel.locator('.phrase').textContent(), 'mismatch')
  await button(panel, 'Подтвердить телефон').click()
  await expect(panel.locator('main')).toHaveAttribute('data-source', 'phone')
  await expect(phone.getByRole('status')).toHaveText('В студии').catch(async reason => {
    console.log('STATUS', await phone.getByRole('status').textContent(), await phone.evaluate(() =>
      window.testPeers.map(pc => [pc.signalingState, pc.iceConnectionState, pc.connectionState])))
    throw reason
  })
  check(signals > 0 && !(await inspectCamera(phone)).requests.length, 'before-consent')

  step('preview')
  await button(phone, 'Включить камеру').click()
  await expect(button(panel, 'Калибровать')).toBeEnabled({ timeout: 90000 }).catch(async reason => {
    const camera = await inspectCamera(phone)
    console.log('CAMERA', camera.state, camera.processed, camera.returnedImages,
      await phone.getByRole('status').textContent(), await phone.evaluate(() => window.testPeers.map(pc => pc.connectionState)))
    throw reason
  })
  await expect(button(phone, 'Калибровать')).toHaveCount(0)
  await button(panel, 'Калибровать').click()
  await expect(panel.locator('.calibration')).toContainText('Нейтральное положение сохранено')
  await show(phone, 2)
  await expect(panel.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  await show(phone, 0)
  await expect(panel.locator('#mouth-opening')).toHaveAttribute('display', 'none')

  step('obs')
  const obs = await open('obs')
  await button(panel, 'Вывод в OBS').click()
  const link = await panel.getByLabel('Адрес для OBS').inputValue()
  await visit(obs, link, '/obs')
  await button(panel, 'Подтвердить OBS').click()
  await expect(panel.getByRole('dialog')).toContainText('Источник подключён')
  await button(panel, 'Закрыть').click()
  await expect(phone.getByRole('status')).toHaveText('Подключено')
  await expect(obs.locator('#cat')).toBeVisible()
  const start = await obs.evaluate(() => performance.timeOrigin)
  await show(phone, 2)
  for (const page of [panel, obs]) {
    await expect(page.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  }

  step('cutout')
  await button(panel, 'Живое лицо').click()
  for (const page of [panel, obs]) {
    await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')
    await expect.poll(async () => (await canvasPixels(page)).opaque).toBeGreaterThan(1000)
  }
  check(await phone.evaluate(() => window.testPeers.filter(pc => pc.connectionState === 'connected').length === 2 &&
    window.testPeers.every(pc => !pc.getSenders().length && !pc.getReceivers().length &&
      !pc.getConfiguration().iceServers?.length)), 'direct-data-only')
  for (const [name, page] of Object.entries({ panel, phone, obs })) {
    await page.screenshot({ path: prefix + '-' + name + '.png', animations: 'disabled', fullPage: true,
      mask: [page.locator('.qr, .phrase, dialog')], omitBackground: page === obs })
  }

  step('obs-without-panel')
  await button(panel, 'Мимика').click()
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  await expect(panel.locator('main')).toContainText('Можно закрыть эту вкладку')
  const profile = panel.context()
  await panel.close()
  const duration = Number(process.env.MUR_STUDIO_SOAK_SECONDS || 0)
  const until = performance.now() + duration * 1000
  try {
    do {
      await show(phone, 0)
      await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'none')
      // Пережидаем срок подтверждения связи в 3 с. Старый кадр не пройдёт проверку.
      await obs.waitForTimeout(3300)
      await show(phone, 2)
      await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
      await expect(phone.getByRole('status')).toHaveText('Подключено')
    } while (performance.now() < until)
  } catch (reason) {
    const camera = await inspectCamera(phone)
    console.log('OBS', camera.state, camera.processed, await phone.getByRole('status').textContent(),
      await phone.evaluate(() => window.testPeers.map(pc => pc.connectionState)))
    throw reason
  } finally {
    panel = await open('panel', profile)
    await panel.goto('/')
  }
  await expect(button(panel, 'Калибровать')).toBeEnabled()
  await button(panel, 'Живое лицо').click()
  await expect.poll(async () => (await canvasPixels(obs)).opaque).toBeGreaterThan(1000)

  step('stop')
  await button(panel, 'Выключить камеру').click()
  await expect.poll(async () => (await inspectCamera(phone)).state).toBe('ended')
  for (const page of [panel, obs]) {
    await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
  }
  const camera = await inspectCamera(phone)
  check(camera.requests.length === 1 && camera.returnedImages > 0 && camera.processed > 0, 'one-capture')

  step('resume')
  await phone.reload()
  await button(phone, 'Вернуться к сцене').click()
  await expect(phone.getByRole('status')).toHaveText('Подключено')
  await expect(button(phone, 'Включить камеру')).toBeVisible()
  check(!(await inspectCamera(phone)).requests.length, 'no-auto-capture')
  await expect(panel.locator('.phrase')).toHaveCount(0)
  await button(phone, 'Стоп').click()
  await expect(phone.getByRole('status')).toHaveText('Нет подключения')
  await expect(panel.locator('main')).not.toHaveAttribute('data-source', 'phone')
  await button(panel, 'Вывод в OBS').click()
  check(await panel.getByLabel('Адрес для OBS').inputValue() === link &&
    await obs.evaluate(() => performance.timeOrigin) === start, 'stable-obs')
  console.log('CHECKED', { signals, processed: camera.processed, images: camera.returnedImages })
}

async function cleanup() {
  if (!created) return
  // Удаляем только сцену, полученную по событию created в новом профиле.
  check(await panel.evaluate(id => JSON.parse(localStorage.getItem('mur.web.owner'))?.scene === id, created), 'cleanup-owner')
  if (!await panel.getByRole('dialog').isVisible()) {
    await button(panel, 'Вывод в OBS').click()
  }
  await button(panel, 'Удалить сцену').click()
  await button(panel, 'Удалить навсегда').click()
  await panel.waitForFunction(() => localStorage.getItem('mur.web.owner') === null)
}

try {
  await verify()
} catch (error) {
  // В текстах ошибок Playwright встречаются ссылки и секреты приглашения.
  const lines = [...String(error?.stack).matchAll(/local-phone\.mjs:(\d+):\d+/g)].map(m => m[1])
  console.log('FAIL', stage, lines)
  process.exitCode = 1
} finally {
  await cleanup().catch(() => errors.add('cleanup'))
  await browser?.close().catch(() => errors.add('browser-close'))
}
if (errors.size) {
  console.log('FAIL', [...errors])
  process.exitCode = 1
}
if (!process.exitCode) {
  console.log('PASS local-phone')
}
