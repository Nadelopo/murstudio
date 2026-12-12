import { test, expect, setup, blink } from './fixture'

test('QR → настоящее подмигивание без камеры после закрытия панели', async ({ open }) => {
  const { panel, phone, obs } = await setup(open)
  await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'potato')
  await expect(obs.locator('button, a, input, video, p, dialog')).toHaveCount(0)
  expect(await obs.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
  expect(await panel.evaluate(() => window.networkTest.inputCalls)).toBe(0)
  await panel.close()
  await obs.evaluate(() => {
    const lid = document.querySelector('#lid-left')!
    document.body.dataset.blinks = '0'
    new MutationObserver(() => {
      if (lid.getAttribute('visibility') === 'visible') {
        document.body.dataset.blinks = String(Number(document.body.dataset.blinks) + 1)
      }
    }).observe(lid, { attributeFilter: ['visibility'] })
  })
  for (let n = 1; n <= 3; n++) {
    await blink(phone, obs)
    await expect(obs.locator('body')).toHaveAttribute('data-blinks', String(n))
  }
  for (const page of [phone, obs]) {
    const info = await page.evaluate(() => {
      const { connections, signalTypes, inputCalls } = window.networkTest
      const pc = connections.at(-1)!
      return {
        connected: pc.connectionState === 'connected',
        transport: pc.sctp?.state,
        signal: signalTypes.includes('signal'),
        viaSocket: signalTypes.includes('wink'),
        inputs: inputCalls,
        remote: pc.getReceivers().length,
        local: pc.getSenders().length,
        servers: pc.getConfiguration().iceServers?.length ?? 0,
      }
    })
    expect(info).toEqual({ connected: true, transport: 'connected', signal: true, viaSocket: false,
      inputs: 0, remote: 0, local: 0, servers: 0 })
  }
  expect(await phone.evaluate(() => window.networkTest.sent.filter(raw => JSON.parse(raw).kind === 'wink').length)).toBe(3)
})
