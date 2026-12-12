import { test, expect } from './fixture'
import { button } from './synthetic-camera'
import { visit } from '../web/fixture'

test('личная ссылка OBS привязана к профилю, сохраняет фон и отзывается без участия старой панели', async ({
  page, browser, context, baseURL,
}) => {
  test.setTimeout(80000)
  const obs = await browser.newPage({ baseURL, permissions: [], serviceWorkers: 'block' })
  const errors: string[] = []
  obs.on('pageerror', e => errors.push(e.name))
  await obs.route('**/*', route => {
    if (new URL(route.request().url()).origin === baseURL) {
      return route.continue()
    }
    errors.push('Внешний запрос')
    return route.abort()
  })
  const open = async (panel = page) => {
    await button(panel, 'Вывод в OBS').click()
    await expect(panel.getByRole('dialog')).toBeVisible()
  }
  try {
    await page.goto('/')
    await expect(page).toHaveTitle('Мурстудия · Аватар для OBS')
    await button(page, 'Мимика').click()
    await button(page, 'Выбрать персонажа').click()
    await button(page, 'Панда').click()
    await open()
    const field = page.getByLabel('Адрес для OBS')
    await expect(field).toBeVisible()
    const link = await field.inputValue()
    expect(link.startsWith(baseURL + '/obs#') && link.split('#')[1]?.length === 66).toBe(true)
    await expect(button(page, 'Включить вывод')).toBeEnabled()
    await field.evaluate((input: HTMLInputElement) => { input.value = 'http://localhost:4173/obs#••••••••••••' })
    await page.screenshot({ path: test.info().outputPath('private.png'), animations: 'disabled' })
    await field.evaluate((input: HTMLInputElement, address) => { input.value = address }, link)
    await visit(obs, link)
    await expect(obs.locator('#cat')).toBeHidden()
    await button(page, 'Подтвердить OBS').click()
    await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'panda')
    await button(page, 'Включить вывод').click()
    await expect(page.getByRole('dialog')).toBeHidden({ timeout: 20000 })
    await expect(page.locator('main')).toHaveAttribute('data-streaming', 'true')
    await page.close()
    await obs.reload()
    await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'panda')
    await expect.poll(() => obs.locator('#head').getAttribute('transform')).not.toContain('rotate(0.00 ')
    const next = await context.newPage()
    await next.addInitScript(() => {
      window.WebSocket = class extends WebSocket {
        constructor(...args: ConstructorParameters<typeof WebSocket>) {
          super(...args)
          Object.assign(window, { ownerSocket: this })
        }
      }
    })
    await next.goto('/')
    await expect(next.locator('main')).toHaveAttribute('data-streaming', 'true')
    await expect(next.locator('#cat')).toHaveAttribute('data-character', 'panda')
    await open(next)
    expect(await next.getByLabel('Адрес для OBS').inputValue() === link).toBe(true)
    await button(next, 'Остановить вывод').click()
    await expect(obs.locator('#cat')).toBeHidden()
    await obs.reload()
    await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'panda')
    await expect(obs.locator('#cat')).toBeHidden()
    await button(next, 'Демо').click()
    await open(next)
    await button(next, 'Включить вывод').click()
    await expect(next.getByRole('dialog')).toBeHidden({ timeout: 20000 })
    await expect(obs.locator('#cat')).toBeVisible()
    // Поток SSE может закрыться раньше, чем WebSocket сообщит о смене
    // владельца. Сохраняем этот порядок независимо от планировщика браузера.
    await next.evaluate(() => {
      const ws = (window as typeof window & { ownerSocket: WebSocket }).ownerSocket
      const message = ws.onmessage!
      const closed = ws.onclose!
      const queue: (() => void)[] = []
      ws.onmessage = event => {
        if (JSON.parse(event.data).type === 'error') {
          queue.push(() => message.call(ws, event))
        } else {
          message.call(ws, event)
        }
      }
      ws.onclose = event => {
        queue.push(() => closed.call(ws, event))
        document.body.dataset.replaced = 'yes'
      }
      window.addEventListener('release-owner', () => queue.forEach(deliver => deliver()), { once: true })
    })
    const takeover = await context.newPage()
    await takeover.goto('/')
    await expect(takeover.locator('main')).toHaveAttribute('data-streaming', 'true')
    await expect(next.locator('.status')).toHaveText('Нет связи')
    await expect(next.locator('body')).toHaveAttribute('data-replaced', 'yes')
    await expect(next.getByRole('alert')).toContainText('Связь с выводом потеряна')
    await next.evaluate(() => window.dispatchEvent(new Event('release-owner')))
    await expect(button(next, 'Возобновить управление')).toBeVisible()
    await expect(next.getByRole('alert')).toHaveCount(1)
    await expect(next.getByRole('alert')).toContainText('Фоновый захват может продолжаться')
    await expect(next.getByRole('alert')).toContainText('Сцена открыта в другой вкладке')
    await button(next, 'Возобновить управление').click()
    await expect(next.locator('main')).toHaveAttribute('data-streaming', 'true')
    await takeover.close()
    await open(next)
    await button(next, 'Отозвать ссылку').click()
    await button(next, 'Отозвать').click()
    await expect(obs.locator('#cat')).toBeHidden()
    await expect(button(next, 'Создать ссылку OBS')).toBeVisible()
    const stopping = performance.now()
    const acknowledged = next.waitForResponse(response => response.url().endsWith('/_mur/command'), { timeout: 12500 })
    await button(next, 'Остановить вывод').click()
    await expect(next.locator('main')).toHaveAttribute('data-streaming', 'false')
    const cleared = performance.now()
    expect((await acknowledged).ok()).toBe(true)
    console.info('Остановка после отзыва, мс', {
      clear: Math.round(cleared - stopping),
      response: Math.round(performance.now() - stopping),
    })
    await expect(next.getByRole('dialog')).toBeHidden()
    await expect(next.locator('vite-error-overlay')).toHaveCount(0)
    expect(errors).toEqual([])
  } finally {
    await obs.close()
  }
})
