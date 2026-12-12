import { test as base, expect, type BrowserContext, type Page } from '@playwright/test'
import jsQR from 'jsqr'

export { expect }

export type Open = (kind: 'panel' | 'phone' | 'obs') => Promise<Page>
const sizes = {
  panel: { width: 1440, height: 900 },
  obs: { width: 900, height: 900 },
  phone: { width: 390, height: 844 },
}

declare global {
  interface Window {
    networkTest: {
      connections: RTCPeerConnection[]
      sent: string[]
      signalTypes: string[]
      inputCalls: number
      copied: string
      sockets: WebSocket[]
    }
  }
}

export const test = base.extend<{ open: Open }>({
  open: async ({ browser, baseURL }, use) => {
    if (!baseURL || !/^https:\/\/localhost:474[345]$/.test(baseURL)) throw new Error('Нужен локальный стенд')
    const origin = baseURL
    const contexts: BrowserContext[] = []
    const errors: string[] = []
    const external = new Set<string>()
    await use(async kind => {
      const context = await browser.newContext({
        baseURL: origin, viewport: sizes[kind], permissions: [], serviceWorkers: 'block',
        ignoreHTTPSErrors: true,
      })
      contexts.push(context)
      await context.route('**/*', route => {
        const url = new URL(route.request().url())
        if (url.origin === origin || url.protocol === 'data:' || url.protocol === 'blob:') return route.continue()
        external.add(url.origin)
        return route.abort('blockedbyclient')
      })
      await context.addInitScript(() => {
        const state = window.networkTest = {
          connections: [] as RTCPeerConnection[], sent: [] as string[], sockets: [] as WebSocket[],
          signalTypes: [] as string[], copied: '', inputCalls: 0,
        }
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true, value: { writeText: async (value: string) => { state.copied = value } },
        })
        if (navigator.mediaDevices) {
          if (!Object.hasOwn(navigator.mediaDevices, 'getUserMedia')) {
            Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
              configurable: true, value: async () => {
                state.inputCalls++
                throw new Error('Ввод с устройств запрещён')
              },
            })
          }
          if (!Object.hasOwn(navigator.mediaDevices, 'enumerateDevices')) {
            Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
              configurable: true, value: async () => [],
            })
          }
        }
        // Наблюдаем настоящий транспорт. В журнале нет SDP, приглашений и ключей.
        const proto = RTCPeerConnection.prototype
        proto.setLocalDescription = new Proxy(proto.setLocalDescription, {
          apply(local, pc: RTCPeerConnection, args) {
            if (!state.connections.includes(pc)) state.connections.push(pc)
            return Reflect.apply(local, pc, args)
          },
        })
        const data = RTCDataChannel.prototype
        data.send = new Proxy(data.send, {
          apply(send, channel, args) {
            if (state.sent.length >= 180) state.sent.shift()
            state.sent.push(typeof args[0] === 'string' ? args[0] : 'binary')
            return Reflect.apply(send, channel, args)
          },
        })
        const ws = WebSocket.prototype
        const write = ws.send
        ws.send = function (packet) {
          if (!state.sockets.includes(this)) state.sockets.push(this)
          if (state.signalTypes.length >= 150) state.signalTypes.shift()
          state.signalTypes.push(typeof packet === 'string' ? JSON.parse(packet).type : 'binary')
          return write.call(this, packet)
        }
      })
      context.on('page', page => {
        page.on('pageerror', error => errors.push(kind + ' ' + error.message.slice(0, 100).replace(/[\w-]{22,}/g, '…')))
        page.on('websocket', socket => {
          if (socket.url() !== origin.replace('https:', 'wss:') + '/signal') external.add('unexpected WebSocket')
        })
      })
      return context.newPage()
    })
    for (const context of contexts) await context.close()
    expect(errors).toEqual([])
    expect(Array.from(external)).toEqual([])
  },
})

