import type { Browser, Page } from 'playwright-core'
import { openBrowser } from './background'
import type { Exchange } from './hostedPhone'

export const phoneSite = 'https://murstudio.firexvue.chatgpt.site'

export class BrowserUnavailable extends Error {}

// Сайт принимает запросы из браузера. Изолируем этот профиль от локального
// движка OBS с его разрешениями, ключами и доступом к устройствам.
export function siteConnection(origin: string) {
  const preview = process.env.MUR_E2E === '1' && /^https:\/\/localhost:\d+$/.test(origin)
  if (origin !== phoneSite && !preview) throw new Error('Недопустимый адрес сайта')

  const address = origin + '/local-phone'
  let current: Promise<Page> | undefined
  let running: Browser | undefined
  let idle: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let active = 0

  async function open() {
    const browser = await openBrowser(false, Date.now() + 20000).catch(() => { throw new BrowserUnavailable() })
    try {
      if (stopped) throw new Error('Студия закрыта')
      running = browser
      const context = await browser.newContext({
        acceptDownloads: false, permissions: [], serviceWorkers: 'block',
        javaScriptEnabled: false, ignoreHTTPSErrors: preview,
      })
      await context.route('**/*', route => {
        const request = route.request()
        if ((request.method() === 'GET' && request.url() === address) ||
            (request.method() === 'POST' && request.url() === origin + '/local-signal')) {
          return route.continue()
        }
        return route.abort('blockedbyclient')
      })
      const page = await context.newPage()
      page.on('crash', () => {
        if (running === browser) void release()
      })
      const response = await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 8000 })
      if (response?.status() !== 200 || page.url() !== address || response.request().redirectedFrom() ||
          response.headers()['x-murstudio-page'] !== 'local-phone-v1' ||
          !/^text\/html(?:;|$)/i.test(response.headers()['content-type'] ?? '')) {
        throw new Error('Нет страницы телефона')
      }
      return page
    } catch (reason) {
      if (running === browser) running = undefined
      await browser.close().catch(() => {})
      throw reason
    }
  }

  async function release(expected = current) {
    if (!expected || expected !== current) return
    current = undefined
    const browser = running
    running = undefined
    if (browser) await browser.close().catch(() => {})
    else await expected.catch(() => {})
  }

  async function use<T>(action: (page: Page) => Promise<T>) {
    if (stopped) throw new Error('Студия закрыта')
    clearTimeout(idle)
    active++
    const entry = current ??= open()
    let page: Page | undefined
    try {
      page = await entry
      if (stopped || page.isClosed()) throw new Error('Браузер закрыт')
      return await action(page)
    } catch (reason) {
      // Ошибка одного запроса не должна оборвать опрос другой сцены.
      if (!page || page.isClosed()) await release(entry)
      throw reason
    } finally {
      active--
      if (!active && !stopped && running) idle = setTimeout(() => release(), 15000)
    }
  }

  const post: Exchange = packet => {
    const body = JSON.stringify(packet)
    if (Buffer.byteLength(body) > 65536) return Promise.reject(new Error('Размер запроса'))
    return use(page => page.evaluate(async input => {
      if (location.href !== input.address) throw new Error('Неверная страница')
      const response = await fetch('/local-signal', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: input.body,
        mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error',
        referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(4500),
      })
      if (response.status !== 200 || !response.headers.get('content-type')?.startsWith('application/json')) {
        throw new Error('Сайт не подтвердил запрос')
      }
      const text = await response.text()
      if (text.length > 128 * 1024) throw new Error('Размер ответа')
      return JSON.parse(text)
    }, { address, body }))
  }

  async function close() {
    stopped = true
    clearTimeout(idle)
    await release()
  }

  return { check: () => use(async page => page.url() === address), post, close }
}
