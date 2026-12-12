import { test, expect, makeScene, attachViewer, btn, blink, invite, visit } from './fixture'
import { cameraPair, enable } from './media'
import { show } from '../browser/synthetic-camera'

test('при отсутствии WebRTC панель объясняет сбой и телефон может повторить подключение', async ({ open }) => {
  const panel = await open('panel')
  const phone = await open('phone')
  const obs = await open('obs')
  await attachViewer(panel, obs, await makeScene(panel))
  await visit(phone, await invite(panel))
  await phone.evaluate(() => {
    const rtc = window.RTCPeerConnection
    Object.defineProperty(window, 'RTCPeerConnection', { configurable: true, value: undefined })
    window.addEventListener('enable-rtc', () => {
      Object.defineProperty(window, 'RTCPeerConnection', { configurable: true, value: rtc })
    }, { once: true })
  })
  await btn(phone, 'Подключиться').click()
  await btn(panel, 'Подтвердить телефон').click()
  await expect(phone.getByRole('alert')).toContainText('нет WebRTC')
  await expect(panel.getByRole('status')).toHaveText('Связь потеряна')
  await expect(btn(phone, 'Включить камеру')).toHaveCount(0)
  await phone.evaluate(() => window.dispatchEvent(new Event('enable-rtc')))
  await btn(phone, 'Повторить').click()
  await expect(panel.getByRole('status')).toHaveText('Подключено', { timeout: 15000 })
  await panel.close()
  await blink(phone, obs)
  expect(await phone.evaluate(() => window.networkTest.inputCalls)).toBe(0)
})

test('настоящий DataChannel доставляет задержанный кадр, но тот не оживляет рисунок', async ({ open }) => {
  test.setTimeout(40000)
  const { panel, phone, obs } = await cameraPair(open)
  await panel.close()
  await obs.evaluate(() => {
    document.body.dataset.opened = 'no'
    const proto = RTCDataChannel.prototype
    const original = proto.send
    proto.send = new Proxy(original, {
      apply(send, channel: RTCDataChannel, args) {
        proto.send = original
        channel.addEventListener('message', event => {
          if (JSON.parse(event.data).kind === 'pose') document.body.dataset.received = 'yes'
        })
        document.body.dataset.listening = 'yes'
        return Reflect.apply(send, channel, args)
      },
    })
    const mouth = document.querySelector('#mouth-opening')!
    new MutationObserver(() => {
      if (mouth.getAttribute('display') === 'inline') document.body.dataset.opened = 'yes'
    }).observe(mouth, { attributeFilter: ['display'] })
  })
  await phone.evaluate(() => {
    let delayed = false
    const proto = RTCDataChannel.prototype
    const original = proto.send
    proto.send = new Proxy(original, {
      apply(send, channel, args) {
        const packet = JSON.parse(args[0])
        if (packet.kind !== 'pose') return Reflect.apply(send, channel, args)
        if (!delayed && packet.pose.jaw > 0.3) {
          delayed = true
          setTimeout(() => {
            Reflect.apply(send, channel, args)
            // Реальный ping/pong и буфер доставки при этом продолжают работать.
            document.body.dataset.delivered = 'yes'
          }, 420)
        }
      },
    })
    window.addEventListener('resume-pose', () => { proto.send = original }, { once: true })
  })
  await expect(obs.locator('body')).toHaveAttribute('data-listening', 'yes')
  await enable(phone)
  await show(phone, 2)
  await expect(phone.locator('body')).toHaveAttribute('data-delivered', 'yes')
  await expect(obs.locator('body')).toHaveAttribute('data-received', 'yes')
  await expect(obs.locator('body')).toHaveAttribute('data-opened', 'no')
  await phone.evaluate(() => window.dispatchEvent(new Event('resume-pose')))
  await expect(obs.locator('body')).toHaveAttribute('data-opened', 'yes')
  await btn(phone, 'Стоп').click()
})
