import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type APIRequestContext } from '@playwright/test'
import WebSocket from 'ws'
import { idPattern, secretPattern, type Notice, type Request } from '../../web/shared/protocol'

// Самоподписанный сертификат допускается только на локальном тестовом стенде.
// Не следуем перенаправлениям и не подставляем адрес из переменных окружения.
const origin = 'https://localhost:4743'
const assets = 'dist-web/assets'

function scripts() {
  const files = readdirSync(assets, { recursive: true, encoding: 'utf8' })
    .filter(name => /\.m?js$/.test(name))
  expect(files.length).toBeGreaterThan(0)
  return files
}

function fetchLocal(request: APIRequestContext, path: string, method: 'GET' | 'HEAD' | 'POST') {
  return request.fetch(origin + path, {
    method,
    headers: { Origin: origin },
    ignoreHTTPSErrors: true,
    maxRedirects: 0,
  })
}

test('в JS-сборке сайта нет маршрутов управления локальным процессом', () => {
  for (const name of scripts()) {
    const text = readFileSync(join(assets, name), 'utf8')
    expect(text.includes('/_mur/') || text.includes('/_engine'), name).toBe(false)
  }
})

test('HTTPS отдаёт страницы и ресурсы, разрешая камеру только телефону', async ({ request }) => {
  const asset = '/assets/' + scripts()[0].replaceAll('\\', '/')
  const paths = ['/', '/obs', '/phone', '/models/face_landmarker.task', '/mark.svg', asset]
  for (const path of paths) {
    for (const method of ['GET', 'HEAD'] as const) {
      await test.step(method + ' ' + path, async () => {
        const response = await fetchLocal(request, path, method)
        const headers = response.headers()
        expect(response.status()).toBe(200)
        expect(headers['content-security-policy']).toMatch(/(?:^|;)\s*default-src\s+'self'\s*(?:;|$)/i)
        expect(headers['referrer-policy']).toBe('no-referrer')
        expect(Object.keys(headers).some(name => name.startsWith('access-control-'))).toBe(false)
        const rules = (headers['permissions-policy'] ?? '').replace(/\s/g, '').split(',')
        expect(rules).toContain(path === '/phone' ? 'camera=(self)' : 'camera=()')
        expect(rules).toContain('microphone=()')
        const size = (await response.body()).length
        if (method === 'HEAD') {
          expect(size).toBe(0)
        } else {
          expect(size).toBeGreaterThan(0)
        }

        await response.dispose()
      })
    }
  }
})

test('HTTPS отдаёт заранее сжатый WASM по исходному URL', async ({ request }) => {
  const files = readdirSync(assets).filter(name => name.endsWith('.wasm'))
  expect(files.length).toBeGreaterThan(0)

  for (const name of files) {
    const path = join(assets, name)
    const compressedSize = statSync(path + '.gz').size
    expect(compressedSize).toBeLessThan(statSync(path).size)

    const response = await request.get(origin + '/assets/' + name, {
      headers: { 'Accept-Encoding': 'gzip' },
      ignoreHTTPSErrors: true,
      maxRedirects: 0,
    })
    expect(response.status()).toBe(200)
    expect(response.headers()).toMatchObject({
      vary: 'Accept-Encoding',
      'content-type': 'application/wasm',
      'content-encoding': 'gzip',
      'content-length': String(compressedSize),
    })
    expect((await response.body()).equals(readFileSync(path))).toBe(true)
    await response.dispose()
  }
})

