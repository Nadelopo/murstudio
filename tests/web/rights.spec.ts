import type { Page } from '@playwright/test'
import {
  attachPhone, attachViewer, blink, btn, copySource, expect, invite, makeScene, setup, test, visit,
} from './fixture'

async function confirmAction(panel: Page, action: string, confirmation: string) {
  await btn(panel, action).click()
  const dialog = panel.getByRole('dialog')
  await dialog.getByRole('button', { name: confirmation, exact: true }).click()
  await expect(dialog).toBeHidden()
}

async function disconnected(page: Page) {
  await expect.poll(() => page.evaluate(() => {
    const { sockets, connections } = window.networkTest
    return sockets.length > 0 && sockets.every(socket => socket.readyState === WebSocket.CLOSED) &&
      connections.every(pc => pc.connectionState === 'closed')
  })).toBe(true)
}

async function rejectedViewer(obs: Page) {
  await disconnected(obs)
  expect(await obs.evaluate(() => window.networkTest.signalTypes)).toEqual(['viewer'])
  expect(await obs.evaluate(() => window.networkTest.connections.length)).toBe(0)
  await expect(obs.locator('#lid-left')).toHaveAttribute('visibility', 'hidden')
}

// Обычный опрос может пропустить короткое подмигивание на уже отключённой странице.
async function blinkOnlyHere(phone: Page, active: Page, inactive: Page) {
  await inactive.locator('#lid-left').evaluate(lid => {
    document.body.dataset.wink = 'no'
    new MutationObserver(() => {
      if (lid.getAttribute('visibility') === 'visible') {
        document.body.dataset.wink = 'yes'
      }
    }).observe(lid, { attributeFilter: ['visibility'] })
  })
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
  await blink(phone, active)
  await expect(inactive.locator('body')).toHaveAttribute('data-wink', 'no')
  await disconnected(inactive)
}

async function noDeviceCalls(...pages: Page[]) {
  for (const page of pages) {
    expect(await page.evaluate(() => window.networkTest.inputCalls)).toBe(0)
  }
}

test('после обновления панели старый QR можно отменить или использовать до истечения срока', async ({ open }) => {
  const panel = await open('panel')
  const phone = await open('phone')
  const obs = await open('obs')
  await attachViewer(panel, obs, await makeScene(panel))
  await visit(phone, await invite(panel))
  await expect(btn(phone, 'Подключиться')).toBeVisible()
  await panel.reload()
  await expect(panel.getByText(/Прежний QR действует ещё \d+ с/)).toBeVisible()
  await expect(panel.locator('.qr canvas')).toHaveCount(0)
  await btn(panel, 'Отменить QR').click()
  await btn(phone, 'Подключиться').click()
  await expect(phone.getByRole('alert')).toContainText('недействителен')
  await expect(btn(panel, 'Подтвердить телефон')).toHaveCount(0)

  const next = await invite(panel)
  await panel.reload()
  await expect(btn(panel, 'Отменить QR')).toBeVisible()
  await attachPhone(panel, phone, next)
  await expect(btn(panel, 'Отменить QR')).toHaveCount(0)
  await blink(phone, obs)
})

test('предпросмотр QR его не расходует, повтор и чужой браузер OBS не перехватывают сцену', async ({ open }) => {
  test.setTimeout(40000)
  const panel = await open('panel')
  const obs = await open('obs')
  const source = await makeScene(panel)
  await attachViewer(panel, obs, source)
  const qr = await invite(panel)
  const scanner = await open('phone')
  await visit(scanner, qr)
  await expect(btn(scanner, 'Подключиться')).toBeVisible()
  expect(await scanner.evaluate(() => window.networkTest.signalTypes.length)).toBe(0)
  await expect(panel.locator('.qr canvas')).toBeVisible()

  const phone = await open('phone')
  await attachPhone(panel, phone, qr)
  await btn(scanner, 'Подключиться').click()
  await expect(scanner.getByRole('status')).toHaveText('Нет подключения')
  await expect(scanner.getByRole('alert')).toContainText('недействителен')
  await disconnected(scanner)
  await expect(btn(panel, 'Подтвердить телефон')).toHaveCount(0)

  const duplicate = await open('obs')
  await visit(duplicate, source)
  await rejectedViewer(duplicate)
  await expect(btn(panel, 'Подтвердить OBS')).toHaveCount(0)
  await expect(panel.getByRole('status')).toHaveText('Подключено')
  await blinkOnlyHere(phone, obs, duplicate)
  await noDeviceCalls(scanner, phone, obs, duplicate, panel)
})

