import { readFileSync, writeFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { loadArt } from './art'
import { btn, connectOutput, expect, pair, test } from './connected'
import { inspectCamera, show } from './synthetic-camera'
import { enable } from '../web/media'

type MotionWindow = typeof window & {
  movement: {
    turns: number
    returns: number
    peak: number
    first: number
    otherChanges: number
  }
}

async function observeLayers(obs: Page) {
  await obs.evaluate(() => {
    const movement = { turns: 0, returns: 0, peak: 0, first: 0, otherChanges: 0 }
    Object.assign(window, { movement })
    const ears = document.querySelector<SVGGElement>('[data-layer="ears"]')!
    const options = { attributeFilter: ['transform'], attributeOldValue: true }
    new MutationObserver(changes => {
      for (const change of changes) {
        if (change.oldValue === null) {
          movement.turns++
          movement.first ||= performance.now()
        }
      }

      if (!ears.hasAttribute('transform')) {
        movement.returns++
        return
      }
      const angle = ears.getAttribute('transform')!.match(/rotate\(([^)]+)\)/)?.[1]
      movement.peak = Math.max(movement.peak, Number(angle))
    }).observe(ears, options)

    // Голова движется целиком. Следим за независимыми смещениями обёрток.
    const other = new MutationObserver(changes => { movement.otherChanges += changes.length })
    for (const layer of ['body', 'head', 'scarf']) {
      other.observe(document.querySelector('[data-layer="' + layer + '"]')!, options)
    }
  })
}

test('подмигивание с камеры телефона без панели и микрофона поворачивает только уши зайца', async ({
  page, phone, obs,
}) => {
  test.setTimeout(75000)
  await page.goto('/')
  await btn(page, 'Мимика').click()
  await connectOutput(page, obs)
  await btn(page, 'Телефон').click()
  await pair(page, phone)
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })

  const editor = await loadArt(page, {
    name: 'Заяц.svg', mimeType: 'image/svg+xml', buffer: readFileSync('docs/examples/rabbit.svg'),
  })
  await editor.getByRole('button', { name: 'Реакции', exact: true }).click()
  const rules = page.getByRole('dialog', { name: 'Реакции', exact: true })
  const rule = { on: 'wink', target: 'ears', action: 'rotate', degrees: 14, durationMs: 240, cooldownMs: 1200 }
  await rules.locator('input[type=file][accept*=".json"]').setInputFiles({
    name: 'wink.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(rule)),
  })
  await expect(rules.getByLabel('Событие', { exact: true })).toHaveValue('wink')
  await rules.getByRole('button', { name: 'В черновик' }).click()
  await editor.getByRole('button', { name: 'Применить', exact: true }).click()
  await expect(editor).toHaveCount(0)
  const ears = obs.locator('[data-layer=ears]')
  await expect(ears).toBeVisible()
  await page.close()

  await enable(phone)
  await btn(phone, 'Калибровать').click()
  await expect(phone.getByText('Откалибровано', { exact: true })).toBeVisible()
  const probe = await inspectCamera(phone)
  expect(probe.requests).toHaveLength(1)
  expect(probe.requests[0].audio).toBe(false)
  expect(await phone.locator('video').evaluate((node: HTMLVideoElement) =>
    (node.srcObject as MediaStream).getAudioTracks().length)).toBe(0)

  await observeLayers(obs)
  await show(phone, 4)
  await obs.waitForFunction(() => (window as MotionWindow).movement.peak > 4, null, { timeout: 5000 })
  const shot = await obs.screenshot({ omitBackground: true })
  if (await ears.getAttribute('transform')) {
    writeFileSync(test.info().outputPath('obs-phone-wink.png'), shot)
  }

  // Держим одно веко закрытым дольше паузы и длительности ещё одного эффекта.
  await obs.waitForFunction(duration => {
    const { first } = (window as MotionWindow).movement
    return performance.now() - first > duration
  }, rule.cooldownMs + rule.durationMs)
  const left = obs.locator('#lid-left')
  await expect(left).toHaveAttribute('visibility', 'visible')
  await expect(obs.locator('#lid-right')).toHaveAttribute('visibility', 'hidden')
  const first = await obs.evaluate(() => (window as MotionWindow).movement)
  expect(first).toMatchObject({ turns: 1, returns: 1, otherChanges: 0 })
  expect(first.peak).toBeGreaterThan(10)
  expect(first.peak).toBeLessThanOrEqual(rule.degrees)
  expect(await ears.getAttribute('transform')).toBeNull()
  const held = await inspectCamera(phone)
  expect(held.processed - probe.processed).toBeGreaterThan(5)
  expect(held.returnedImages).toBe(0)

  await show(phone, 0)
  await expect.poll(async () => {
    const sample = await inspectCamera(phone)
    const eyes = sample.result?.expression
    return sample.processed >= held.processed + 3 && !!eyes && Math.max(eyes.blinkLeft, eyes.blinkRight) < .3
  }).toBe(true)
  await expect(left).toHaveAttribute('visibility', 'hidden')
  await show(phone, 4)
  await obs.waitForFunction(() => (window as MotionWindow).movement.turns === 2, null, { timeout: 5000 })
  await btn(phone, 'Скрыть лицо').click()
  await expect(left).toHaveAttribute('visibility', 'hidden')
  await expect.poll(() => ears.getAttribute('transform')).toBeNull()
  expect((await inspectCamera(phone)).state).toBe('ended')
  await btn(phone, 'Стоп').click()
  await expect(phone.getByRole('status')).toHaveText('Нет подключения')
  const result = await obs.evaluate(() => (window as MotionWindow).movement)
  expect(result).toMatchObject({ turns: 2, returns: 2, otherChanges: 0 })
  expect(await ears.getAttribute('transform')).toBeNull()
})
