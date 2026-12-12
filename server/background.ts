import { chromium, type Browser } from 'playwright-core'
import type { Launch, LiveCommand, Packet } from '../src/obs/protocol'
import type { Wardrobe } from '../src/art/model'

export async function openBrowser(test: boolean, deadline = Infinity) {
  const args = ['--disable-background-networking', '--autoplay-policy=no-user-gesture-required']
  if (test) args.push('--use-fake-device-for-media-stream')

  for (const channel of ['chrome', 'msedge', undefined]) {
    const timeout = Math.min(10000, deadline - Date.now())
    if (timeout <= 0) break
    try {
      return await chromium.launch({ channel, headless: true, chromiumSandbox: true, args, timeout })
    } catch {
      // На компьютере может быть установлен только один из двух браузеров.
    }
  }
  throw new Error('Не удалось запустить фоновый браузер. Нужен Chrome или Edge.')
}

export type Background = ReturnType<typeof background>

// Используется свой временный профиль только для локального приложения.
// Команды принимают данные, произвольные адреса и исполняемый код не принимаются.
export function background(port: number, test: boolean, engineKey: string,
  deliver: (packet: Packet) => void, fail: (message: string) => void) {
  const origin = 'http://localhost:' + port
  let closed = false
  let browser: Browser | undefined
  let update: ((command: LiveCommand) => Promise<void>) | undefined
  let apply: ((wardrobe: Wardrobe) => Promise<void>) | undefined

  async function close() {
    closed = true
    update = undefined
    apply = undefined
    await browser?.close().catch(() => {})
  }

  async function start(options: Launch, wardrobe?: Wardrobe) {
    browser = await openBrowser(test)
    if (closed) {
      await close()
      throw new Error('Запуск отменён.')
    }

    browser.on('disconnected', () => {
      if (!closed) fail('Фоновый браузер завершил работу.')
    })
    const context = await browser.newContext({ serviceWorkers: 'block' })
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.href === origin + '/_engine' && route.request().method() === 'GET') {
        return route.continue({ headers: { ...route.request().headers(), 'x-murstudio-engine': engineKey } })
      }
      if (url.origin === origin && (url.pathname === '/mark.svg' ||
        url.pathname.startsWith('/assets/') || url.pathname === '/models/face_landmarker.task') &&
        route.request().method() === 'GET') return route.continue()

      return route.abort('blockedbyclient')
    })
    if (test) {
      const { simulateInputs } = await import('../tests/support/background')
      await simulateInputs(context)
    } else if (options.source !== 'demo') {
      // Только выбранный вид входа, только этот origin, только до close().
      await context.grantPermissions([options.source], { origin })
    }

    const page = await context.newPage()
    page.on('crash', () => fail('Сбой страницы вывода. Повторите запуск.'))
    page.on('pageerror', () => fail('Ошибка обработки фонового входа.'))
    await page.exposeFunction('murPublish', (packet: Packet) => {
      if (!closed) deliver(packet)
    })
    await page.exposeFunction('murFailure', (error: string) => {
      if (!closed) fail(error)
    })
    await page.goto(origin + '/_engine', { timeout: 15000 })
    await page.waitForFunction(() => !!window.murOwner, undefined, { timeout: 10000 })
    const message = await page.evaluate(async ({ opts, art }) => {
      try {
        await window.murOwner!.start(opts, art)
        return ''
      } catch (reason) {
        return reason instanceof Error ? reason.message : 'Источник недоступен.'
      }
    }, { opts: options, art: wardrobe })
    if (message) throw new Error(message)

    update = async command => {
      await page.evaluate(change => window.murOwner!.update(change), command)
    }
    apply = async next => {
      await page.evaluate(value => window.murOwner!.apply(value), next)
    }
  }

  return { start, update: (command: LiveCommand) => update?.(command), apply: (next: Wardrobe) => apply?.(next), close }
}