export function btn(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true })
}

export async function blockStorage(panel: Page) {
  await panel.addInitScript(() => {
    const storage = window.localStorage
    Object.defineProperty(window, 'localStorage', {
      get() {
        if (!sessionStorage.getItem('allowStorage')) {
          throw new DOMException('Storage disabled', 'SecurityError')
        }

        return storage
      },
    })
  })
}

export async function makeScene(panel: Page, name = 'Картошка') {
  await panel.goto('/')
  await btn(panel, name).click()
  await btn(panel, 'Создать сцену').click()
  await expect(btn(panel, 'Скопировать ссылку OBS')).toBeVisible()
  return copySource(panel)
}

export async function copySource(panel: Page) {
  await btn(panel, 'Скопировать ссылку OBS').click()
  const url = await panel.evaluate(() => window.networkTest.copied)
  checkLink(panel, url, '/obs')
  return url
}

function checkLink(panel: Page, url: string, pathname: string) {
  const match = new URL(url)
  expect(match.origin === new URL(panel.url()).origin && match.pathname === pathname && !match.search &&
    /^#[a-zA-Z0-9_-]{22}\.[a-zA-Z0-9_-]{43}$/.test(match.hash)).toBe(true)
}

export async function visit(page: Page, link: string) {
  // Навигация с настоящим фрагментом без URL в названиях шагов Playwright.
  await page.goto('/mark.svg')
  await page.evaluate(url => location.replace(url), link)
  const path = new URL(link).pathname
  await page.waitForURL(url => url.pathname === path && !url.hash)
}

export async function invite(panel: Page) {
  await btn(panel, 'Подключить телефон').click()
  const canvas = panel.locator('.qr canvas')
  await expect(canvas).toBeVisible()
  const rgba = await canvas.evaluate((el: HTMLCanvasElement) => {
    const data = el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data
    let bytes = ''
    for (let i = 0; i < data.length; i += 8192) bytes += String.fromCharCode(...data.slice(i, i + 8192))
    return { data: btoa(bytes), w: el.width, h: el.height }
  })
  const code = jsQR(new Uint8ClampedArray(Buffer.from(rgba.data, 'base64')), rgba.w, rgba.h)
  if (!code) throw new Error('Нарисованный QR нечитаем')
  checkLink(panel, code.data, '/phone')
  return code.data
}

export async function attachViewer(panel: Page, obs: Page, link: string) {
  await visit(obs, link)
  await expect(obs.locator('svg#cat')).toBeVisible()
  await btn(panel, 'Подтвердить OBS').click()
  await expect(panel.getByText('Источник подключён.', { exact: false })).toBeVisible()
}

export async function attachPhone(panel: Page, phone: Page, qr: string) {
  await visit(phone, qr)
  await btn(phone, 'Подключиться').click()
  await expect(phone.locator('.phrase')).toBeVisible()
  const phrase = await phone.locator('.phrase').textContent()
  expect(!!phrase && phrase === await panel.locator('.phrase').textContent()).toBe(true)
  await btn(panel, 'Подтвердить телефон').click()
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
  await expect(panel.getByRole('status')).toHaveText('Подключено')
}

export async function setup(open: Open, name?: string) {
  const panel = await open('panel')
  const obs = await open('obs')
  const phone = await open('phone')
  const source = await makeScene(panel, name)
  await attachViewer(panel, obs, source)
  const qr = await invite(panel)
  await attachPhone(panel, phone, qr)
  return { panel, phone, obs, source, qr }
}

export async function blink(phone: Page, obs: Page) {
  await btn(phone, 'Подмигнуть').click()
  await expect(obs.locator('#lid-left')).toHaveAttribute('visibility', 'visible')
  await expect(obs.locator('#lid-right')).toHaveAttribute('visibility', 'hidden')
  await expect(obs.locator('#lid-left')).toHaveAttribute('visibility', 'hidden')
}
