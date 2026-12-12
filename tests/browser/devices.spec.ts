import type { Page } from '@playwright/test'
import { expect, test } from './fixture'
import { button, inspectCamera, syntheticCamera, type CameraWindow } from './synthetic-camera'

const inputs = [
  { kind: 'audioinput', deviceId: 'mic-a', label: 'Настольный микрофон' },
  { kind: 'audioinput', deviceId: 'mic-b', label: 'Гарнитура' },
  { kind: 'videoinput', deviceId: 'cam-a', label: 'Камера ноутбука' },
  { kind: 'videoinput', deviceId: 'cam-b', label: 'Внешняя камера' },
]

type DeviceWindow = typeof window & {
  missingDevice?: string
  audioTest: {
    requests: MediaStreamConstraints[]
    context?: AudioContext
    tracks: MediaStreamTrack[]
  }
}

async function devices(page: Page) {
  await page.addInitScript(list => {
    const host = window as DeviceWindow
    Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
      configurable: true,
      async value() {
        return list.filter(item => item.deviceId !== host.missingDevice)
      },
    })
  }, inputs)

  return {
    mic: page.getByRole('combobox', { name: 'Микрофон', exact: true }),
    camera: page.getByRole('combobox', { name: 'Камера', exact: true }),
    resolution: page.getByRole('combobox', { name: 'Разрешение камеры', exact: true }),
    main: page.locator('main'),
  }
}

async function syntheticAudio(page: Page) {
  await page.addInitScript(() => {
    const host = window as DeviceWindow
    host.audioTest = { requests: [], tracks: [] }
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      async value(constraints: MediaStreamConstraints) {
        const probe = host.audioTest
        probe.requests.push(constraints)
        if (constraints.video || !constraints.audio) {
          throw new Error('В тесте разрешён только синтетический микрофон')
        }

        const device = constraints.audio === true ? undefined : constraints.audio.deviceId
        if (host.missingDevice && device && typeof device === 'object' &&
          'exact' in device && device.exact === host.missingDevice) {
          throw new DOMException('Микрофон отключён', 'NotFoundError')
        }

        probe.context ??= new AudioContext()
        const context = probe.context
        await context.resume()
        const output = context.createMediaStreamDestination()
        const tone = context.createOscillator()
        tone.connect(output)
        tone.start()
        probe.tracks.push(...output.stream.getAudioTracks())
        return output.stream
      },
    })
  })
}

function audioInfo(page: Page) {
  return page.evaluate(() => {
    const { requests, tracks } = (window as DeviceWindow).audioTest
    return { requests, states: tracks.map(track => track.readyState) }
  })
}

test('выбор в демо и после остановки сохраняется без запроса доступа', async ({ page }) => {
  const { main, mic, camera, resolution } = await devices(page)
  await syntheticAudio(page)
  await page.goto('/')
  await expect(mic).toHaveValue('')
  await mic.selectOption({ label: 'Гарнитура' })
  await button(page, 'Мимика').click()
  await expect(camera).toHaveValue('')
  await expect(resolution).toHaveValue('640x480')
  await camera.selectOption({ label: 'Внешняя камера' })
  await resolution.selectOption('1280x720')
  await expect(main).toHaveAttribute('data-source', 'demo')
  await button(page, 'Демо').click()
  await resolution.selectOption('320x240')
  await button(page, 'Живое лицо').click()
  await expect(camera).toHaveValue('cam-b')
  await expect(resolution).toHaveValue('320x240')
  await camera.selectOption('cam-a')
  await resolution.selectOption('1920x1080')
  await expect(main).toHaveAttribute('data-source', 'stopped')
  expect((await audioInfo(page)).requests).toEqual([])

  await page.reload()
  await expect(main).toHaveAttribute('data-mode', 'voice')
  await expect(main).toHaveAttribute('data-source', 'demo')
  await expect(mic).toHaveValue('mic-b')
  await button(page, 'Мимика').click()
  await expect(camera).toHaveValue('cam-a')
  await expect(resolution).toHaveValue('1920x1080')
  expect((await audioInfo(page)).requests).toEqual([])
})

