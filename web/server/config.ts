import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createPrivateKey, X509Certificate } from 'node:crypto'
import { isIP } from 'node:net'

export function opensslBinary() {
  const bundled = ['C:/Program Files/Git/mingw64/bin/openssl.exe', 'C:/Program Files/Git/usr/bin/openssl.exe']
  return process.platform === 'win32' ? bundled.find(path => existsSync(path)) ?? 'openssl' : 'openssl'
}

function localCertificate() {
  // Один процесс, один временный сертификат. Ключ остаётся в памяти.
  try {
    const pem = execFileSync(opensslBinary(), [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
      '-nodes', '-days', '1', '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1', '-keyout', '-', '-out', '-',
    ], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 })
    const key = pem.match(/-----BEGIN PRIVATE KEY-----[\s\S]+?-----END PRIVATE KEY-----/)?.[0]
    const cert = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)?.[0]
    if (key && cert) return { key, cert }
  } catch {
    // Ошибка утилиты может содержать её вывод. Не передаём его в журнал.
  }
  throw new Error('Для стенда нужен OpenSSL 1.1.1+ или пара MUR_TLS_CERT и MUR_TLS_KEY.')
}

export class TlsValidationError extends Error {}

function readPair(origin: URL, env: NodeJS.ProcessEnv) {
  if (!env.MUR_TLS_CERT || !env.MUR_TLS_KEY) throw new Error('Нужны сертификат и ключ TLS.')

  const cert = readFileSync(env.MUR_TLS_CERT)
  const key = readFileSync(env.MUR_TLS_KEY)
  const leaf = new X509Certificate(cert)
  const name = origin.hostname.replace(/^\[|\]$/g, '')
  if (!(isIP(name) ? leaf.checkIP(name) : leaf.checkHost(name))) {
    throw new TlsValidationError('Имя в сертификате TLS не совпадает с MUR_WEB_ORIGIN.')
  }
  if (Date.parse(leaf.validFrom) > Date.now()) {
    throw new TlsValidationError('Сертификат TLS ещё не действует. Проверьте часы и дату начала действия.')
  }
  if (Date.parse(leaf.validTo) <= Date.now()) {
    throw new TlsValidationError('Срок действия сертификата TLS истёк. Обновите сертификат.')
  }
  if (!leaf.checkPrivateKey(createPrivateKey(key))) {
    throw new TlsValidationError('Ключ MUR_TLS_KEY не соответствует сертификату MUR_TLS_CERT.')
  }
  return { cert, key }
}

export function config(env: NodeJS.ProcessEnv) {
  const address = env.MUR_WEB_ORIGIN || 'https://localhost:4443'
  const origin = new URL(address)
  if (origin.protocol !== 'https:' || origin.origin !== address || origin.port === '0') {
    throw new Error('MUR_WEB_ORIGIN должен быть HTTPS-адресом без пути, завершающей черты и параметров.')
  }

  const host = env.MUR_WEB_HOST || '127.0.0.1'
  if (!isIP(host)) throw new Error('Укажите IP-адрес в MUR_WEB_HOST.')

  const local = ['127.0.0.1', '::1'].includes(host) &&
    ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
  const temporary = local && !env.MUR_TLS_CERT && !env.MUR_TLS_KEY
  const tls = temporary ? localCertificate() : readPair(origin, env)
  const state = env.MUR_WEB_STATE === ':memory:' && local
    ? undefined : resolve(env.MUR_WEB_STATE || '.murstudio/scenes.json')
  return { origin, host, port: Number(origin.port || 443), temporary, tls, state }
}
