import { once } from 'node:events'
import { createServer } from 'node:https'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkPhone, type PhoneInfo } from '../../server/phone'
import { BrowserUnavailable, phoneSite, siteConnection } from '../../server/phoneBrowser'
import { config } from '../../web/server/config'

describe('Сайт телефона в локальной студии', () => {
  it('готовность зависит от проверки сайта в браузере', async () => {
    const hosted = vi.fn().mockResolvedValueOnce(true).mockRejectedValueOnce(new BrowserUnavailable())
      .mockRejectedValueOnce(new Error('offline'))
    const entry = { origin: phoneSite, error: '', hosted }
    expect(await checkPhone(entry, false)).toEqual({ origin: phoneSite, error: '' })
    expect((await checkPhone(entry, false)).error).toContain('Chrome или Edge')
    expect((await checkPhone(entry, false)).error).toContain('интернет')
    expect(hosted).toHaveBeenCalledTimes(3)
  })

  it('не открывает произвольный адрес и не запускает профиль после закрытия студии', async () => {
    const hosted = vi.fn()
    const origin = phoneSite + '.example.org'
    expect((await checkPhone({ origin, error: '', hosted }, false)).origin).toBe('')
    expect(hosted).not.toHaveBeenCalled()
    expect(() => siteConnection(origin)).toThrow()
    const connection = siteConnection(phoneSite)
    await connection.close()
    await expect(connection.check()).rejects.toThrow('Студия закрыта')
  })
})

describe('Проверка HTTPS для QR', () => {
  const { tls } = config({})
  const calls: string[] = []
  let mode = ''
  let phone: PhoneInfo
  const server = createServer(tls, (request, response) => {
    calls.push(request.method + ' ' + request.url + ' ' + request.headers.host)
    if (mode === 'timeout') return

    if (mode === 'redirect') {
      response.writeHead(302, { Location: '/other' }).end()
      return
    }

    if (mode !== 'other') {
      response.setHeader('X-Murstudio-Page', 'phone')
    }
    response.setHeader('Content-Type', mode === 'wrong' ? 'text/plain' : 'text/html; charset=utf-8')
    response.writeHead(mode === 'unavailable' ? 503 : 200).end()
  })

  beforeAll(async () => {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Нет локального адреса стенда')
    }

    phone = { origin: 'https://localhost:' + address.port, error: '', testCA: tls.cert }
  })

  beforeEach(() => {
    mode = ''
    calls.length = 0
  })

  afterAll(async () => {
    server.close()
    server.closeAllConnections()
    await once(server, 'close')
  })

  it('проверяет ровно /phone по HEAD и не возвращает сертификат в панель', async () => {
    expect(await checkPhone(phone, true)).toEqual({ origin: phone.origin, error: '' })
    expect(calls).toEqual(['HEAD /phone ' + new URL(phone.origin).host])
  })

  it('сохраняет причину ошибки запуска, не отправляет запросов', async () => {
    const error = 'Порт HTTPS уже занят.'
    expect(await checkPhone({ ...phone, error }, true)).toEqual({ origin: '', error })
    expect(calls).toEqual([])
  })

  it.each(['redirect', 'wrong', 'unavailable', 'other'])('отклоняет ответ %s без повтора и редиректа', async value => {
    mode = value
    const result = await checkPhone(phone, true)
    expect(result.origin).toBe('')
    expect(result.error).toContain('нет страницы телефона')
    expect(calls).toHaveLength(1)
  })

  it('отказывает недоверенному TLS даже на тестовом сервере', async () => {
    const result = await checkPhone({ origin: phone.origin, error: '' }, true)
    expect(result.origin).toBe('')
    expect(result.error).toContain('TLS')
    expect(calls).toEqual([])
  })

  it('подсказывает проверить порт, когда HTTPS уже остановлен', async () => {
    const closed = createServer(tls)
    closed.listen(0, '127.0.0.1')
    await once(closed, 'listening')
    const address = closed.address()
    closed.close()
    await once(closed, 'close')
    if (!address || typeof address === 'string') {
      throw new Error('Нет локального адреса стенда')
    }

    const result = await checkPhone({ ...phone, origin: 'https://127.0.0.1:' + address.port }, true)
    expect(result.origin).toBe('')
    expect(result.error).toContain('порт HTTPS')
  })

  it('не использует тестовый сертификат в обычном режиме или вне точного адреса стенда', async () => {
    for (const test of [true, false]) {
      const addresses = [
        phone.origin + '/other', phone.origin + '#secret',
        phone.origin.replace('https://', 'https://secret@'), phone.origin.replace('https:', 'http:'),
        phone.origin.replace('localhost', '127.0.0.2'), phone.origin.replace('localhost', '[::ffff:7f00:1]'),
      ]
      if (!test) {
        addresses.push(phone.origin)
      }
      for (const origin of addresses) {
        const result = await checkPhone({ ...phone, origin }, test)
        expect(result.origin).toBe('')
        expect(result.error).toContain('MUR_WEB_ORIGIN')
        expect(result.error).not.toContain('secret')
      }
    }
    expect(calls).toEqual([])
  })

  it('ограничивает время проверки зависшей страницы', async () => {
    mode = 'timeout'
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    const limit = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(200))
    try {
      const result = await checkPhone(phone, true)
      expect(limit).toHaveBeenCalledWith(4000)
      expect(result.origin).toBe('')
      expect(result.error).toContain('не отвечает')
    } finally {
      limit.mockRestore()
    }
  })
})
