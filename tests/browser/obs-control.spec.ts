import type { Page } from '@playwright/test'
import { test, expect } from './fixture'
import { button, canvasPixels } from './synthetic-camera'

// Две управляющие вкладки остаются доступны только в прежнем открытом режиме.
test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem('mur.legacy', 'true'))
})

async function streaming(page: Page, active: boolean) {
  await expect(page.locator('main')).toHaveAttribute('data-streaming', String(active), { timeout: 25000 })
}

async function startDemo(page: Page) {
  await button(page, 'Вывод в OBS').click()
  await button(page, 'Включить вывод').click()
  await streaming(page, true)
  await expect(page.getByRole('dialog')).toBeHidden()
}

async function stopDemo(page: Page) {
  await button(page, 'Вывод в OBS').click()
  await button(page, 'Остановить вывод').click()
  await streaming(page, false)
  await expect(page.getByRole('dialog')).toBeHidden()
}

test('две панели синхронизируют настройки, старый показ не может остановить новый', async ({ context, page }) => {
  test.setTimeout(80000)
  test.info().annotations.push({ type: 'expected-command-rejection' })
  await context.addInitScript(() => {
    Object.defineProperties(navigator.mediaDevices, {
      enumerateDevices: { configurable: true, value: async () => [] },
      getUserMedia: { configurable: true, value: () => { throw new Error('Включение устройства запрещено') } },
    })
  })
  await page.goto('/')
  const other = await context.newPage()
  await other.goto('/')
  const scene = await context.newPage()
  await scene.goto('/obs')
  await startDemo(page)
  await streaming(other, true)
  const change = page.waitForRequest(r => r.url().endsWith('/_mur/command') && r.postDataJSON().action === 'change')
  await button(page, 'Мимика').click()
  const previous = await (await change).headerValue('x-murstudio-revision')
  expect(previous).toBeTruthy()
  await expect(other.locator('main')).toHaveAttribute('data-mode', 'avatar')
  const slider = (tab: Page) => tab.getByRole('slider', { name: 'Сглаживание' })
  await slider(other).focus()
  await slider(other).press('End')
  await expect(slider(page)).toHaveValue('100')
  await Promise.all([slider(page).press('Home'), slider(other).press('ArrowLeft')])
  await expect.poll(async () => {
    const values = await Promise.all([slider(page).inputValue(), slider(other).inputValue()])
    return values[0] === values[1] && values[0] !== '100'
  }).toBe(true)
  await stopDemo(other)
  await streaming(page, false)
  await button(page, 'Демо').click()
  await startDemo(page)
  await streaming(other, true)
  const result = await page.evaluate(async revision => {
    const response = await fetch('/_mur/command', {
      method: 'POST',
      headers: {
        'X-Murstudio': 'panel',
        'Content-Type': 'application/json',
        'X-Murstudio-Revision': revision!,
      },
      body: JSON.stringify({ action: 'stop' }),
    })
    return { status: response.status, error: (await response.json()).error }
  }, previous)
  expect(result.status).toBe(400)
  expect(result.error).toContain('Показ уже изменился')
  await button(other, 'Живое лицо').click()
  await expect(scene.locator('#inserts')).toHaveAttribute('visibility', 'visible')
  await streaming(page, true)
  await stopDemo(page)
  await expect(scene.locator('#cat')).toBeHidden()
})

test('при потере связи панель очищает маски и показания и предлагает остановить процесс', async ({ page }) => {
  test.setTimeout(50000)
  await page.addInitScript(() => {
    const Stream = window.EventSource
    window.EventSource = class extends Stream {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options)
        Object.assign(window, {
          loseConnection: () => {
            this.close()
            this.dispatchEvent(new Event('error'))
          },
        })
      }
    }
  })
  await page.goto('/')
  await button(page, 'Живое лицо').click()
  await startDemo(page)
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')
  await expect(page.locator('.performance')).toHaveText(/\d+ FPS/)
  await page.evaluate(() => (window as typeof window & { loseConnection(): void }).loseConnection())
  await expect(page.locator('.status')).toHaveText('Нет связи')
  await expect(page.locator('.performance')).toHaveText(/— FPS/)
  await expect(button(page, 'Калибровать')).toBeDisabled()
  expect((await canvasPixels(page)).opaque).toBe(0)
  await button(page, 'Вывод в OBS').click()
  await expect(page.getByRole('dialog')).toContainText('Состояние вывода неизвестно')
  await expect(page.getByRole('dialog')).toContainText('Ctrl+C')
  await button(page, 'Остановить вывод').click()
  await streaming(page, false)
})
