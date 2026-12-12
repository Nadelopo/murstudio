import { get } from 'node:http'
import { createInterface } from 'node:readline'
import type { Page } from '@playwright/test'
import WebSocket from 'ws'
import { defaults } from '../../src/core/settings'
import type { Command, Report } from '../../src/obs/protocol'
import type { Entry, Notice, Request } from '../../web/shared/protocol'
import { blink, btn, visit } from '../web/fixture'
import { expect, test } from './fixture'

import { studio, mobile } from '../support/addresses'

const headers = { Origin: studio, Referer: studio + '/', 'Sec-Fetch-Site': 'same-origin' }
const demo: Command = {
  action: 'start',
  code: '',
  options: {
    source: 'demo', mode: 'avatar', label: '', settings: { ...defaults(), character: 'shark' },
  },
}

// Проверяем контракт сервиса без Vue-панели. В отчёт не выводим содержимое сообщений.
function controller(entry: Entry) {
  const socket = new WebSocket(studio.replace('http:', 'ws:') + '/signal', { origin: studio })
  const inbox: Notice[] = []
  const send = (request: Request) => socket.send(JSON.stringify(request))
  socket.once('open', () => send(entry))
  socket.on('message', data => {
    const notice: Notice = JSON.parse(data.toString())
    if (notice.type !== 'pulse') {
      inbox.push(notice)
    }
  })

  async function next<T extends Notice['type']>(
    type: T, matches: (notice: Extract<Notice, { type: T }>) => boolean = () => true,
  ) {
    let index = -1
    await expect.poll(() => {
      index = inbox.findIndex(item => item.type === type && matches(item as Extract<Notice, { type: T }>))
      return index >= 0
    }, { message: 'Ожидается сообщение ' + type, timeout: 16000 }).toBe(true)
    return inbox.splice(index, 1)[0] as Extract<Notice, { type: T }>
  }

  return { send, next, close: () => socket.close() }
}

function subscribe(token?: string) {
  const state = {
    report: undefined as Report | undefined,
    packets: 0,
    active: false,
    closed: false,
  }
  const access: Record<string, string> = token ? { 'X-Murstudio-Access': token } : {}
  const stream = get(studio + '/_mur/panel', { headers: { ...headers, ...access } }, response => {
    let event = ''
    const lines = createInterface({ input: response })
    lines.on('error', () => { state.closed = true })
    lines.on('line', line => {
      if (line.startsWith('event:')) {
        event = line.slice(6).trim()
      }
      if (!line.startsWith('data:')) return

      if (event === 'status') {
        const status: Report = JSON.parse(line.slice(5))
        state.report = status
        state.active ||= !!status.config || status.busy
      } else if (event === 'packet' || event === 'frame') {
        state.packets++
      }
    })
    response.on('close', () => { state.closed = true })
  })

  async function command(request: Command, revision = state.report!.revision) {
    const response = await fetch(studio + '/_mur/command', {
      method: 'POST',
      redirect: 'error',
      headers: {
        ...headers, ...access,
        'X-Murstudio': 'panel',
        'Content-Type': 'application/json',
        'X-Murstudio-Revision': revision,
      },
      body: JSON.stringify(request),
    })
    await response.body?.cancel()
    return response.status
  }

  return { state, command, close: () => stream.destroy() }
}

async function moving(obs: Page) {
  await expect(obs.locator('#cat')).toBeVisible()
  await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'shark')
  const positions = new Set<string>()
  await expect.poll(async () => {
    const transform = await obs.locator('#head').getAttribute('transform')
    if (transform) {
      positions.add(transform)
    }
    return positions.size
  }, { intervals: [100, 150, 200] }).toBeGreaterThan(3)
}

