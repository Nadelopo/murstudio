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

test('вывод отбрасывает запоздалый кадр и гасит свежую позу при тишине в DataChannel', async ({ open }) => {
  test.setTimeout(40000)
  const { panel, phone, obs } = await cameraPair(open)
  await panel.close()
  await obs.evaluate(() => {
    document.body.dataset.opened = 'no'
    let arrived = 0
    const proto = RTCDataChannel.prototype
    const original = proto.send
    proto.send = new Proxy(original, {
      apply(send, channel: RTCDataChannel, args) {
        proto.send = original
        channel.addEventListener('message', event => {
          if (JSON.parse(event.data).kind === 'pose') {
            arrived = performance.now()
            document.body.dataset.received = 'yes'
          }
        })
        document.body.dataset.listening = 'yes'
        return Reflect.apply(send, channel, args)
      },
    })
    const mouth = document.querySelector('#mouth-opening')!
    new MutationObserver(() => {
      const state = document.body.dataset
      if (mouth.getAttribute('display') === 'inline') state.opened = 'yes'
      else if (state.opened === 'yes' && !state.clearedMs) state.clearedMs = String(performance.now() - arrived)
    }).observe(mouth, { attributeFilter: ['display'] })
  })
  await phone.evaluate(() => {
    let delayed = false
    let allowOne = false
    const proto = RTCDataChannel.prototype
    const original = proto.send
    proto.send = new Proxy(original, {
      apply(send, channel, args) {
        const packet = JSON.parse(args[0])
        if (packet.kind === 'lost') return
        if (packet.kind !== 'pose') return Reflect.apply(send, channel, args)
        if (allowOne && packet.pose.jaw > 0.3) {
          allowOne = false
          return Reflect.apply(send, channel, args)
        }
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
    window.addEventListener('one-pose', () => { allowOne = true }, { once: true })
    window.addEventListener('resume-pose', () => { proto.send = original }, { once: true })
  })
  await expect(obs.locator('body')).toHaveAttribute('data-listening', 'yes')
  await enable(phone)
  await show(phone, 2)
  await expect(phone.locator('body')).toHaveAttribute('data-delivered', 'yes')
  await expect(obs.locator('body')).toHaveAttribute('data-received', 'yes')
  await expect(obs.locator('body')).toHaveAttribute('data-opened', 'no')
  // В канал попадает ровно одна свежая поза. Остальные позы и lost
  // задерживаем, чтобы сброс сработал от таймера самого вывода.
  await phone.evaluate(() => window.dispatchEvent(new Event('one-pose')))
  await expect(obs.locator('body')).toHaveAttribute('data-opened', 'yes')
  await expect(obs.locator('body')).toHaveAttribute('data-cleared-ms', /\d+/)
  const duration = Number(await obs.locator('body').getAttribute('data-cleared-ms'))
  console.info('Сброс после получения кадра, мс', duration.toFixed(1))
  expect(duration).toBeGreaterThan(0)
  expect(duration).toBeLessThanOrEqual(300)
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'none')
  await expect(phone.getByRole('status')).toHaveText('Подключено')
  await phone.evaluate(() => window.dispatchEvent(new Event('resume-pose')))
  await expect(obs.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  await btn(phone, 'Стоп').click()
})
