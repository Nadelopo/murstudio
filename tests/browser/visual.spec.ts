import type { Page } from '@playwright/test'
import { test, expect } from './fixture'
import { button, canvasPixels } from './synthetic-camera'

async function snapshot(page: Page, name: string) {
  await page.mouse.move(1, 1)
  await page.screenshot({ path: test.info().outputPath(name + '.png'), fullPage: true, animations: 'disabled' })
}

async function start(page: Page) {
  await page.goto('/')
  await page.evaluate(() => document.fonts.ready)
  await expect(page).toHaveTitle('Мурстудия · Аватар для OBS')
  await expect(page.locator('svg#cat')).toBeVisible()
  expect(await page.locator('vite-error-overlay').count()).toBe(0)
}

test('четыре эталонных состояния в размере макета, одна сцена и отсутствие видеоследа', async ({ page }) => {
  await page.setViewportSize({ width: 1586, height: 992 })
  const begin = new Date('2026-01-01T10:00:00Z')
  await page.clock.install({ time: begin })
  await page.clock.pauseAt(new Date(begin.getTime() + 1000))
  await start(page)
  const character = page.locator('#cat')
  const box = await character.boundingBox()
  await page.clock.runFor(740)
  await expect(page.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  await snapshot(page, 'voice')

  await button(page, 'Мимика').click()
  await page.clock.runFor(6520)
  expect(await character.boundingBox()).toEqual(box)
  await expect(page.locator('#lid-right')).toHaveAttribute('visibility', 'visible')
  await expect(page.locator('#lid-left')).toHaveAttribute('visibility', 'hidden')
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
  expect((await canvasPixels(page)).opaque).toBe(0)
  await snapshot(page, 'avatar')

  const loaded = page.waitForResponse(response => response.url().endsWith('.png') && response.ok())
  await button(page, 'Живое лицо').click()
  await page.clock.runFor(65)
  await loaded
  await expect(async () => {
    await page.clock.runFor(80)
    expect(await page.locator('#inserts').getAttribute('visibility')).toBe('visible')
  }).toPass({ timeout: 5000 })
  expect(await character.boundingBox()).toEqual(box)
  const data = await canvasPixels(page)
  expect(data.centers).toEqual([255, 255, 255])
  expect(data.unmasked).toBe(0)
  expect(data.feather).toBeGreaterThan(5000)
  await page.clock.runFor(850)
  await snapshot(page, 'cutout')

  await button(page, 'Голос').click()
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
  expect((await canvasPixels(page)).opaque).toBe(0)
  expect((await canvasPixels(page)).feather).toBe(0)
  await page.clock.runFor(385)
  await page.keyboard.press('f')
  await expect(page.locator('main')).toHaveCSS('background-color', 'rgb(0, 255, 0)')
  await expect(page.locator('#decoration')).toHaveCSS('display', 'none')
  await expect(page.locator('.status')).toHaveCount(0)
  await snapshot(page, 'obs')
})

test('на ширине телефонов, планшетов, ноутбуков и десктопов нет горизонтальной прокрутки', async ({ page }) => {
  test.setTimeout(50000)
  await start(page)
  const sizes = [
    [320, 640], [374, 740], [375, 740], [390, 844], [639, 800], [640, 800], [641, 800],
    [768, 1024], [899, 880], [900, 880], [901, 800], [1024, 768], [1110, 830], [1111, 830],
    [1280, 720], [1280, 734], [1280, 735], [1280, 736], [1366, 768], [1440, 900], [1586, 992], [1920, 1080],
  ]
  const issues: string[] = []
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height })
    for (const mode of ['Голос', 'Мимика', 'Живое лицо']) {
      await button(page, mode).click()
      if (mode === 'Живое лицо') {
        await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')
      }
      const result = await page.evaluate(() => {
        const panel = document.querySelector('aside')!
        const targets = document.querySelectorAll('h1,h2,.status,button,.privacy,aside,header,.modes')
        const overflow = Array.from(targets)
          .filter(item => item.scrollWidth > item.clientWidth + 2)
          .map(item => item.className + ' ' + item.textContent?.slice(0, 22))
        const vertical = panel.scrollHeight - panel.clientHeight
        const body = document.documentElement.scrollWidth - innerWidth
        return { body, vertical, overflow }
      })

      if (result.body > 0 || result.overflow.length || (width >= 1280 && result.vertical > 1)) {
        issues.push(width + ' ' + mode + ' ' + JSON.stringify(result))
      }
      if ([390, 1024, 1366].includes(width) && mode !== 'Мимика') {
        await snapshot(page, width + '-' + mode)
      }
    }
  }

  expect(issues).toEqual([])
})
