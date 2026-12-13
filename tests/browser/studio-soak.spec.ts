import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { cpus, platform, release, totalmem } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Page } from '@playwright/test'
import { btn, connectOutput, desktopCamera, enable, expect, pair, test } from './connected'
import { loadArtWithStandardFace, value } from './art'
import { inspectCamera } from './synthetic-camera'
import { recordOutput } from '../support/recording'
import { instrumentCamera } from '../support/sampling'
import { observeTiming, readSamples, rtcStats, sampleCpu, startSampling, summarize } from '../support/measure'

const slices = ['computer', 'phone', 'fragments'] as const
type Phase = typeof slices[number]

async function measure(mode: Phase, sender: Page, obs: Page, seconds: number) {
  const from = Date.now() + 400
  const to = from + seconds * 1000
  await Promise.all([startSampling(sender, from, to), startSampling(obs, from, to)])
  await delay(Math.max(0, from - Date.now()))
  const cpu = sampleCpu()
  let next = from + 60000
  while (Date.now() < to) {
    await delay(Math.min(1000, to - Date.now()))
    if (Date.now() >= next) {
      console.info(mode, Math.round((Date.now() - from) / 1000), 'с')
      next += 60000
    }
  }

  const end = sampleCpu()
  const [sent, received] = await Promise.all([readSamples(sender), readSamples(obs)])
  const metrics = summarize(sent, received, seconds, cpu, end, from)
  console.info(mode, JSON.stringify(metrics))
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
  return { mode, from, ...metrics }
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
  let previewRetries = 0
  phone.on('websocket', socket => {
    socket.on('framesent', ({ payload }) => {
      if (typeof payload === 'string' && JSON.parse(payload).type === 'previewRetry') previewRetries++
    })
  })
  await page.goto('/')
  const editor = await loadArtWithStandardFace(page, {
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
    phases: [] as Awaited<ReturnType<typeof measure>>[],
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
    await expect(btn(page, 'Калибровать')).toBeEnabled({ timeout: 16000 })
    report.phases.push(await measure('phone', phone, obs, seconds))
    save()

    await btn(page, 'Живое лицо').click()
    await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible', { timeout: 15000 })
    await expect(obs.locator('#inserts')).toHaveAttribute('visibility', 'visible', { timeout: 15000 })
    expect(await rtcStats(phone)).toEqual({ sessions: 2, active: 2, tracks: 0 })
    expect(previewRetries).toBe(0)
    await page.close()
    report.phases.push(await measure('fragments', phone, obs, seconds))
    expect(await obs.evaluate(() => performance.timeOrigin)).toBe(documentId)
    await expect(phone.getByRole('status')).toHaveText('Подключено')
    await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'custom')
    // Закрытие RTC иногда опережает закрытие сокета панели. При такой
    // очередности телефон может один раз запросить повтор превью.
    const stats = await rtcStats(phone)
    console.info('После закрытия панели', stats, { previewRetries })
    expect(previewRetries).toBeLessThanOrEqual(1)
    expect(stats.sessions).toBeLessThanOrEqual(2 + previewRetries)
    expect(stats).toMatchObject({ active: 1, tracks: 0 })
    expect(await rtcStats(obs)).toEqual({ sessions: 1, active: 1, tracks: 0 })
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
