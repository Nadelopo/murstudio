import { test, expect, btn, blink, setup, makeScene, copySource, attachViewer, visit } from './fixture'

test('после закрытия панели OBS обновляется с той же привязкой без нового QR', async ({ open }) => {
  const { panel, phone, obs, source } = await setup(open, 'Акула')
  await panel.close()
  await blink(phone, obs)
  await obs.reload()
  await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'shark')
  await expect.poll(() => phone.evaluate(() => window.networkTest.connections.length)).toBeGreaterThan(1)
  await expect(phone.getByRole('status')).toHaveText('Подключено')
  await blink(phone, obs)
  await obs.close()
  await expect(phone.getByRole('status')).toHaveText('Ждём OBS')
  const other = await obs.context().newPage()
  await visit(other, source)
  await expect(phone.getByRole('status')).toHaveText('Подключено')
  await blink(phone, other)
  expect(await phone.evaluate(() => window.networkTest.signalTypes.filter(type => type === 'join').length)).toBe(1)
})

test('потеря подтверждений доступа разрывает живой канал, восстановление создаёт новую пару', async ({ open }) => {
  const { panel, phone, obs } = await setup(open)
  await panel.close()
  await phone.evaluate(() => {
    const socket = window.networkTest.sockets.at(-1)!
    const accept = socket.onmessage!
    socket.onmessage = event => {
      if (JSON.parse(event.data).type === 'lease') document.body.dataset.dropped = 'yes'
      else accept.call(socket, event)
    }
  })
  await expect(phone.locator('body')).toHaveAttribute('data-dropped', 'yes', { timeout: 2000 })
  await expect.poll(() => phone.evaluate(() => window.networkTest.connections[0].connectionState),
    { timeout: 4200, intervals: [100, 150] }).toBe('closed')
  await expect.poll(() => phone.evaluate(() => window.networkTest.signalTypes.includes('resume'))).toBe(true)
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 10000 })
  await blink(phone, obs)
})

test('старая вкладка читает перевыпущенную ссылку и не удаляет новую сцену', async ({ open }) => {
  const first = await open('panel')
  const old = await makeScene(first)
  const second = await first.context().newPage()
  await second.goto('/')
  await btn(second, 'Перевыпустить').click()
  await second.getByRole('dialog').getByRole('button', { name: 'Перевыпустить' }).click()
  const changed = await copySource(second)
  expect(changed !== old).toBe(true)
  await expect(btn(first, 'Возобновить управление')).toBeVisible()
  await first.bringToFront()
  await btn(first, 'Возобновить управление').click()
  expect(await copySource(first) === changed).toBe(true)
  await btn(first, 'Удалить сцену').click()
  await first.getByRole('dialog').getByRole('button', { name: 'Удалить сцену' }).click()
  await btn(first, 'Создать сцену').click()
  const created = await copySource(first)
  await expect(btn(second, 'Возобновить управление')).toBeVisible()
  await second.bringToFront()
  await btn(second, 'Возобновить управление').click()
  expect(await copySource(second) === created).toBe(true)
  await second.reload()
  expect(await copySource(second) === created).toBe(true)
})

test('опоздавший ответ на перевыпуск не затирает более свежую ссылку из соседней вкладки', async ({ open }) => {
  const first = await open('panel')
  const old = await makeScene(first)
  await first.evaluate(() => {
    const socket = window.networkTest.sockets.at(-1)!
    const accept = socket.onmessage!
    const close = socket.onclose!
    const pending: (() => void)[] = []
    socket.onmessage = event => {
      if (JSON.parse(event.data).type === 'rotated') {
        document.body.dataset.held = 'yes'
      }
      if (document.body.dataset.held) {
        pending.push(() => accept.call(socket, event))
      } else {
        accept.call(socket, event)
      }
    }
    socket.onclose = event => {
      pending.push(() => close.call(socket, event))
      document.body.dataset.disconnected = 'yes'
    }
    window.addEventListener('deliver', () => pending.forEach(deliver => deliver()), { once: true })
  })
  await btn(first, 'Перевыпустить').click()
  await first.getByRole('dialog').getByRole('button', { name: 'Перевыпустить' }).click()
  await expect(first.locator('body')).toHaveAttribute('data-held', 'yes')

  const second = await first.context().newPage()
  await second.goto('/')
  await btn(second, 'Перевыпустить').click()
  await second.getByRole('dialog').getByRole('button', { name: 'Перевыпустить' }).click()
  const fresh = await copySource(second)
  expect(fresh !== old).toBe(true)
  await expect(first.locator('body')).toHaveAttribute('data-disconnected', 'yes')
  await expect(btn(first, 'Возобновить управление')).toHaveCount(0)
  await first.evaluate(() => window.dispatchEvent(new Event('deliver')))
  await expect(btn(first, 'Возобновить управление')).toBeVisible()
  await second.reload()
  expect(await copySource(second) === fresh).toBe(true)
})

test('перевыпуск в том же документе заново убирает фрагмент и требует подтверждения', async ({ open }) => {
  const panel = await open('panel')
  const obs = await open('obs')
  const previous = await makeScene(panel)
  await attachViewer(panel, obs, previous)
  await btn(panel, 'Перевыпустить').click()
  await panel.getByRole('dialog').getByRole('button', { name: 'Перевыпустить' }).click()
  const fresh = await copySource(panel)
  expect(fresh !== previous).toBe(true)
  await obs.evaluate(url => { location.href = url }, fresh)
  await btn(panel, 'Подтвердить OBS').click()
  expect(await obs.evaluate(() => location.hash.length)).toBe(0)
  await expect(panel.getByRole('status')).toHaveText('Ждём телефон')
})

test('пока отсутствует телефон, владелец может отозвать право его возврата', async ({ open }) => {
  const { panel, phone } = await setup(open)
  await phone.close()
  await expect(panel.getByRole('status')).toHaveText('Связь потеряна')
  await btn(panel, 'Отозвать доступ телефона').click()
  await panel.getByRole('dialog').getByRole('button', { name: 'Отключить' }).click()
  await expect(panel.getByRole('status')).toHaveText('Ждём телефон')
  await expect(btn(panel, 'Подключить телефон')).toBeVisible()
})

test('после потери новой ссылки панель не предлагает скопировать старую', async ({ open }) => {
  const panel = await open('panel')
  const previous = await makeScene(panel)
  await panel.evaluate(() => {
    const socket = window.networkTest.sockets.at(-1)!
    const accept = socket.onmessage!
    socket.onmessage = event => {
      if (JSON.parse(event.data).type === 'rotated') socket.close()
      else accept.call(socket, event)
    }
  })
  await btn(panel, 'Перевыпустить').click()
  await panel.getByRole('dialog').getByRole('button', { name: 'Перевыпустить' }).click()
  await btn(panel, 'Возобновить управление').click()
  await expect(panel.getByText('Нет сохранённой копии ссылки.', { exact: false })).toBeVisible()
  await expect(btn(panel, 'Скопировать ссылку OBS')).toHaveCount(0)
  await btn(panel, 'Перевыпустить').click()
  await panel.getByRole('dialog').getByRole('button', { name: 'Перевыпустить' }).click()
  expect(await copySource(panel) !== previous).toBe(true)
})
