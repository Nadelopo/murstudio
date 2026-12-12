import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import WebSocket from 'ws'
import type { Entry } from '../../web/shared/protocol'
import { btn, connectOutput, expect, test, visit } from './connected'
import { artLayout, loadArt, value } from './art'
import { studioPort, studio, mobile as phone } from '../support/addresses'

test('по сети доступна только мобильная сборка, движок требует разрешения даже локально', async ({ request }) => {
  const options = { ignoreHTTPSErrors: true, maxRedirects: 0 }
  const page = await request.get(phone + '/phone', options)
  expect(page.status()).toBe(200)
  expect(page.headers()['permissions-policy']).toContain('camera=(self), microphone=()')
  expect(page.headers()['referrer-policy']).toBe('no-referrer')
  const output = await request.get(studio + '/obs/')
  expect(output.status()).toBe(200)
  expect(output.headers()['permissions-policy']).toContain('camera=(), microphone=()')

  let hasChoice = false
  for (const name of readdirSync('dist-phone/assets').filter(path => path.endsWith('.js'))) {
    const script = readFileSync('dist-phone/assets/' + name, 'utf8')
    hasChoice ||= script.includes('Только мимика')
    expect(script.includes('/_mur/') || script.includes('/_engine') || script.includes('Создать сцену'), name).toBe(false)
    expect(script.includes('Показать глаза и рот в эфире'), name).toBe(false)
  }
  expect(hasChoice).toBe(true)
  for (const path of ['/', '/obs', '/_engine', '/_mur/panel', '/_mur/view', '/_mur/command', '/_mur/phone', '/_mur/character',
    '/@vite/client', '/phone.html', '/signal', '/phone?invalid']) {
    const result = await request.get(phone + path, options)
    expect(result.status(), path).toBe(404)
  }

  expect((await request.get(studio + '/_engine')).status()).toBe(403)
  expect((await request.get(studio + '/phone')).status()).toBe(404)
  expect((await request.get(studio, { headers: { Origin: phone } })).status()).toBe(403)
  expect((await request.get(phone + '/phone', { ...options, headers: { Origin: studio } })).status()).toBe(403)
})

function rejection(server: string, origin: string, entry: Entry) {
  return new Promise<string>(resolve => {
    const socket = new WebSocket(server.replace('http', 'ws') + '/signal', {
      origin, rejectUnauthorized: false, followRedirects: false, handshakeTimeout: 2500,
    })
    const timer = setTimeout(() => finish('timeout'), 3500)
    function finish(result: string) {
      clearTimeout(timer)
      resolve(result)
      socket.terminate()
    }
    socket.once('unexpected-response', (_, response) => {
      response.resume()
      finish(String(response.statusCode))
    })
    socket.once('error', () => finish('error'))
    socket.once('open', () => socket.send(JSON.stringify(entry)))
    socket.once('message', raw => {
      const notice = JSON.parse(raw.toString())
      finish(notice.type === 'error' ? notice.code : 'accepted')
    })
  })
}

test('сокеты различают входы панели и телефона, включая попытку открыть чужую роль', async () => {
  const create: Entry = { type: 'create', character: 'cat' }
  expect(await rejection(phone, studio, create)).toBe('403')
  expect(await rejection(studio, phone, create)).toBe('403')
  expect(await rejection(phone, phone, create)).toBe('denied')
  const join: Entry = { type: 'join', scene: 'a'.repeat(22), key: 'b'.repeat(43) }
  expect(await rejection(studio, studio, join)).toBe('denied')
})