test('один приватный OBS переключается между фоновым демо и телефоном, старый вывод изолирован', async ({
  browser, baseURL, page,
}) => {
  test.setTimeout(90000)
  expect(baseURL).toBe(studio)
  const obs = await browser.newPage({ baseURL: studio, permissions: [], serviceWorkers: 'block' })
  const phone = await browser.newPage({
    baseURL: mobile, ignoreHTTPSErrors: true, permissions: [], serviceWorkers: 'block',
    viewport: { width: 390, height: 844 },
  })
  const issues: string[] = []
  let denied = false
  obs.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    if (typeof payload !== 'string') return

    const notice: Notice = JSON.parse(payload)
    if (notice.type === 'error' && notice.code === 'denied') {
      denied = true
    }
  }))
  for (const [client, origin] of [[obs, studio], [phone, mobile]] as const) {
    client.on('pageerror', () => issues.push('Ошибка страницы'))
    client.on('websocket', socket => {
      if (socket.url() !== origin.replace('http', 'ws') + '/signal') {
        issues.push('Неожиданный WebSocket')
      }
    })
    await client.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin === origin || url.protocol === 'data:' || url.protocol === 'blob:') {
        return route.continue()
      }

      issues.push('Неожиданный HTTP-запрос')
      return route.abort('blockedbyclient')
    })
    await client.exposeFunction('unexpectedCapture', () => issues.push('Запрос устройства'))
    await client.addInitScript(() => {
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        value: async () => {
          await (window as typeof window & { unexpectedCapture(): Promise<void> }).unexpectedCapture()
          throw new Error('Включение устройств в тесте запрещено')
        },
      })
    })
  }

  let owner = controller({ type: 'create', character: 'shark' })
  const legacy = subscribe()
  const streams = [legacy]
  try {
    const { scene, ownerKey, viewerKey } = await owner.next('created')
    const panel = subscribe((await owner.next('access')).token)
    streams.push(panel)
    await expect.poll(() => !!legacy.state.report && !!panel.state.report).toBe(true)
    await page.goto('/obs')
    await expect(page.locator('#cat')).toBeAttached()
    expect(await panel.command(demo)).toBe(200)
    const local = await owner.next('source', state => state.source === 'demo')
    await expect.poll(() => panel.state.packets).toBeGreaterThan(1)
    const link = studio + '/obs#' + scene + '.' + viewerKey
    await visit(obs, link)
    const viewer = await owner.next('state', state => !!state.pendingViewer)
    await expect(obs.locator('[data-character="shark"]')).toHaveCount(0)
    owner.send({ type: 'decide', role: 'viewer', id: viewer.pendingViewer!.id, accept: true })
    await moving(obs)
    const first = await obs.evaluate(() => performance.timeOrigin)
    await expect(page.locator('#cat')).toBeHidden()

    owner.send({ type: 'invite' })
    await owner.next('invite')
    owner.send({ type: 'revoke', role: 'phone' })
    await moving(obs)

    async function connectPhone() {
      owner.send({ type: 'invite' })
      const { key } = await owner.next('invite')
      await visit(phone, mobile + '/phone#' + scene + '.' + key)
      await btn(phone, 'Подключиться').click()
      const request = await owner.next('state', state => !!state.pendingPhone)
      await expect(phone.locator('.phrase')).toBeVisible()
      expect(await phone.locator('.phrase').textContent() === request.pendingPhone!.phrase).toBe(true)
      await moving(obs)
      owner.send({ type: 'decide', role: 'phone', id: request.pendingPhone!.id, accept: true })
      const source = await owner.next('source', state => state.source === 'phone')
      await owner.next('state', state => state.connected)
      await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
      return source.generation
    }

    // Весь цикл проходит в исходном документе OBS, без навигации и обновления.
    const phoneGeneration = await connectPhone()
    expect(phoneGeneration).toBeGreaterThan(local.generation)
    await blink(phone, obs)
    await expect.poll(() => panel.state.report?.config === null && !panel.state.report.busy).toBe(true)
    expect(await panel.command(demo)).toBe(200)
    const resumed = await owner.next('source', state => state.source === 'demo')
    expect(resumed.generation).toBeGreaterThan(phoneGeneration)
    await expect(phone.getByRole('status')).toHaveText('Нет подключения')
    await moving(obs)
    expect(await obs.evaluate(() => performance.timeOrigin)).toBe(first)

    const remote = await connectPhone()
    expect(remote).toBeGreaterThan(resumed.generation)
    owner.close()
    await expect.poll(() => panel.state.closed).toBe(true)
    await blink(phone, obs)
    expect(await obs.evaluate(() => performance.timeOrigin)).toBe(first)

    await obs.reload()
    await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'shark')
    await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
    await blink(phone, obs)
    const second = await obs.evaluate(() => performance.timeOrigin)
    owner = controller({ type: 'owner', scene, key: ownerKey })
    const restored = subscribe((await owner.next('access')).token)
    streams.push(restored)
    expect((await owner.next('source')).generation).toBe(remote)
    await expect.poll(() => !!restored.state.report).toBe(true)
    expect(await restored.command(demo)).toBe(200)
    expect((await owner.next('source', state => state.source === 'demo')).generation).toBeGreaterThan(remote)
    await expect(phone.getByRole('status')).toHaveText('Нет подключения')
    await moving(obs)
    expect(await obs.evaluate(() => performance.timeOrigin)).toBe(second)

    // Даже со свежей ревизией предыдущий сокет владельца не управляет захватом.
    const revision = restored.state.report!.revision
    expect([400, 403]).toContain(await panel.command({ action: 'stop' }, revision))
    expect([400, 403]).toContain(await legacy.command({ action: 'stop' }, revision))
    await obs.reload()
    await moving(obs)
    // Новая навигация в том же профиле и вкладке не должна брать старый
    // секрет из sessionStorage. Обновление текущей страницы проверено выше.
    await obs.goto('/mark.svg')
    await obs.goto('/obs')
    await expect(obs.locator('#cat')).toBeAttached()
    const count = restored.state.packets
    await expect.poll(() => restored.state.packets - count).toBeGreaterThan(10)
    await expect(obs.locator('#cat')).toBeHidden()
    await visit(obs, link)
    await moving(obs)
    await expect(page.locator('#cat')).toBeHidden()
    expect(legacy.state.active).toBe(false)
    expect(legacy.state.packets).toBe(0)
    expect(legacy.state.closed).toBe(false)

    owner.send({ type: 'revoke', role: 'viewer' })
    await owner.next('state', state => !state.viewer && !state.hasLink)
    await expect(obs.locator('#cat')).toBeHidden()
    expect(denied).toBe(false)
    await visit(obs, link)
    await expect.poll(() => denied).toBe(true)
    await expect(obs.locator('#cat')).toBeHidden()
    expect(restored.state.report?.config?.source).toBe('demo')
    expect(await restored.command({ action: 'stop' })).toBe(200)
    expect(issues).toEqual([])
  } finally {
    owner.close()
    for (const stream of streams) {
      stream.close()
    }
    await Promise.all([obs.close(), phone.close()])
  }
})
