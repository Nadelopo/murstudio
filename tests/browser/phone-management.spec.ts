import QRCode from 'qrcode'
import { test, btn, expect, invitation, connectOutput, pair, visit } from './connected'
import { blink, blockStorage } from '../web/fixture'
import { extended } from '../support/addresses'

test('потеря управления телефоном заметна в первой вкладке, при возврате не нужен новый QR', async ({
  page, context, phone, obs,
}) => {
  await page.goto('/')
  await connectOutput(page, obs)
  await btn(page, 'Мимика').click()
  await btn(page, 'Телефон').click()
  await pair(page, phone)
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
  await btn(page, 'Компьютер').click()

  const second = await context.newPage()
  await second.goto('/')
  await expect(second.locator('main')).toHaveAttribute('data-source', 'phone')
  await expect(page.locator('.status')).toHaveText('Нет связи')
  await expect(page.getByRole('alert')).toContainText('Состояние вывода неизвестно')
  await blink(phone, obs)
  await btn(page, 'Возобновить управление').click()
  await expect(page.locator('main')).toHaveAttribute('data-source', 'phone')
  await expect(page.locator('.status')).toHaveText('Телефон')
  await expect(page.getByRole('alert')).toHaveCount(0)
  // Во второй вкладке открыт сам блок телефона. Причину потери прав
  // показывает общая панель, повтор в блоке подключения не нужен.
  await expect(btn(second, 'Телефон')).toHaveAttribute('aria-pressed', 'true')
  await expect(btn(second, 'Возобновить управление')).toHaveCount(1)
  await expect(second.getByRole('alert')).toHaveCount(1)
  await expect(second.getByRole('alert')).toContainText('Сцена открыта в другой вкладке')
  await expect(second.getByRole('alert')).toContainText('Состояние вывода неизвестно')
  await second.screenshot({ path: test.info().outputPath('owner-transferred.png'), animations: 'disabled' })
  await second.close()
  await blink(phone, obs)
  await btn(page, 'Вывод в OBS').click()
  await btn(page, 'Удалить сцену').click()
  await btn(page, 'Отмена').click()
  await expect(phone.getByRole('status')).toHaveText('Подключено')
  await btn(page, 'Удалить сцену').click()
  await btn(page, 'Удалить навсегда').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(obs.locator('#cat')).toBeHidden()
  await expect(phone.getByRole('status')).not.toHaveText('Подключено')
  expect(await page.evaluate(() => localStorage.getItem('mur.web.owner') === null)).toBe(true)
})

test('несохранённый ключ не теряется при запуске вывода или подготовке QR, отмена сохраняет эфир', async ({
  page, obs,
}) => {
  test.setTimeout(80000)
  await blockStorage(page)
  await page.goto('/')
  const url = await connectOutput(page, obs)
  await btn(page, 'Вывод в OBS').click()
  const modal = page.getByRole('dialog')
  await btn(page, 'Включить вывод').click()
  await expect(page.locator('main')).toHaveAttribute('data-streaming', 'true', { timeout: 20000 })
  await expect(modal).toBeVisible()
  await expect(modal).toContainText('Оставьте вкладку открытой')
  await expect(modal).not.toContainText('вкладку можно закрыть')
  await btn(page, 'Закрыть').click()
  await expect(page.getByRole('alert')).toContainText('Доступ к сцене не сохранён')
  await btn(page, 'Телефон').click()
  await btn(page, 'Перейти в Мимику').click()
  await invitation(page)
  await expect(page.getByRole('alert')).toContainText('Оставьте вкладку открытой')
  // В отчёте оставляем только демонстрационную строку, без адреса и ключа.
  const sample = await QRCode.toDataURL('Мурстудия. Пример кода для инструкции, без приглашения.', {
    errorCorrectionLevel: 'M', margin: 4, width: 440, color: { dark: '#1d1730', light: '#ffffff' },
  })
  await page.locator('.qr canvas').evaluate(async (canvas: HTMLCanvasElement, data) => {
    const image = new Image()
    image.src = data
    await image.decode()
    canvas.getContext('2d')!.drawImage(image, 0, 0)
  }, sample)
  for (const [width, height] of [[1440, 900], [1280, 720], [390, 844], [320, 640]]) {
    await page.setViewportSize({ width, height })
    const zoom = btn(page, 'Увеличить QR-код')
    await zoom.scrollIntoViewIfNeeded()
    const canvas = page.locator('.qr canvas')
    const bounds = await canvas.boundingBox()
    expect(bounds?.width).toBeGreaterThan(110)
    expect(bounds?.width).toBeCloseTo(bounds!.height, 0)
    expect(await page.evaluate(() => {
      const area = document.querySelector('aside')!
      return area.scrollWidth - area.clientWidth + document.documentElement.scrollWidth - innerWidth
    })).toBeLessThan(3)
    await zoom.click()
    const larger = page.locator('.scan-dialog canvas')
    await expect(larger).toBeVisible()
    const enlarged = await larger.boundingBox()
    expect(enlarged?.width).toBeGreaterThan(bounds!.width)
    expect(enlarged?.width).toBeCloseTo(enlarged!.height, 0)
    if (width === 390 || width === 1440) {
      await page.screenshot({
        path: test.info().outputPath('qr-zoom-' + width + '.png'), animations: 'disabled',
      })
    }
    await page.keyboard.press('Escape')
  }
  await btn(page, 'Отменить QR').click()
  await expect(page.locator('main')).toHaveAttribute('data-streaming', 'true')
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  const shape = await obs.locator('#mouth-opening').getAttribute('d')
  await expect.poll(() => obs.locator('#mouth-opening').getAttribute('d')).not.toEqual(shape)
  await btn(page, 'Сохранить доступ').click()
  await expect(page.getByRole('alert')).toContainText('Сохранить доступ пока не удалось')
  await page.evaluate(() => sessionStorage.setItem('allowStorage', '1'))
  await btn(page, 'Сохранить доступ').click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.reload()
  await expect(page.locator('main')).toHaveAttribute('data-streaming', 'true')
  await btn(page, 'Вывод в OBS').click()
  expect(await page.getByLabel('Адрес для OBS').inputValue() === url).toBe(true)
  await btn(page, 'Остановить вывод').click()
  await expect(obs.locator('#cat')).toBeHidden()
})

