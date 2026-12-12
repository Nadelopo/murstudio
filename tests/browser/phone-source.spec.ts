import { test, btn, enable, expect, visit, invitation, connectOutput, pair, desktopCamera } from './connected'
import { blink } from '../web/fixture'
import { inspectCamera, show, syntheticCamera } from './synthetic-camera'
import { mobile } from '../support/addresses'

test('сначала телефон из Голоса, затем OBS, отказ камеры, возврат к демо в том же выводе', async ({
  page, phone, obs,
}) => {
  test.setTimeout(80000)
  await page.goto('/')
  const main = page.locator('main')
  await expect(main).toHaveAttribute('data-mode', 'voice')
  await btn(page, 'Телефон').click()
  await btn(page, 'Перейти в Мимику').click()
  await expect(page.getByLabel('Разрешение камеры')).toHaveCount(0)
  await expect(page.locator('.pairing')).toContainText('Ждём OBS')
  await page.screenshot({ path: test.info().outputPath('studio-phone.png'), animations: 'disabled' })
  const link = await invitation(page)
  await btn(page, 'Увеличить QR-код').click()
  await expect(page.getByRole('dialog', { name: 'QR-код для подключения' })).toBeVisible()
  await page.keyboard.press('Escape')
  await pair(page, phone, link)
  await expect(phone.getByRole('status')).toHaveText('В студии', { timeout: 16000 })
  await expect(page.locator('.pairing')).toContainText('В студии')
  expect((await inspectCamera(phone)).requests).toHaveLength(0)
  await connectOutput(page, obs)
  const first = await obs.evaluate(() => performance.timeOrigin)
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
  await expect(page.locator('.pairing')).toContainText('Камера выключена')
  await blink(phone, obs)
  await phone.evaluate(() => { document.body.dataset.deny = '1' })
  await btn(phone, 'Включить камеру').click()
  await expect(page.locator('.pairing')).toContainText('проверьте разрешение')
  await phone.evaluate(() => { delete document.body.dataset.deny })
  await enable(phone)
  await expect(page.locator('.connection-list')).toContainText('В эфире')
  await page.screenshot({ path: test.info().outputPath('studio-live.png'), animations: 'disabled' })
  await btn(page, 'Демо').click()
  await expect(main).toHaveAttribute('data-streaming', 'true', { timeout: 20000 })
  await expect(main).toHaveAttribute('data-source', 'demo')
  await expect.poll(async () => (await inspectCamera(phone)).state).toBe('ended')
  expect(await obs.evaluate(() => performance.timeOrigin)).toBe(first)
  await btn(page, 'Вывод в OBS').click()
  await btn(page, 'Остановить вывод').click()
  await expect(obs.locator('#cat')).toBeHidden()
})

test('камера ПК и отмена QR, один телефон, камера и возврат без повторной привязки OBS', async ({
  page, context, browser, phone, obs, baseURL,
}) => {
  const seconds = Number(process.env.MUR_PAIR_SECONDS ?? 1)
  test.setTimeout(100000)
  await syntheticCamera(page)
  await page.goto('/')
  await btn(page, 'Мимика').click()
  await btn(page, 'Включить камеру').click()
  await expect(btn(page, 'Калибровать')).toBeEnabled({ timeout: 22000 })
  const source = await connectOutput(page, obs)
  await btn(page, 'Телефон').click()
  const cancelled = await invitation(page)
  await btn(page, 'Отменить QR').click()
  await visit(phone, cancelled)
  await btn(phone, 'Подключиться').click()
  await expect(phone.getByRole('alert')).toContainText('недействителен')
  expect((await inspectCamera(page)).state).toBe('live')
  const url = await invitation(page)
  await pair(page, phone, url)
  expect((await inspectCamera(page)).state).toBe('ended')
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
  const second = await browser.newPage({
    baseURL: mobile, ignoreHTTPSErrors: true, serviceWorkers: 'block', permissions: [],
  })
  await second.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: () => { throw new Error('Включение устройства на втором телефоне') },
    })
  })
  await visit(second, url)
  await btn(second, 'Подключиться').click()
  await expect(second.getByRole('alert')).toContainText('недействителен')
  await second.close()
  await page.close()
  await enable(phone)
  const before = await inspectCamera(phone)
  test.setTimeout(100000 + seconds * 1000)
  const now = performance.now()
  await phone.evaluate(async duration => {
    const begin = performance.now()
    const sample = window as import('./synthetic-camera').CameraWindow
    while (performance.now() - begin < duration * 1000) {
      sample.probe.angle = Math.sin((performance.now() - begin) / 800) * 0.18
      await new Promise(resolve => setTimeout(resolve, 64))
    }
  }, seconds)
  const after = await inspectCamera(phone)
  console.info('Без панели', JSON.stringify({
    seconds: (performance.now() - now) / 1000, frames: after.processed - before.processed,
    starts: after.requests.length, workers: after.workers,
  }))
  expect(after.processed - before.processed).toBeGreaterThan(seconds)
  expect(after.requests).toHaveLength(1)
  await expect(phone.getByRole('status')).toHaveText('Подключено')
  await show(phone, 2)
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  const back = await context.newPage()
  await desktopCamera(back)
  await back.goto(baseURL!)
  await expect(back.locator('main')).toHaveAttribute('data-source', 'phone')
  await btn(back, 'Компьютер').click()
  await expect(phone.getByRole('status')).toHaveText('Подключено')
  await btn(back, 'Включить камеру').click()
  await expect.poll(async () => (await inspectCamera(phone)).state).toBe('ended')
  await expect(back.locator('main')).toHaveAttribute('data-source', 'camera', { timeout: 20000 })
  expect((await inspectCamera(back)).requests).toHaveLength(1)
  await btn(back, 'Вывод в OBS').click()
  expect(await back.getByLabel('Адрес для OBS').inputValue() === source).toBe(true)
  await back.getByLabel('Код из терминала').fill('549216')
  await btn(back, 'Включить вывод').click()
  await expect(back.locator('main')).toHaveAttribute('data-streaming', 'true', { timeout: 30000 })
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline', { timeout: 15000 })
  await btn(back, 'Вывод в OBS').click()
  await btn(back, 'Остановить вывод').click()
  await expect(obs.locator('#cat')).toBeHidden()
})

