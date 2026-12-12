import { test, expect, attachPhone, attachViewer, blink, btn, invite, makeScene, visit } from './fixture'

for (const entry of ['join', 'resume'] as const) {
  test(`обрыв при выдаче ключа телефона (${entry}) допускает новое подключение через панель`, async ({ open }) => {
    const panel = await open('panel')
    const phone = await open('phone')
    const obs = await open('obs')
    await attachViewer(panel, obs, await makeScene(panel))
    const first = await invite(panel)
    if (entry === 'join') await visit(phone, first)
    else await attachPhone(panel, phone, first)

    await phone.evaluate(kind => {
      // Сервер уже заменил ключ. Имитируем обрыв до доставки нового ключа клиенту.
      const proto = WebSocket.prototype
      const send = proto.send
      proto.send = function (packet) {
        if (typeof packet === 'string' && JSON.parse(packet).type === kind) {
          proto.send = send
          const receive = this.onmessage!
          this.onmessage = event => {
            if (JSON.parse(event.data).type === 'approved') {
              this.onmessage = null
              this.close()
              document.body.dataset.dropped = 'yes'
            } else receive.call(this, event)
          }
        }
        send.call(this, packet)
      }
      if (kind === 'resume') window.networkTest.sockets.at(-1)!.close()
    }, entry)
    if (entry === 'join') {
      await btn(phone, 'Подключиться').click()
      await btn(panel, 'Подтвердить телефон').click()
    }

    await expect(phone.locator('body')).toHaveAttribute('data-dropped', 'yes')
    await expect(phone.getByRole('status')).toHaveText('Нет подключения', { timeout: 10000 })
    await expect(phone.getByRole('alert')).toContainText('новый QR')
    await expect(btn(phone, 'Включить камеру')).toHaveCount(0)
    expect(await phone.evaluate(() => window.networkTest.inputCalls)).toBe(0)
    await expect(panel.getByRole('status')).toHaveText('Связь потеряна')
    await expect(panel.getByText('Если нужен новый QR', { exact: false })).toBeVisible()
    await btn(panel, 'Отозвать доступ телефона').click()
    await panel.getByRole('dialog').getByRole('button', { name: 'Отключить' }).click()
    const fresh = await invite(panel)
    expect(fresh !== first).toBe(true)
    await attachPhone(panel, phone, fresh)
    await blink(phone, obs)
    expect(await phone.evaluate(() => window.networkTest.inputCalls)).toBe(0)
  })
}
