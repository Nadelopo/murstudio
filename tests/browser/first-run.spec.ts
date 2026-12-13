import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { artLayout, value } from './art'
import { btn, calibrate, connectOutput, desktopCamera, enable, expect, invitation, pair, test, visit } from './connected'
import { inspectCamera, show } from './synthetic-camera'

// Свой рисунок без готовой разметки или правил. У листика есть отдельная группа.
const fruit = readFileSync('docs/examples/mandarin.svg')

async function addCharacter(panel: Page) {
  await btn(panel, 'Выбрать персонажа').click()
  const chooser = panel.waitForEvent('filechooser')
  await btn(panel, 'Загрузить').click()
  await (await chooser).setFiles({
    name: 'Мандарин.svg', mimeType: 'image/svg+xml', buffer: fruit,
  })

  const editor = panel.getByRole('dialog', { name: 'Настройка лица' })
  await btn(panel, 'Стандартное лицо').click()
  await value(editor, 'Положение Y, %', 49)
  await btn(panel, 'Симметрия глаз').click()
  await btn(panel, 'Рот').click()
  await value(editor, 'Положение Y, %', 69)
  await btn(panel, 'Реакции').click()
  const rules = panel.getByRole('dialog', { name: 'Реакции', exact: true })
  await btn(panel, 'Добавить правило').click()
  await rules.getByLabel('Событие').selectOption({ label: 'Открытие рта' })
  await rules.getByLabel('Слой', { exact: true }).selectOption({ label: 'leaf' })
  await rules.getByLabel('Действие').selectOption({ label: 'Поворот' })
  await btn(panel, 'По уровню').click()
  await value(rules, 'Порог, 0.05–1', .2)
  await btn(panel, 'Проверить реакцию').click()
  await expect(rules.locator('[data-layer=leaf]')).toHaveAttribute('transform', /rotate\(/)
  await btn(panel, 'В черновик').click()
  await btn(panel, 'Применить').click()
  await expect(editor).toHaveCount(0)
  await expect(btn(panel, 'Выбрать персонажа')).toHaveText('Мандарин')
  return artLayout(panel.locator('.character > #cat'))
}

async function moving(obs: Page) {
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline', { timeout: 12000 })
  await expect(obs.locator('[data-layer=leaf]')).toHaveAttribute('transform', /rotate\([1-9]/)
}

async function neutral(obs: Page) {
  await expect(obs.locator('[data-layer=leaf]')).toBeVisible()
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'none')
  await expect.poll(() => obs.locator('[data-layer=leaf]').getAttribute('transform')).toBeNull()
}

test('первый эфир в чистых профилях — свой рисунок, отказ, QR, обрыв сети и возврат в одну сцену', async ({
  page, phone, obs, context,
}) => {
  test.setTimeout(120000)
  await page.goto('/')
  await expect(page).toHaveTitle('Мурстудия · Аватар для OBS')
  const layout = await addCharacter(page)
  const source = await connectOutput(page, obs)
  const root = obs.locator('#cat')
  await expect(root.locator('[data-layer=leaf]')).toBeVisible()
  expect(await artLayout(root)).toEqual(layout)
  await btn(page, 'Вывод в OBS').click()
  await btn(page, 'Включить вывод').click()
  await expect(page.locator('main')).toHaveAttribute('data-streaming', 'true', { timeout: 20000 })

  await btn(page, 'Телефон').click()
  await btn(page, 'Перейти в Мимику').click()
  await visit(phone, await invitation(page))
  await btn(phone, 'Подключиться').click()
  await btn(page, 'Отказать').click()
  await expect(phone.getByRole('alert')).toContainText('Доступ не подтверждён')
  expect((await inspectCamera(phone)).requests).toHaveLength(0)
  await expect(page.locator('main')).toHaveAttribute('data-streaming', 'true')
  await moving(obs)

  await pair(page, phone)
  const status = phone.getByRole('status')
  await expect(status).toHaveText('Подключено', { timeout: 16000 })
  await neutral(obs)
  await enable(phone)
  await calibrate(page)
  await expect(page.locator('.connection-list')).toContainText('В эфире')
  await page.close()
  await show(phone, 2)
  await moving(obs)
  await obs.reload()
  await moving(obs)
  expect(await artLayout(root)).toEqual(layout)
  expect((await inspectCamera(phone)).requests).toHaveLength(1)
  await obs.screenshot({ path: test.info().outputPath('first-run.png'), omitBackground: true })

  // Отключаем сеть только у телефонного профиля. При повторном подключении
  // камера должна остаться выключенной до нового действия на телефоне.
  await phone.context().setOffline(true)
  try {
    await expect(status).not.toHaveText('Подключено')
    await neutral(obs)
    await expect.poll(async () => (await inspectCamera(phone)).state, { timeout: 12000 }).toBe('ended')
  } finally {
    await phone.context().setOffline(false)
  }
  await expect(status).toHaveText('Подключено', { timeout: 20000 })
  expect((await inspectCamera(phone)).requests).toHaveLength(1)
  await neutral(obs)
  await show(phone, 0)
  await enable(phone)
  await show(phone, 2)
  await moving(obs)

  const back = await context.newPage()
  await desktopCamera(back)
  await back.goto('/')
  await expect(back.locator('main')).toHaveAttribute('data-source', 'phone')
  await expect(btn(back, 'Выбрать персонажа')).toHaveText('Мандарин')
  expect((await inspectCamera(back)).requests).toHaveLength(0)
  await btn(phone, 'Стоп').click()
  await expect(status).toHaveText('Нет подключения')
  expect((await inspectCamera(phone)).state).toBe('ended')
  await neutral(obs)
  await expect(back.locator('main')).toHaveAttribute('data-source', 'stopped')
  await btn(back, 'Демо').click()
  await btn(back, 'Вывод в OBS').click()
  expect(await back.getByLabel('Адрес для OBS').inputValue() === source).toBe(true)
  await btn(back, 'Включить вывод').click()
  await expect(back.locator('main')).toHaveAttribute('data-streaming', 'true', { timeout: 20000 })
  await moving(obs)
  await btn(back, 'Вывод в OBS').click()
  await btn(back, 'Остановить вывод').click()
  await expect(root).toBeHidden()
})