test('HTTPS не обслуживает локальные маршруты, произвольные файлы, запросы с параметрами и POST', async ({ request }) => {
  const asset = '/assets/' + scripts()[0].replaceAll('\\', '/')
  const blocked = [
    '/_engine', '/_mur/', '/_mur/panel', '/_mur/view', '/_mur/command',
    '/signal', '/index.html', '/package.json', '/phone?test=1', '/mark.svg?test=1', asset + '?test=1',
  ]
  for (const method of ['GET', 'HEAD', 'POST'] as const) {
    const paths = method === 'POST' ? ['/', '/phone', '/_mur/command'] : blocked
    for (const path of paths) {
      const response = await fetchLocal(request, path, method)
      const status = response.status()
      await response.dispose()
      expect(status >= 400 && status < 500, method + ' ' + path + ' → ' + status).toBe(true)
    }
  }
})

const create = JSON.stringify({ type: 'create', character: 'cat' } satisfies Request)
type Outcome = 'refused' | 'upgraded' | 'created' | 'closed' | 'failed' | 'timeout'

// В отчёт возвращаем только категорию результата, даже если получен неверный ответ.
function signal(path: string, from?: string, payload?: string | Buffer) {
  return new Promise<Outcome>(resolve => {
    const socket = new WebSocket('wss://localhost:4743' + path, {
      origin: from,
      rejectUnauthorized: false,
      followRedirects: false,
      perMessageDeflate: false,
    })
    let opened = false
    let created = false
    let done = false
    const timer = setTimeout(() => finish('timeout'), 3000)

    function finish(outcome: Outcome) {
      if (done) return

      done = true
      clearTimeout(timer)
      socket.terminate()
      resolve(outcome)
    }

    socket.once('unexpected-response', (_, response) => {
      response.resume()
      const status = response.statusCode ?? 0
      finish(status >= 400 && status < 500 && status !== 429 ? 'refused' : 'failed')
    })
    socket.on('error', (error: NodeJS.ErrnoException) => {
      finish(!opened && error.code === 'ECONNRESET' ? 'refused' : 'failed')
    })
    socket.once('open', () => {
      opened = true
      if (payload === undefined) {
        finish('upgraded')
        return
      }

      socket.send(payload)
    })
    socket.on('message', (data, binary) => {
      try {
        const notice = JSON.parse(data.toString()) as Notice
        if (notice.type === 'error' && !binary && (!created || notice.code === 'revoked')) return
        if (created && !binary && notice.type === 'state' && notice.character === 'cat') return
        if (created || binary || notice.type !== 'created' || !idPattern.test(notice.scene) ||
          !secretPattern.test(notice.ownerKey) || !secretPattern.test(notice.viewerKey) ||
          notice.ownerKey === notice.viewerKey) {
          finish('failed')
          return
        }

        created = true
        socket.send(JSON.stringify({ type: 'delete' } satisfies Request))
      } catch {
        finish('failed')
      }
    })
    socket.once('close', () => {
      finish(!opened ? 'failed' : created ? 'created' : 'closed')
    })
  })
}

test('WSS создаёт сцену на /signal при точном HTTPS Origin и удаляет её по запросу владельца', async () => {
  expect(await signal('/signal', origin, create)).toBe('created')
})

test('WSS отклоняет неверный или отсутствующий Origin, другой путь и query до upgrade', async () => {
  expect(await signal('/signal')).toBe('refused')
  expect(await signal('/signal', 'http://localhost:4743')).toBe('refused')
  expect(await signal('/signal', 'https://localhost:4744')).toBe('refused')
  expect(await signal('/obs', origin)).toBe('refused')
  expect(await signal('/signal?test=1', origin)).toBe('refused')
})

test('WSS закрывает канал при нарушении формата или превышении лимита 24 КиБ', async () => {
  // В бинарном сообщении и в слишком длинном тексте JSON сам по себе корректен.
  expect(await signal('/signal', origin, Buffer.from(create))).toBe('closed')
  expect(await signal('/signal', origin, '{')).toBe('closed')
  expect(await signal('/signal', origin, create.padEnd(24 * 1024 + 1))).toBe('closed')
  const extra = JSON.stringify({ type: 'create', character: 'cat', extra: true })
  expect(await signal('/signal', origin, extra)).toBe('closed')
})
