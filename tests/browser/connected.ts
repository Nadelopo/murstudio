import type { Page } from '@playwright/test'
import jsQR from 'jsqr'
import { test as base, expect } from './fixture'
import { visit, btn } from '../web/fixture'
import { testCamera } from '../web/media'
import { inspectCamera, syntheticCamera } from './synthetic-camera'
import { mobile as phoneOrigin } from '../support/addresses'

type Peers = {
  phone: Page
  obs: Page
}

export const test = base.extend<Peers>({
  phone: async ({ browser }, use) => {
    const phone = await browser.newPage({
      baseURL: phoneOrigin, ignoreHTTPSErrors: true, serviceWorkers: 'block', permissions: [],
      viewport: { width: 390, height: 844 },
    })
    await testCamera(phone)
    await isolated(phone, phoneOrigin, use)
  },
  obs: async ({ browser, baseURL }, use) => {
    const viewer = await browser.newPage({
      baseURL, serviceWorkers: 'block', permissions: [], viewport: { width: 1080, height: 1080 },
    })
    await viewer.addInitScript(() => {
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        value: () => { throw new Error('Включение устройства на приёмнике') },
      })
    })
    await isolated(viewer, baseURL!, use)
  },
})

export async function isolated(page: Page, origin: string, use: (page: Page) => Promise<void>) {
  const issues: string[] = []
  page.on('pageerror', e => issues.push(e.name))
  page.on('console', message => {
    if (message.type() === 'error' && !message.text().includes('XNNPACK') &&
        !message.text().includes('WebSocket connection to')) {
      issues.push(message.text().slice(0, 100).replace(/[\w-]{22,}/g, '…'))
    }
  })
  page.on('websocket', socket => {
    if (socket.url() !== origin.replace('http', 'ws') + '/signal') {
      issues.push('Посторонний WebSocket')
    }
  })
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin === origin || url.protocol === 'data:' || url.protocol === 'blob:') {
      return route.continue()
    }
    issues.push('Внешний запрос')
    return route.abort()
  })
  try {
    await use(page)
  } finally {
    await page.close()
    expect(issues).toEqual([])
  }
}

export async function connectOutput(panel: Page, obs: Page) {
  await btn(panel, 'Вывод в OBS').click()
  const address = panel.getByLabel('Адрес для OBS')
  await expect(address).toBeVisible()
  const link = await address.inputValue()
  expect(link.startsWith(new URL(panel.url()).origin + '/obs#')).toBe(true)
  await visit(obs, link)
  await btn(panel, 'Подтвердить OBS').click()
  await expect(panel.getByRole('dialog')).toContainText('Источник подключён')
  await btn(panel, 'Закрыть').click()
  await expect(obs.locator('#cat')).toBeVisible()
  return link
}

export async function invitation(panel: Page) {
  await btn(panel, 'Подключить по QR').click()
  const data = await panel.locator('.qr canvas').evaluate((canvas: HTMLCanvasElement) => {
    const { width, height } = canvas
    const rgba = canvas.getContext('2d')!.getImageData(0, 0, width, height).data
    let bytes = ''
    for (let i = 0; i < rgba.length; i += 8192) {
      bytes += String.fromCharCode(...rgba.slice(i, i + 8192))
    }
    return { width, height, image: btoa(bytes) }
  })
  const code = jsQR(new Uint8ClampedArray(Buffer.from(data.image, 'base64')), data.width, data.height)
  if (!code) {
    throw new Error('QR-код не читается')
  }
  expect(code.data.startsWith(phoneOrigin + '/phone#') && new URL(code.data).hash.length === 67).toBe(true)
  return code.data
}

export async function pair(panel: Page, phone: Page, url?: string) {
  await visit(phone, url ?? await invitation(panel))
  await btn(phone, 'Подключиться').click()
  await expect(phone.locator('.phrase')).toBeVisible()
  const phrase = await phone.locator('.phrase').textContent()
  expect(!!phrase && phrase === await panel.locator('.phrase').textContent()).toBe(true)
  await btn(panel, 'Подтвердить телефон').click()
  await expect(panel.locator('main')).toHaveAttribute('data-source', 'phone')
}

export { btn, expect, visit }

// Признак запуска на самом телефоне нужен и после закрытия панели.
// При повторном разрешении ждём новый результат, а не последний до остановки.
export async function enable(phone: Page, permission: 'Включить камеру' | 'Только мимика' = 'Включить камеру') {
  const before = await inspectCamera(phone)
  await btn(phone, permission).click()
  await expect(btn(phone, 'Выключить камеру')).toBeVisible({ timeout: 24000 })
  await expect.poll(async () => {
    const camera = await inspectCamera(phone)
    return camera.state === 'live' && camera.processed > before.processed && !!camera.result
  }, { timeout: 24000 }).toBe(true)
}

export async function calibrate(panel: Page) {
  await expect(btn(panel, 'Калибровать')).toBeEnabled({ timeout: 16000 })
  await btn(panel, 'Калибровать').click()
  await expect(panel.locator('.calibration')).toContainText('Нейтральное положение сохранено')
}

export async function desktopCamera(page: Page) {
  await syntheticCamera(page)
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
      configurable: true,
      value: async () => [{ label: 'Тестовая камера', kind: 'videoinput', deviceId: 'original-cam', groupId: 'usb' }],
    })
    Object.defineProperty(MediaStreamTrack.prototype, 'label', { get: () => 'Тестовая камера' })
  })
}