test('перевыпуск требует подтверждения нового OBS, отзыв отключает даже ранее привязанный браузер', async ({ open }) => {
  test.setTimeout(50000)
  const { panel, obs, phone, source } = await setup(open)
  await blink(phone, obs)
  await confirmAction(panel, 'Перевыпустить', 'Перевыпустить')
  await expect(phone.getByRole('status')).toHaveText('Ждём OBS')
  await expect(btn(phone, 'Подмигнуть')).toHaveCount(0)
  await disconnected(obs)
  const rotated = await copySource(panel)
  expect(rotated !== source).toBe(true)

  const stale = await open('obs')
  await visit(stale, source)
  await rejectedViewer(stale)
  await expect(panel.getByRole('status')).toHaveText('Ждём OBS')
  const next = await open('obs')
  await visit(next, rotated)
  await expect(panel.getByRole('status')).toHaveText('Подтвердите устройство')
  await expect(phone.getByRole('status')).toHaveText('Ждём OBS')
  expect(await next.evaluate(() => window.networkTest.connections.length)).toBe(0)
  await btn(panel, 'Подтвердить OBS').click()
  await expect(panel.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
  await blinkOnlyHere(phone, next, obs)
  await noDeviceCalls(next)

  await confirmAction(panel, 'Отозвать ссылку', 'Отозвать')
  await expect(btn(panel, 'Создать ссылку OBS')).toBeVisible()
  await expect(phone.getByRole('status')).toHaveText('Ждём OBS')
  await disconnected(next)
  // Эта вкладка хранит и прежнюю ссылку, и правильную привязку получателя.
  await next.reload()
  await rejectedViewer(next)
  await expect(btn(panel, 'Подтвердить OBS')).toHaveCount(0)
  await noDeviceCalls(phone, obs, stale, next, panel)
})

test('стоп и отзыв телефона требуют нового QR, удаление сцены закрывает активный вывод', async ({ open }) => {
  test.setTimeout(60000)
  const { panel, obs, phone, qr } = await setup(open)
  await btn(phone, 'Стоп').click()
  await expect(phone.getByRole('status')).toHaveText('Нет подключения')
  await expect(panel.getByRole('status')).toHaveText('Ждём телефон')
  await disconnected(phone)
  await noDeviceCalls(phone)
  await phone.reload()
  await expect(phone.getByRole('status')).toHaveText('Мимика')
  await expect(btn(phone, 'Вернуться к сцене')).toHaveCount(0)
  await expect(btn(phone, 'Подключиться')).toHaveCount(0)

  const fresh = await invite(panel)
  expect(fresh !== qr).toBe(true)
  const replacement = await open('phone')
  await attachPhone(panel, replacement, fresh)
  await blink(replacement, obs)
  expect(await phone.evaluate(() => window.networkTest.signalTypes.length)).toBe(0)
  await confirmAction(panel, 'Отключить телефон', 'Отключить')
  await expect(replacement.getByRole('status')).toHaveText('Нет подключения')
  await expect(replacement.getByRole('alert')).toContainText('Доступ отозван')
  await disconnected(replacement)
  await expect(panel.getByRole('status')).toHaveText('Ждём телефон')
  await noDeviceCalls(phone)

  const finalInvite = await invite(panel)
  expect(finalInvite !== fresh).toBe(true)
  await attachPhone(panel, phone, finalInvite)
  await blink(phone, obs)
  await confirmAction(panel, 'Удалить сцену', 'Удалить сцену')
  await expect(btn(panel, 'Создать сцену')).toBeVisible()
  await expect(phone.getByRole('status')).toHaveText('Нет подключения')
  await disconnected(phone)
  await disconnected(obs)
  await noDeviceCalls(panel, phone, replacement, obs)
  await obs.reload()
  await rejectedViewer(obs)
})