test('выбор пресета сохраняется в фоне даже при закрытии панели и задержке ползунков', async ({
  page, obs, context,
}) => {
  test.setTimeout(50000)
  await page.goto('/')
  const link = await connectOutput(page, obs)
  await btn(page, 'Вывод в OBS').click()
  await btn(page, 'Включить вывод').click()
  await expect(page.locator('main')).toHaveAttribute('data-streaming', 'true', { timeout: 20000 })
  let release!: () => void
  const delay = new Promise<void>(resolve => { release = resolve })
  await page.route('**/_mur/command', async route => {
    if (route.request().postDataJSON().action === 'change') {
      await delay
    }
    await route.continue()
  })
  const pending = page.waitForRequest(request => request.url().endsWith('/_mur/command'))
  await page.locator('input[type=range]').first().press('ArrowUp')
  await pending
  await btn(page, 'Выбрать персонажа').click()
  await btn(page, 'Акула').click()
  await expect(page.locator('.gallery')).toBeHidden()
  await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'shark')
  const applied = page.waitForResponse(response => response.url().endsWith('/_mur/command'))
  release()
  expect((await applied).ok()).toBe(true)
  await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'shark')
  await btn(page, 'Выбрать персонажа').click()
  await btn(page, 'Лягушка').click()
  await expect(page.locator('.gallery')).toBeHidden()
  await page.close()
  await obs.reload()
  await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'frog')
  const back = await context.newPage()
  await back.goto('/')
  await expect(back.locator('main')).toHaveAttribute('data-streaming', 'true')
  await expect(btn(back, 'Выбрать персонажа')).toHaveText('Лягушка')
  await btn(back, 'Вывод в OBS').click()
  expect(await back.getByLabel('Адрес для OBS').inputValue() === link).toBe(true)
  await btn(back, 'Остановить вывод').click()
  await expect(obs.locator('#cat')).toBeHidden()
})

test('без настроенного HTTPS есть подсказка и повтор, локальная студия доступна', async ({ page }) => {
  await page.route('**/_mur/phone', route => route.fulfill({
    json: { origin: '', error: 'Укажите HTTPS-адрес MUR_WEB_ORIGIN и перезапустите pnpm start.' },
  }))
  await page.goto('/')
  await btn(page, 'Телефон').click()
  await expect(page.getByText('Настроить подключение')).toBeVisible()
  await expect(page.getByText(/MUR_WEB_ORIGIN/)).toBeVisible()
  await expect(btn(page, 'Подключить по QR')).toHaveCount(0)
  await btn(page, 'Проверить готовность').click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: test.info().outputPath('no-https.png'), fullPage: true, animations: 'disabled' })
  await btn(page, 'Компьютер').click()
  await btn(page, 'Живое лицо').click()
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')
})

test('повтор после отказа фона при возврате с телефона запускает именно демо', async ({ page, phone, obs }) => {
  test.setTimeout(60000)
  test.info().annotations.push({ type: 'expected-command-rejection' })
  const panel = page.waitForResponse(response => response.url().endsWith('/_mur/panel'))
  await page.goto('/')
  expect(await (await panel).headerValue('x-murstudio-inputs')).toBe('synthetic')
  await btn(page, 'Мимика').click()
  const link = await connectOutput(page, obs)
  await btn(page, 'Телефон').click()
  await pair(page, phone)
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })

  // На стенде воспроизводим отказ фонового процесса уже после смены
  // поколения. Запрашиваем отсутствующее устройство у тестового Chrome.
  await page.route('**/_mur/command', route => {
    const command = route.request().postDataJSON()
    expect(command.options.source).toBe('demo')
    command.options.source = 'camera'
    command.options.label = 'Несуществующая тестовая камера'
    command.code = '549216'
    return route.continue({ postData: JSON.stringify(command) })
  }, { times: 1 })
  const response = page.waitForResponse(value => value.url().endsWith('/_mur/command'))
  await btn(page, 'Демо').click()
  expect((await response).status()).toBe(400)
  await expect(page.locator('main')).toHaveAttribute('data-source', 'stopped')
  await expect(page.locator('.source')).toContainText('Выберите его по имени')
  await btn(page, 'Вывод в OBS').click()
  expect(await page.getByLabel('Адрес для OBS').inputValue() === link).toBe(true)
  await btn(page, 'Повторить запуск демо').click()
  await expect(page.locator('main')).toHaveAttribute('data-streaming', 'true', { timeout: 20000 })
  await expect(page.locator('main')).toHaveAttribute('data-source', 'demo')
  await expect.poll(() => obs.locator('#head').getAttribute('transform')).not.toContain('rotate(0.00 ')
  await btn(page, 'Вывод в OBS').click()
  await btn(page, 'Остановить вывод').click()
  await expect(obs.locator('#cat')).toBeHidden()
})