async function reserve() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Не удалось зарезервировать порт')
  }

  return {
    port: address.port,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

function launch(port: number, mobile: string, profile?: string) {
  const child = fork(resolve('dist-studio/main.js'), {
    silent: true, windowsHide: true, execArgv: [], cwd: profile,
    env: {
      ...process.env, MUR_E2E: profile ? '' : '1', MUR_STUDIO_PORT: String(port), MUR_WEB_HOST: profile ? '' : '127.0.0.1',
      MUR_WEB_ORIGIN: mobile, MUR_TLS_KEY: '', MUR_TLS_CERT: '',
    },
  })
  let log = ''
  child.stdout!.setEncoding('utf8').on('data', chunk => { log += chunk })
  child.stderr!.setEncoding('utf8').on('data', chunk => { log += chunk })

  return {
    log: () => log,
    async stop() {
      // На Windows child.kill('SIGINT') уничтожает процесс без вызова обработчика.
      // Закрытие IPC запускает тот же shutdown, что и Ctrl+C.
      const alive = () => child.exitCode === null && child.signalCode === null
      // Только тест с профилем на диске запускает фоновый Chrome. Playwright
      // даёт браузеру до 30 с на завершение, затем убирает временный профиль.
      const timeout = profile ? 40_000 : 8_000
      const signal = AbortSignal.timeout(timeout)
      try {
        if (alive()) {
          const exit = once(child, 'exit', { signal })
          if (child.connected) child.disconnect()
          await exit
        }
        expect(child.signalCode, 'Процесс завершился по сигналу').toBeNull()
        return child.exitCode
      } catch (reason) {
        if (!signal.aborted) throw reason
        const stopped = log.includes('фоновый процесс остановлен')
        throw new Error(`Студия не завершилась за ${timeout} мс. Фон ${stopped ? 'подтвердил' : 'не подтвердил'} остановку.`)
      } finally {
        if (alive()) child.kill()
      }
    },
  }
}

test('остановка одного процесса закрывает активные SSE и WSS и освобождает оба порта', async () => {
  test.setTimeout(60_000)
  const local = await reserve()
  const mobile = await reserve()
  const app = 'http://localhost:' + local.port
  const tls = 'https://localhost:' + mobile.port
  await Promise.all([local.close(), mobile.close()])

  // Два одинаковых запуска проверяют повторное использование адресов.
  for (let run = 0; run < 2; run++) {
    const process = launch(local.port, tls)
    let socket: WebSocket | undefined
    let stream: ReadableStreamDefaultReader<Uint8Array> | undefined
    try {
      await expect.poll(process.log).toContain(tls + '/phone')
      const response = await fetch(app + '/_mur/panel', {
        headers: { Origin: app, Referer: app + '/', 'Sec-Fetch-Site': 'same-origin' },
        signal: AbortSignal.timeout(15000),
      })
      expect(response.status).toBe(200)
      stream = response.body!.getReader()
      expect((await stream.read()).done).toBe(false)
      socket = new WebSocket(tls.replace('https', 'wss') + '/signal', {
        origin: tls, rejectUnauthorized: false, handshakeTimeout: 2500,
      })
      await once(socket, 'open')
    } finally {
      const status = await process.stop()
      await stream?.cancel().catch(() => {})
      expect(status).toBe(0)
    }

    await expect.poll(() => socket.readyState).toBe(WebSocket.CLOSED)
  }
})

test('конфликт порта студии завершает процесс, ошибка HTTPS сохраняет локальный запуск', async () => {
  const port = await reserve()
  await port.close()

  const occupied = launch(studioPort, '')
  try {
    await expect.poll(occupied.log).toContain('Порт ' + studioPort + ' занят')
  } finally {
    expect(await occupied.stop()).toBe(1)
  }

  const origin = 'http://localhost:' + port.port
  for (const address of ['', phone]) {
    const isolated = launch(port.port, address)
    try {
      await expect.poll(isolated.log).toContain(origin + '/')
      expect(isolated.log()).toContain(address ? 'Порт HTTPS уже занят' : 'MUR_WEB_ORIGIN')
      const result = await fetch(origin, { signal: AbortSignal.timeout(3000) })
      expect(result.status).toBe(200)
      await result.body?.cancel()
    } finally {
      expect(await isolated.stop()).toBe(0)
    }
  }
})

// Обычная сборка всегда занимает 4173. Не трогаем работающую студию
// пользователя и не проверяем его хранилище в стандартном прогоне.
if (process.env.MUR_CHECK_RESTART === '1') {
  test.describe('Обычная сборка с данными на диске', () => {
    const url = 'http://localhost:4173'
    test.use({ baseURL: url })

    test('после перезапуска на 4173 та же ссылка и разметка восстанавливаются до открытия панели', async ({
      page, obs,
    }) => {
      test.setTimeout(160_000)
      const profile = test.info().outputPath('isolated')
      mkdirSync(profile, { recursive: true })
      const root = obs.locator('#cat')
      let address = ''
      let original: Awaited<ReturnType<typeof artLayout>> | undefined
      for (let run = 0; run < 2; run++) {
        const app = launch(4173, '', profile)
        try {
          // Не обращаться к 4173 до подтверждения запуска именно нашего процесса.
          await expect.poll(() => app.log().includes(url + '/'), { timeout: 8000 }).toBe(true)
          if (!run) {
            await page.goto('/')
            const editor = await loadArt(page)
            await value(editor, 'Положение Y, %', 43)
            await btn(page, 'Симметрия глаз').click()
            await btn(page, 'Применить').click()
            await expect(editor).toHaveCount(0)
            address = await connectOutput(page, obs)
            await expect(root).toHaveAttribute('data-character', 'custom')
            original = await artLayout(root)
          } else {
            await visit(obs, address)
            await expect(root).toBeVisible()
            await expect(root).toHaveAttribute('data-character', 'custom')
            expect(await artLayout(root)).toEqual(original)
            await page.goto('/')
            await expect(btn(page, 'Выбрать персонажа')).toHaveText('Кит')
            await expect(page.locator('main')).toHaveAttribute('data-streaming', 'false')
          }

          await btn(page, 'Вывод в OBS').click()
          await expect(page.getByRole('dialog')).toContainText('Источник подключён')
          expect(await page.getByLabel('Адрес для OBS').inputValue() === address).toBe(true)
          await btn(page, 'Включить вывод').click()
          await expect(page.locator('main')).toHaveAttribute('data-streaming', 'true', { timeout: 25000 })
          await page.goto('/mark.svg')
          await expect(root.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
          await obs.goto('/mark.svg')
        } finally {
          expect(await app.stop()).toBe(0)
        }
        const data = join(profile, '.murstudio')
        expect(readdirSync(join(data, 'art')).length).toBeGreaterThan(0)
        const disk = readFileSync(join(data, 'studio.json'), 'utf8')
        expect(disk.includes(new URL(address).hash.split('.')[1])).toBe(false)
      }
    })
  })
}
