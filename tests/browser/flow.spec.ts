import type { Page } from '@playwright/test'
import type { Mode, Source } from '../../src/core/session'
import { defaults } from '../../src/core/settings'
import { expect, test } from './fixture'

const modes = {
  voice: 'Голос',
  avatar: 'Мимика',
  cutout: 'Живое лицо',
} as const

type CaptureProbe = {
  requests: MediaStreamConstraints[]
  stops: number[]
  grantLate?: () => void
}

type TestWindow = typeof window & { captureProbe: CaptureProbe }

// Подмена устанавливается до выполнения скриптов страницы, в том числе при reload.
async function enter(page: Page, response: 'deny' | 'pending' = 'deny') {
  await page.addInitScript(behavior => {
    const probe: CaptureProbe = { requests: [], stops: [0, 0] }
    const host = window as TestWindow
    host.captureProbe = probe
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: (constraints: MediaStreamConstraints) => {
        probe.requests.push(constraints)
        if (behavior === 'pending') {
          return new Promise(resolve => {
            probe.grantLate = () => resolve({
              getTracks: () => probe.stops.map((_, index) => ({
                stop() {
                  probe.stops[index]++
                },
              })),
            })
          })
        }

        const name = probe.requests.length === 1 ? 'NotAllowedError' : 'NotFoundError'
        return Promise.reject(new DOMException('Синтетический отказ', name))
      },
    })
  }, response)
  await page.goto('/')
  await state(page, 'voice', 'demo')
  expect(await requests(page)).toEqual([])
}

function requests(page: Page) {
  return page.evaluate(() => (window as TestWindow).captureProbe.requests)
}

function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true })
}

function slider(page: Page, name: string) {
  return page.getByRole('slider', { name, exact: true })
}

async function state(page: Page, mode: Mode, source: Source, obs = false) {
  const main = page.locator('main')
  await expect(main).toHaveAttribute('data-mode', mode)
  await expect(main).toHaveAttribute('data-source', source)
  await expect(main).toHaveAttribute('data-obs', String(obs))
  await expect(page.locator('svg#cat')).toBeVisible()
  if (!obs) {
    await expect(button(page, modes[mode])).toHaveAttribute('aria-pressed', 'true')
  }
}

test('все шесть направлений между режимами в одном документе без запроса доступа', async ({ page }) => {
  await enter(page)
  const origin = await page.evaluate(() => performance.timeOrigin)
  const cycle: Mode[] = ['avatar', 'cutout', 'voice', 'cutout', 'avatar', 'voice']
  let previous: Mode = 'voice'
  for (const mode of cycle) {
    await button(page, modes[mode]).click()
    await state(page, mode, 'demo')
    await expect(button(page, modes[previous])).toHaveAttribute('aria-pressed', 'false')
    previous = mode
  }

  expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin)
  expect(await requests(page)).toEqual([])
})

for (const mode of ['voice', 'avatar', 'cutout'] as const) {
  test(`${modes[mode]} — F, Escape, кнопка OBS, остановка и повторный запуск демо`, async ({ page }) => {
    await enter(page)
    if (mode !== 'voice') {
      await button(page, modes[mode]).click()
    }

    await page.keyboard.press('f')
    await state(page, mode, 'demo', true)
    await expect(page.locator('header')).toBeHidden()
    await expect(page.locator('aside')).toBeHidden()
    await page.keyboard.press('Escape')
    await state(page, mode, 'demo')
    await expect(page.locator('header')).toBeVisible()
    await expect(page.locator('aside')).toBeVisible()

    await button(page, 'Вывод в OBS').click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Зелёный фон' }).click()
    await expect(dialog).toBeHidden()
    await state(page, mode, 'demo', true)
    await page.keyboard.press('f')
    await state(page, mode, 'demo')
    await button(page, 'Демо').click()
    await state(page, mode, 'stopped')
    await button(page, 'Демо').click()
    await state(page, mode, 'demo')
    expect(await requests(page)).toEqual([])
  })
}