test('при временном запрете чтения остаются ключ и привязка текущей сцены', async ({ page, obs }) => {
  await blockStorage(page)
  await page.goto('/')
  await page.evaluate(() => sessionStorage.setItem('allowStorage', '1'))
  const url = await connectOutput(page, obs)
  await btn(page, 'Вывод в OBS').click()
  await page.evaluate(() => {
    sessionStorage.removeItem('allowStorage')
    window.dispatchEvent(new Event('offline'))
  })
  await btn(page, 'Возобновить управление').click()
  const modal = page.getByRole('dialog')
  await expect(modal).toContainText('Не удалось прочитать хранилище')
  await expect(modal).toContainText('Источник подключён')
  expect(await page.getByLabel('Адрес для OBS').inputValue() === url).toBe(true)
  await page.evaluate(() => sessionStorage.setItem('allowStorage', '1'))
  await btn(page, 'Сохранить доступ').click()
  await expect(modal.getByRole('alert')).toHaveCount(0)
})

test('заблокированная вкладка не показывает отозванную ссылку и не затирает новую при повторе записи', async ({
  page, context, obs,
}) => {
  await blockStorage(page)
  await page.goto('/')
  await page.evaluate(() => sessionStorage.setItem('allowStorage', '1'))
  const first = await connectOutput(page, obs)
  await btn(page, 'Вывод в OBS').click()
  await page.evaluate(() => sessionStorage.removeItem('allowStorage'))

  const other = await context.newPage()
  await other.goto('/')
  await btn(other, 'Вывод в OBS').click()
  const address = other.getByLabel('Адрес для OBS')
  expect(await address.inputValue() === first).toBe(true)
  await btn(other, 'Перевыпустить').click()
  await btn(other, 'Перевыпустить').click()
  await expect.poll(async () => await address.isVisible() && await address.inputValue() !== first).toBe(true)
  const fresh = await address.inputValue()
  await expect(obs.locator('#cat')).toBeHidden()
  await other.close()

  await btn(page, 'Возобновить управление').click()
  await expect(page.getByRole('dialog')).toContainText('Не удалось прочитать хранилище')
  await expect(btn(page, 'Перевыпустить')).toBeVisible()
  await expect(page.getByLabel('Адрес для OBS')).toHaveCount(0)
  await page.evaluate(() => sessionStorage.setItem('allowStorage', '1'))
  await btn(page, 'Сохранить доступ').click()
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveCount(0)
  expect(await page.getByLabel('Адрес для OBS').inputValue() === fresh).toBe(true)

  await page.reload()
  expect(await connectOutput(page, obs) === fresh).toBe(true)
})

test('подтверждение удаления без ссылки сбрасывается при переходе к другой сцене', async ({
  page, context,
}) => {
  await page.goto('/')
  await btn(page, 'Вывод в OBS').click()
  await btn(page, 'Отозвать ссылку').click()
  await btn(page, 'Отозвать').click()
  await expect(btn(page, 'Создать ссылку OBS')).toBeVisible()
  await btn(page, 'Удалить сцену').click()
  await expect(btn(page, 'Удалить навсегда')).toBeVisible()
  const second = await context.newPage()
  await second.goto('/')
  await btn(second, 'Вывод в OBS').click()
  await btn(second, 'Удалить сцену').click()
  await btn(second, 'Удалить навсегда').click()
  await expect(second.getByRole('dialog')).toHaveCount(0)
  await btn(second, 'Вывод в OBS').click()
  await btn(second, 'Отозвать ссылку').click()
  await btn(second, 'Отозвать').click()
  await expect(btn(second, 'Создать ссылку OBS')).toBeVisible()
  await btn(page, 'Возобновить управление').click()
  await expect(btn(page, 'Создать ссылку OBS')).toBeVisible()
  await expect(btn(page, 'Удалить навсегда')).toHaveCount(0)
  await second.close()
})

if (extended) {
  test('90 секунд QR, возврат к панели, отказ по просроченному ключу и новый код', async ({
    page, phone,
  }) => {
    test.setTimeout(135000)
    await page.goto('/')
    await btn(page, 'Мимика').click()
    await btn(page, 'Телефон').click()
    // Не тратим таймаут на истечение кода, если тестовый HTTPS не запустился.
    await expect(btn(page, 'Подключить по QR')).toBeVisible({ timeout: 10000 })
    const start = performance.now()
    const url = await invitation(page)
    await page.reload()
    await expect(page.locator('.pairing')).toContainText('Прежний QR')
    await expect(page.locator('.qr canvas')).toHaveCount(0)
    await expect(btn(page, 'Отменить QR')).toHaveCount(0, { timeout: 95000 })
    expect(performance.now() - start).toBeGreaterThanOrEqual(89500)
    await visit(phone, url)
    await btn(phone, 'Подключиться').click()
    await expect(phone.getByRole('alert')).toContainText('недействителен')
    await expect(page.locator('.pairing')).toContainText('Время вышло')
    await pair(page, phone)
    await expect(page.locator('.pairing')).toContainText('В студии', { timeout: 16000 })
  })
}
