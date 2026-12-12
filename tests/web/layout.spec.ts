import type { Page, TestInfo } from '@playwright/test'
import { btn, expect, test } from './fixture'
import { cameraPair, enable } from './media'

async function fits(page: Page) {
  const horizontal = await page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth - innerWidth
    const clipped = [...document.querySelectorAll('button')].some(element => {
      const box = element.getBoundingClientRect()
      return box.left < -1 || box.right > innerWidth + 1 || element.scrollWidth > element.clientWidth + 2
    })
    return { overflow, clipped }
  })
  expect(horizontal.overflow).toBeLessThanOrEqual(1)
  expect(horizontal.clipped).toBe(false)
}

async function shot(page: Page, info: TestInfo, file: string) {
  await page.evaluate(() => document.fonts.ready)
  await fits(page)
  // Приглашение, контрольная фраза и ручной вывод адреса в отчёт не попадают.
  await expect(page.locator('.qr, .manual, .phrase')).toHaveCount(0)
  expect(await page.evaluate(() => location.hash.length + location.search.length)).toBe(0)
  await page.screenshot({ path: info.outputPath(file + '.png'), fullPage: true, animations: 'disabled', omitBackground: true })
}

test('большая и узкая панель, шесть образов без переполнения', async ({ open }, info) => {
  const page = await open('panel')
  await page.goto('/')
  await expect(btn(page, 'Создать сцену')).toBeVisible()
  await expect(page.getByRole('group', { name: 'Персонаж' }).getByRole('button')).toHaveCount(6)
  await shot(page, info, 'web-start')
  for (const [width, height] of [[1920, 1080], [1280, 720], [1024, 768], [915, 412], [768, 1024], [390, 844], [320, 568]]) {
    await page.setViewportSize({ width, height })
    await fits(page)
  }
  await btn(page, 'Создать сцену').click()
  await expect(btn(page, 'Подключить телефон')).toBeVisible()
  await fits(page)
  await btn(page, 'Подключить телефон').click()
  await expect(page.locator('.qr')).toBeVisible()
  await fits(page)
  await btn(page, 'Отменить QR').click()
  await page.setViewportSize({ width: 1280, height: 720 })
  await shot(page, info, 'web-setup')
})

test('сцена, приватное превью и чистый вывод в двух ориентациях', async ({ open }, info) => {
  test.setTimeout(50000)
  const { panel, phone, obs } = await cameraPair(open, 0, 'Лягушка')
  await shot(panel, info, 'web-panel')
  await shot(phone, info, 'web-phone')
  await shot(obs, info, 'web-output')
  await btn(panel, 'Панда').click()
  await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'panda')
  await panel.close()
  await enable(phone)
  await shot(phone, info, 'web-camera')
  for (const [width, height] of [[320, 568], [360, 740], [430, 932], [568, 320], [740, 360], [844, 390]]) {
    await phone.setViewportSize({ width, height })
    await fits(phone)
  }
  await shot(phone, info, 'web-landscape')
  await btn(phone, 'Стоп').click()
})
