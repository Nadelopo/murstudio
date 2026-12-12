import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { phoneConfig } from '../../server/phone'
import { config } from '../../web/server/config'
import { Scenes } from '../../web/server/scenes'
import { resource, validAddress } from '../../web/server/site'
import { allows, tickScenes } from '../../web/server/transport'
import type { Entry } from '../../web/shared/protocol'

describe('Раздельные входы студии', () => {
  it('принимает только ресурсы собственного входа', () => {
    for (const path of ['/', '/obs', '/obs/', '/_engine', '/index.html']) {
      expect(resource(path, 'studio')).toBe('index.html')
      expect(resource(path, 'phone')).toBeNull()
    }

    expect(resource('/phone', 'phone')).toBe('phone.html')
    expect(resource('/phone', 'studio')).toBeNull()
    for (const path of ['/phone.html', '/phone/', '/_mur/phone', '/_mur/command', '/signal', '/@vite/client']) {
      expect(resource(path, 'phone')).toBeNull()
      expect(resource(path, 'studio')).toBeNull()
    }
  })

  it('не принимает адреса из сети и чужое происхождение запроса', () => {
    const url = new URL('http://localhost:4173')
    const req = new IncomingMessage(new Socket())
    req.headers.host = url.host
    Object.defineProperty(req.socket, 'remoteAddress', { value: '192.0.2.31', configurable: true })
    expect(validAddress(req, url, 'studio')).toBe(false)
    Object.defineProperty(req.socket, 'remoteAddress', { value: '::1' })
    expect(validAddress(req, url, 'studio')).toBe(true)
    req.headers.origin = 'https://localhost:4173'
    expect(validAddress(req, url, 'studio')).toBe(false)
    req.headers.origin = url.origin
    req.headers.host = 'localhost:4174'
    expect(validAddress(req, url, 'studio')).toBe(false)
  })

  it('фильтрует каждое присоединение к сцене по входу', () => {
    const credentials = { key: 'a'.repeat(43), scene: 'b'.repeat(22) }
    const entries: Entry[] = [
      { type: 'create', character: 'panda' },
      { type: 'owner', ...credentials },
      { type: 'viewer', binding: 'c'.repeat(43), ...credentials },
      { type: 'join', ...credentials },
      { type: 'resume', ...credentials },
      { type: 'retire', ...credentials },
    ]
    for (const entry of entries) {
      const mobile = ['join', 'resume', 'retire'].includes(entry.type)
      expect(allows('web', entry)).toBe(true)
      expect(allows('phone', entry)).toBe(mobile)
      expect(allows('studio', entry)).toBe(!mobile)
    }
  })

  it('проверяет все сцены одним таймером и прекращает его при выключении', () => {
    vi.useFakeTimers()
    try {
      const scenes = new Scenes()
      const tick = vi.spyOn(scenes, 'tick')
      const stop = tickScenes(scenes)
      vi.advanceTimersByTime(800)
      expect(tick).toHaveBeenCalledTimes(2)
      stop()
      vi.advanceTimersByTime(800)
      expect(tick).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Адрес в QR', () => {
  const host = { MUR_WEB_HOST: '192.0.2.31' }
  it.each(['localhost', 'localhost.', 'studio.localhost', '127.0.0.1', '127.0.0.3', '[::1]', '0.0.0.0'])(
    'не выдаёт QR на %s вне тестов',
    name => {
      expect(() => phoneConfig({ ...host, MUR_WEB_ORIGIN: 'https://' + name })).toThrow(/localhost/)
    },
  )

  it('не подменяет отсутствующую конфигурацию временным сертификатом', () => {
    expect(() => phoneConfig({})).toThrow(/MUR_WEB_ORIGIN/)
    expect(() => phoneConfig({ ...host, MUR_WEB_ORIGIN: 'https://example.org/phone' })).toThrow(/без пути/)
    expect(() => phoneConfig({ ...host, MUR_WEB_ORIGIN: 'https://example.org' })).toThrow(/MUR_TLS_CERT/)
    expect(() => phoneConfig({ ...host, MUR_WEB_ORIGIN: 'https://localhost:4714', MUR_E2E: '1' })).toThrow(/Тестовый/)
    for (const binding of ['::', '0.0.0.0']) {
      expect(() => phoneConfig({ MUR_WEB_HOST: binding, MUR_WEB_ORIGIN: 'https://localhost', MUR_E2E: '1' })).toThrow(/Тестовый/)
    }
  })

  it('поясняет отказ при неверном ключе, просроченном и ещё не действующем сертификате', { timeout: 15000 }, () => {
    const { tls } = config({})
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const directory = mkdtempSync(join(tmpdir(), 'mur-studio-'))
    const cert = join(directory, 'leaf.pem')
    const key = join(directory, 'private.pem')
    const env = {
      MUR_E2E: '1', MUR_WEB_HOST: '127.0.0.1', MUR_WEB_ORIGIN: 'https://localhost:4714',
      MUR_TLS_CERT: cert, MUR_TLS_KEY: key,
    }
    try {
      writeFileSync(cert, tls.cert, { mode: 0o600 })
      writeFileSync(key, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
      expect(() => phoneConfig(env)).toThrow(/Ключ MUR_TLS_KEY/)

      writeFileSync(key, tls.key)
      const now = Date.now()
      vi.useFakeTimers()
      vi.setSystemTime(now + 2 * 86_400_000)
      expect(() => phoneConfig(env)).toThrow(/истёк/)
      vi.setSystemTime(now - 2 * 86_400_000)
      expect(() => phoneConfig(env)).toThrow(/ещё не действует/)
    } finally {
      vi.useRealTimers()
      unlinkSync(key)
      unlinkSync(cert)
      rmdirSync(directory)
    }
  })
})