test('активный микрофон переключается по точному ID и останавливается той же кнопкой', async ({ page }) => {
  const { main, mic } = await devices(page)
  await syntheticAudio(page)
  await page.goto('/')
  await mic.selectOption('mic-a')
  await button(page, 'Включить микрофон').click()
  await expect(main).toHaveAttribute('data-source', 'microphone')
  await mic.selectOption('mic-b')
  await expect.poll(async () => (await audioInfo(page)).states).toEqual(['ended', 'live'])
  await expect(main).toHaveAttribute('data-source', 'microphone')
  await mic.selectOption('mic-a')
  await expect.poll(async () => (await audioInfo(page)).states).toEqual(['ended', 'ended', 'live'])
  await button(page, 'Выключить микрофон').click()
  await expect(main).toHaveAttribute('data-source', 'stopped')
  await expect(button(page, 'Включить микрофон')).toBeEnabled()
  const result = await audioInfo(page)
  expect(result.requests).toMatchObject(['mic-a', 'mic-b', 'mic-a'].map(exact => ({
    audio: { deviceId: { exact } },
    video: false,
  })))
  expect(result.states).toEqual(['ended', 'ended', 'ended'])
  await page.evaluate(() => (window as DeviceWindow).audioTest.context?.close())
})

test('после пропажи выбранного микрофона не происходит подмены входом по умолчанию', async ({ page }) => {
  const { main, mic } = await devices(page)
  await syntheticAudio(page)
  await page.goto('/')
  await mic.selectOption('mic-b')
  await page.addInitScript(() => {
    (window as DeviceWindow).missingDevice = 'mic-b'
  })
  await page.reload()
  await expect(mic.locator('option[value="mic-a"]')).toHaveCount(1)
  expect((await audioInfo(page)).requests).toEqual([])
  await button(page, 'Включить микрофон').click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(main).toHaveAttribute('data-source', 'stopped')
  const failed = await audioInfo(page)
  expect(failed.states).toEqual([])
  expect(failed.requests).toMatchObject([{ audio: { deviceId: { exact: 'mic-b' } }, video: false }])

  await mic.selectOption('mic-a')
  await button(page, 'Включить микрофон').click()
  await expect(main).toHaveAttribute('data-source', 'microphone')
  await expect(page.getByRole('alert')).toBeHidden()
  await button(page, 'Выключить микрофон').click()
  await page.evaluate(() => (window as DeviceWindow).audioTest.context?.close())
})

test('смена камеры и разрешения перезапускает только активный захват и закрывает старую дорожку', async ({ page }) => {
  test.setTimeout(80000)
  const { main, camera, resolution } = await devices(page)
  await syntheticCamera(page)
  await page.goto('/')
  await button(page, 'Мимика').click()
  await camera.selectOption('cam-b')
  await resolution.selectOption('1280x720')
  expect((await inspectCamera(page)).requests).toEqual([])
  await button(page, 'Включить камеру').click()
  await expect(main).toHaveAttribute('data-source', 'camera', { timeout: 20000 })

  const change = async (control: typeof camera, value: string) => {
    const previous = await page.evaluateHandle(() => (window as CameraWindow).probe.stream!.getVideoTracks()[0])
    await control.selectOption(value)
    await expect.poll(() => previous.evaluate(track => track.readyState)).toBe('ended')
    await previous.dispose()
    await expect(main).toHaveAttribute('data-source', 'camera', { timeout: 20000 })
    expect((await inspectCamera(page)).state).toBe('live')
  }

  await change(camera, 'cam-a')
  await button(page, 'Живое лицо').click()
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')
  await change(resolution, '1920x1080')
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')
  await button(page, 'Мимика').click()
  await expect(camera).toHaveValue('cam-a')
  await expect(resolution).toHaveValue('1920x1080')
  await button(page, 'Выключить камеру').click()
  await expect(main).toHaveAttribute('data-source', 'stopped')
  await expect(button(page, 'Включить камеру')).toBeEnabled()
  const info = await inspectCamera(page)
  expect(info.state).toBe('ended')
  const videoRequest = (exact: string, width: number, height: number) => ({
    audio: false,
    video: { deviceId: { exact }, width: { ideal: width }, height: { ideal: height } },
  })
  expect(info.requests).toMatchObject([
    videoRequest('cam-b', 1280, 720),
    videoRequest('cam-a', 1280, 720),
    videoRequest('cam-a', 1920, 1080),
  ])
})
