import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { cpus, platform, release, totalmem } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Page } from '@playwright/test'
import { btn, connectOutput, desktopCamera, expect, pair, test } from './connected'
import { loadArt, value } from './art'
import { inspectCamera } from './synthetic-camera'
import { enable } from '../web/media'
import { recordOutput } from '../support/recording'
import { instrumentCamera } from '../support/sampling'
import { observeTiming, readSamples, rtcStats, sampleCpu, startSampling, summarize } from '../support/measure'

const allow = 'Показать глаза и рот в эфире'
const slices = ['computer', 'phone', 'fragments'] as const
type Phase = typeof slices[number]

async function showFragments(phone: Page, obs: Page) {
  let clicks = 0
  await expect.poll(async () => {
    if (await obs.locator('#inserts').getAttribute('visibility') === 'visible') {
      return true
    }
    if (await btn(phone, allow).isVisible() && await btn(phone, allow).isEnabled()) {
      await btn(phone, allow).click({ timeout: 5000 })
      clicks++
    }
    return false
  }, { timeout: 15000, intervals: [100, 200, 300] }).toBe(true)
  return clicks
}

async function measure(mode: Phase, sender: Page, obs: Page, seconds: number) {
  const from = Date.now() + 400
  const to = from + seconds * 1000
  await Promise.all([startSampling(sender, from, to), startSampling(obs, from, to)])
  await delay(Math.max(0, from - Date.now()))
  const cpu = sampleCpu()
  let reapproved = 0
  let next = from + 60000
  while (Date.now() < to) {
    await delay(Math.min(1000, to - Date.now()))
    if (Date.now() >= next) {
      console.info(mode, Math.round((Date.now() - from) / 1000), 'с')
      next += 60000
    }
    // Если трекер потерял лицо, телефон сам не возвращает вырезы.
    // Действие тестировщика учитываем отдельно, прежнее лицо должно исчезнуть.
    if (mode === 'fragments' && await btn(sender, allow).isVisible() && await btn(sender, allow).isEnabled()) {
      await expect(obs.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
      reapproved += await showFragments(sender, obs)
    }
  }

  const end = sampleCpu()
  const [sent, received] = await Promise.all([readSamples(sender), readSamples(obs)])
  const metrics = summarize(sent, received, seconds, cpu, end, from)
  console.info(mode, JSON.stringify({ ...metrics, reapproved }))
  expect(metrics.motion.worker?.p50).toBeGreaterThan(0)
  expect(metrics.motion.age?.p95).toBeLessThan(300)
  expect(metrics.motion.paired).toBeGreaterThan(seconds)
  expect(metrics.drawFps).toBeGreaterThan(1)
  if (mode === 'fragments') {
    expect(metrics.fragments.paired).toBeGreaterThan(seconds)
    expect(metrics.fragments.age?.p95).toBeLessThan(300)
    expect(metrics.maskFps).toBeGreaterThan(1)
  } else {
    expect(metrics.masks).toBe(0)
    expect(metrics.fragments.sent).toBe(0)
  }
  return { mode, from, ...metrics, reapproved }
}

test('запись трёх источников на одном приёмнике с измерением задержек', async ({ browser, page, phone, obs }) => {
  const seconds = Number(process.env.MUR_STUDIO_SOAK_SECONDS)
  if (!Number.isInteger(seconds) || seconds < 10 || seconds > 3600) {
    throw new Error('Для каждого источника укажите от 10 до 3600 секунд.')
  }

  test.setTimeout((seconds * slices.length + 180) * 1000)
  await desktopCamera(page)
  await page.addInitScript(observeTiming, 'panel' as const)
  await obs.addInitScript(observeTiming, 'obs' as const)
  await phone.addInitScript(instrumentCamera)
  await phone.addInitScript(observeTiming, 'phone' as const)
  await page.goto('/')
  const editor = await loadArt(page, {
    name: 'Мандарин.svg', mimeType: 'image/svg+xml', buffer: readFileSync('docs/examples/mandarin.svg'),
  })
  await value(editor, 'Положение Y, %', 49)
  await btn(page, 'Симметрия глаз').click()
  await btn(page, 'Рот').click()
  await value(editor, 'Положение Y, %', 69)
  await btn(page, 'Применить').click()
  await expect(editor).toHaveCount(0)
  await btn(page, 'Мимика').click()
  await btn(page, 'Включить камеру').click()
  await expect(btn(page, 'Калибровать')).toBeEnabled({ timeout: 22000 })
  const link = await connectOutput(page, obs)
  const documentId = await obs.evaluate(() => performance.timeOrigin)
  await btn(page, 'Вывод в OBS').click()
  expect(await page.getByLabel('Адрес для OBS').inputValue() === link).toBe(true)
  await page.getByLabel('Код из терминала').fill('549216')
  await btn(page, 'Включить вывод').click()
  await expect(page.locator('main')).toHaveAttribute('data-streaming', 'true', { timeout: 35000 })
  await expect(btn(page, 'Калибровать')).toBeEnabled({ timeout: 15000 })
  await expect.poll(() => obs.locator('#head').getAttribute('transform')).not.toContain('rotate(0.00 ')

  mkdirSync('.qa/recordings', { recursive: true })
  const folder = mkdtempSync('.qa/recordings/studio-')
  const file = join(folder, 'output.webm')
  const report = {
    host: { os: platform(), release: release(), browser: browser.version(), cpu: cpus()[0].model,
      logical: cpus().length, ram: totalmem() },
    started: Date.now(),
    initialApprovals: 0, phases: [] as Awaited<ReturnType<typeof measure>>[],
  }
  console.info('Каталог записи', folder)
  const stop = await recordOutput(obs, file)
  const save = (extra = {}) => writeFileSync(join(folder, 'metrics.json'), JSON.stringify({ ...report, ...extra }, null, 2))
  try {
    report.phases.push(await measure('computer', page, obs, seconds))
    save()
    await btn(page, 'Телефон').click()
    await pair(page, phone)
    await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
    await enable(phone)
    report.phases.push(await measure('phone', phone, obs, seconds))
    save()

    await btn(page, 'Живое лицо').click()
    await expect(btn(phone, allow)).toBeEnabled({ timeout: 15000 })
    await page.close()
    report.initialApprovals = await showFragments(phone, obs)
    expect(report.initialApprovals).toBeGreaterThan(0)
    report.phases.push(await measure('fragments', phone, obs, seconds))
    expect(await obs.evaluate(() => performance.timeOrigin)).toBe(documentId)
    await expect(phone.getByRole('status')).toHaveText('Подключено')
    await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'custom')
    expect(await rtcStats(phone)).toEqual({ sessions: 1, tracks: 0 })
    expect(await rtcStats(obs)).toEqual({ sessions: 1, tracks: 0 })
    expect((await inspectCamera(phone)).requests).toHaveLength(1)
    expect((await inspectCamera(phone)).workers).toBe(1)
  } finally {
    const video = { ...await stop(), bytes: statSync(file).size }
    save({ video })
    console.info('Запись', video)
    expect(video.seconds).toBeGreaterThanOrEqual(report.phases.length * seconds)
  }
  await btn(phone, 'Стоп').click()
  await expect.poll(async () => (await inspectCamera(phone)).state).toBe('ended')
})
