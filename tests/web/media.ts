import type { Page } from '@playwright/test'
import { syntheticCamera, inspectCamera, type CameraWindow } from '../browser/synthetic-camera'
import { attachPhone, attachViewer, btn, expect, invite, makeScene, type Open } from './fixture'

export async function testCamera(page: Page) {
  // Кадры подставляются Playwright. В сборке сайта и на сервере файла нет.
  const path = '/__test/expressions.png'
  await page.route('**' + path, route => route.fulfill({ path: 'src/media/expressions.png', contentType: 'image/png' }))
  await syntheticCamera(page, path, '#d7d4d2')
  await page.addInitScript(() => {
    const media = navigator.mediaDevices
    const get = media.getUserMedia.bind(media)
    const cameras = [
      { kind: 'videoinput', deviceId: 'front', label: 'Фронтальная' },
      { kind: 'videoinput', deviceId: 'rear', label: 'Задняя' },
      { kind: 'audioinput', deviceId: 'mic', label: 'Микрофон' },
    ]
    Object.defineProperty(media, 'enumerateDevices', { configurable: true, value: async () => cameras })
    Object.defineProperty(media, 'getUserMedia', {
      configurable: true,
      value: async (constraints: MediaStreamConstraints) => {
        if (document.body.dataset.deny) throw new DOMException('Denied', 'NotAllowedError')
        const video = constraints.video as MediaTrackConstraints
        const id = (video.deviceId as { exact: string } | undefined)?.exact ?? 'front'
        const stream = await get(constraints)
        const track = stream.getVideoTracks()[0]
        const settings = track.getSettings.bind(track)
        track.getSettings = () => ({ ...settings(), deviceId: id })
        return stream
      },
    })
  })
}

export async function cameraPair(open: Open, skew = 0, name = 'Кот') {
  const panel = await open('panel')
  const phone = await open('phone')
  const obs = await open('obs')
  await testCamera(phone)
  await phone.addInitScript(ms => {
    const current = Date.now
    Date.now = () => current() + ms
  }, skew)
  const source = await makeScene(panel, name)
  await attachViewer(panel, obs, source)
  await attachPhone(panel, phone, await invite(panel))
  expect((await inspectCamera(phone)).requests.length).toBe(0)
  return { panel, phone, obs }
}

export async function enable(phone: Page) {
  await btn(phone, 'Включить камеру').click()
  await expect(btn(phone, 'Калибровать')).toBeEnabled({ timeout: 24000 })
  await expect.poll(async () => (await inspectCamera(phone)).result).toBeTruthy()
}

export async function repeat(phone: Page, value = true) {
  await phone.evaluate(flag => { (window as CameraWindow).probe.repeat = flag }, value)
}
