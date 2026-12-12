import { X509Certificate } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chooseAddress, lanConfig } from '../../server/lan'

const ip = '192.168.10.31'
const other = '172.26.32.1'
const local = [other, '127.0.0.1', ip, '10.80.2.1', '203.0.113.1']

describe('Выбор сети для телефона', () => {
  it('учитывает физический адаптер и не угадывает сеть при нескольких адресах', () => {
    expect(chooseAddress(local, [ip])).toBe(ip)
    expect(() => chooseAddress(local, local)).toThrow(/pnpm dev --host/)
    expect(() => chooseAddress(local, [])).toThrow(/pnpm dev --host/)
    expect(chooseAddress(local, [], other)).toBe(other)
    expect(chooseAddress(local, [], '10.80.2.1')).toBe('10.80.2.1')
  })

  it.each(['0.0.0.0', '::', '127.0.0.1', '203.0.113.1', '172.32.1.1', '192.168.0.999', '../folder'])(
    'не открывает вход на %s', invalid => {
      expect(() => chooseAddress([...local, invalid], [invalid])).toThrow()
      expect(() => lanConfig(invalid)).toThrow(/IPv4/)
    },
  )

  it('отклоняет чужой адрес даже в той же подсети', () => {
    expect(() => chooseAddress(local, [ip], '192.168.10.32')).toThrow(/IPv4/)
  })
})

describe('Локальный HTTPS без установки в систему', () => {
  let base: string | undefined

  afterEach(() => {
    vi.useRealTimers()
    if (base) {
      rmSync(base, { recursive: true, force: true })
      base = undefined
    }
  })

  it('выдаёт только публичный ЦС, подписывает один IP и сохраняет доверие при перезапуске', () => {
    base = mkdtempSync(join(tmpdir(), 'mur-lan-'))
    const first = lanConfig(ip, base)
    const { config, ca, file } = first
    const issuer = new X509Certificate(ca)
    const leaf = new X509Certificate(config.tls.cert)
    expect(config.origin.origin).toBe('https://' + ip + ':4443')
    expect(config.host).toBe(ip)
    expect(config.temporary).toBe(false)
    expect(leaf.ca).toBe(false)
    expect(leaf.checkIP(ip)).toBe(ip)
    expect(leaf.checkIP(other)).toBeUndefined()
    expect(leaf.verify(issuer.publicKey)).toBe(true)
    expect(issuer.ca).toBe(true)
    expect(readdirSync(join(base, ip)).sort()).toEqual(['android', 'server.key', 'server.pem'])
    expect(readdirSync(join(base, ip, 'android'))).toEqual(['MurStudio-Android.crt'])
    expect(readFileSync(file, 'utf8').replaceAll('\r\n', '\n').trim()).toBe(issuer.toString().trim())
    expect(lanConfig(ip, base).fingerprint).toBe(first.fingerprint)
    expect(lanConfig(other, base).fingerprint).not.toBe(first.fingerprint)
    expect(lanConfig(ip, base).fingerprint).toBe(first.fingerprint)
  }, 20000)

  it('не заменяет молча просроченную или подменённую пару', () => {
    base = mkdtempSync(join(tmpdir(), 'mur-lan-'))
    const first = lanConfig(ip, base)
    const second = lanConfig(other, base)
    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 182 * 86400000)
    expect(() => lanConfig(ip, base)).toThrow(/новый .crt/)
    vi.useRealTimers()
    expect(lanConfig(ip, base).fingerprint).toBe(first.fingerprint)
    writeFileSync(first.file, Buffer.concat([first.ca, second.ca]))
    expect(() => lanConfig(ip, base)).toThrow(/новый .crt/)
    writeFileSync(first.file, second.ca)
    expect(() => lanConfig(ip, base)).toThrow(/новый .crt/)
    expect(readFileSync(first.file).equals(second.ca)).toBe(true)
  }, 20000)
})