test('настройки мышью и клавиатурой сохраняются, активный вход и режим сбрасываются', async ({ page }) => {
  await enter(page)
  const original = defaults()
  const threshold = slider(page, 'Порог шума')
  const sensitivity = slider(page, 'Чувствительность')
  const smoothing = slider(page, 'Сглаживание')
  const mirror = page.getByRole('checkbox', { name: 'Зеркально' })
  const eyes = slider(page, 'Размер глаз')
  const mouth = slider(page, 'Размер рта')

  // Щелчок по центру шкалы меняет исходные 65 %.
  await sensitivity.click()
  await expect(sensitivity).not.toHaveValue(String(original.voice.sensitivity))
  const changedSensitivity = await sensitivity.inputValue()
  await threshold.press('ArrowRight')
  await expect(threshold).toHaveValue(String(original.voice.threshold + 1))

  await button(page, modes.avatar).click()
  await smoothing.press('End')
  await expect(smoothing).toHaveValue('100')
  await expect(mirror).toBeChecked()
  await mirror.press('Space')
  await expect(mirror).not.toBeChecked()
  await button(page, modes.cutout).click()
  await expect(button(page, 'Глаза')).toHaveAttribute('aria-pressed', 'true')
  await eyes.press('Home')
  await expect(eyes).toHaveValue('70')
  await button(page, 'Рот').click()
  await expect(button(page, 'Рот')).toHaveAttribute('aria-pressed', 'true')
  await mouth.press('End')
  await expect(mouth).toHaveValue('130')
  await button(page, 'Глаза').click()
  await expect(eyes).toHaveValue('70')
  await button(page, 'Демо').click()
  await state(page, 'cutout', 'stopped')

  await page.reload()
  await state(page, 'voice', 'demo')
  expect(await requests(page)).toEqual([])
  await expect(sensitivity).toHaveValue(changedSensitivity)
  await expect(threshold).toHaveValue(String(original.voice.threshold + 1))
  await button(page, 'Сбросить настройки').click()
  await expect(sensitivity).toHaveValue(String(original.voice.sensitivity))
  await expect(threshold).toHaveValue(String(original.voice.threshold))
  await button(page, modes.avatar).click()
  await expect(smoothing).toHaveValue('100')
  await expect(mirror).not.toBeChecked()
  await button(page, 'Сбросить настройки').click()
  await expect(smoothing).toHaveValue(String(original.face.smoothing))
  await expect(mirror).toBeChecked()
  await button(page, modes.cutout).click()
  await expect(eyes).toHaveValue('70')
  await button(page, 'Рот').click()
  await expect(mouth).toHaveValue('130')
  await button(page, 'Глаза').click()
  await button(page, 'Сбросить настройки').click()
  await expect(eyes).toHaveValue(String(original.eyes.size))
  await button(page, 'Рот').click()
  await expect(mouth).toHaveValue(String(original.mouth.size))
  expect(await requests(page)).toEqual([])
})

for (const mode of ['voice', 'avatar'] as const) {
  const audio = mode === 'voice'
  const start = audio ? 'Включить микрофон' : 'Включить камеру'
  test(`${start} — запрет доступа, повтор при отсутствии устройства и явный возврат в демо`, async ({ page }) => {
    await enter(page)
    if (!audio) {
      await button(page, modes[mode]).click()
    }

    const alert = page.getByRole('alert')
    await button(page, start).click()
    await state(page, mode, 'stopped')
    await expect(alert).toContainText(/доступ запрещён/i)
    await button(page, start).click()
    await state(page, mode, 'stopped')
    await expect(alert).toContainText(/не найдено/i)

    const calls = await requests(page)
    expect(calls).toHaveLength(2)
    for (const constraints of calls) {
      expect(Boolean(constraints.audio)).toBe(audio)
      expect(Boolean(constraints.video)).toBe(!audio)
    }
    await button(page, 'Демо').click()
    await state(page, mode, 'demo')
    await expect(alert).toBeHidden()
    expect(await requests(page)).toHaveLength(2)
  })

  test(`${start} — опоздавшее разрешение после отмены закрывает все дорожки`, async ({ page }) => {
    await enter(page, 'pending')
    if (!audio) {
      await button(page, modes[mode]).click()
    }

    await button(page, start).click()
    await state(page, mode, 'requesting')
    const cancel = button(page, 'Отменить запрос')
    await expect(cancel).toBeEnabled()
    if (audio) {
      await cancel.click()
    } else {
      await button(page, modes.cutout).click()
    }
    await state(page, audio ? 'voice' : 'cutout', 'stopped')
    await button(page, 'Демо').click()

    await page.evaluate(() => (window as TestWindow).captureProbe.grantLate!())
    await expect.poll(() => page.evaluate(() => (window as TestWindow).captureProbe.stops))
      .toEqual([1, 1])
    await state(page, audio ? 'voice' : 'cutout', 'demo')
    await expect(page.getByRole('alert')).toBeHidden()
    expect(await requests(page)).toHaveLength(1)
  })
}
