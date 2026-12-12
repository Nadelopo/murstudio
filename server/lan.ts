import { execFileSync } from 'node:child_process'
import { randomBytes, X509Certificate } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join, resolve } from 'node:path'
import { opensslBinary } from '../web/server/config'
import { phoneConfig } from './phone'

function privateAddress(ip: string) {
  return isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)
}

function windowsAddresses() {
  // VPN и виртуальные коммутаторы часто тоже имеют адрес из частной сети.
  const command = 'Get-NetIPConfiguration -ErrorAction Stop | Where-Object { ' +
    '$_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq "Up" -and $_.NetAdapter.HardwareInterface ' +
    '} | ForEach-Object { $_.IPv4Address.IPAddress }'
  try {
    const shell = join(process.env.SystemRoot ?? 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
    return execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true, timeout: 15000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim().split(/\s+/)
  } catch {
    return []
  }
}

export function chooseAddress(local: string[], candidates: string[], requested?: string) {
  const addresses = [...new Set(local.filter(privateAddress))]
  const matches = addresses.filter(ip => requested === undefined ? candidates.includes(ip) : ip === requested)
  if (matches.length !== 1) {
    const hint = addresses.length ? ' Адреса ПК: ' + addresses.join(', ') : ' Проверьте подключение к роутеру.'
    throw new Error('Укажите один частный IPv4 компьютера: pnpm dev --host <IP>.' + hint)
  }

  return matches[0]
}

export function lanAddress(requested?: string) {
  const local = Object.values(networkInterfaces()).flatMap(items =>
    (items ?? []).filter(item => item.family === 'IPv4' && !item.internal).map(item => item.address))
  const candidates = !requested && process.platform === 'win32' ? windowsAddresses() : local
  return chooseAddress(local, candidates, requested)
}

const androidFile = 'MurStudio-Android.crt'

function issue(folder: string, ip: string) {
  const signingKey = join(folder, 'temporary.key')
  const android = join(folder, 'android')
  mkdirSync(android, { mode: 0o700 })
  const issuer = join(android, androidFile)
  const binary = opensslBinary()
  const options = ['req', '-new', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1']
  // На диске временный ключ ЦС зашифрован. Пароль живёт только в памяти и передаётся по stdin.
  const password = randomBytes(32).toString('hex') + '\n'
  function run(args: string[]) {
    execFileSync(binary, [...options, ...args], {
      input: password, windowsHide: true, timeout: 15000, stdio: ['pipe', 'pipe', 'ignore'],
    })
  }

  try {
    run([
      '-subj', '/CN=MurStudio LAN ' + ip, '-days', '181', '-passout', 'stdin',
      '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0',
      '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
      '-keyout', signingKey, '-out', issuer,
    ])
    const key = join(folder, 'server.key')
    writeFileSync(key, '', { mode: 0o600, flag: 'wx' })
    run([
      '-subj', '/CN=' + ip, '-days', '180', '-CA', issuer, '-CAkey', signingKey, '-passin', 'stdin',
      '-addext', 'basicConstraints=critical,CA:FALSE', '-addext', 'subjectAltName=IP:' + ip,
      '-addext', 'keyUsage=critical,digitalSignature', '-addext', 'extendedKeyUsage=serverAuth',
      '-nodes', '-keyout', key, '-out', join(folder, 'server.pem'),
    ])
  } catch {
    throw new Error('Не удалось выпустить сертификат для телефона. Проверьте OpenSSL 3 (в Windows входит в Git).')
  } finally {
    rmSync(signingKey, { force: true })
  }
}

export function lanConfig(ip: string, base = resolve('.murstudio/lan')) {
  if (!privateAddress(ip)) {
    throw new Error('Для телефона нужен частный IPv4 компьютера.')
  }

  const folder = join(base, ip)
  if (!existsSync(folder)) {
    mkdirSync(base, { recursive: true, mode: 0o700 })
    const temp = mkdtempSync(join(base, 'issue-'))
    try {
      issue(temp, ip)
      renameSync(temp, folder)
    } finally {
      if (existsSync(temp)) {
        rmSync(temp, { recursive: true, force: true })
      }
    }
  }

  const file = join(folder, 'android', androidFile)
  try {
    const config = phoneConfig({
      MUR_WEB_HOST: ip, MUR_WEB_ORIGIN: 'https://' + ip + ':4443',
      MUR_TLS_CERT: join(folder, 'server.pem'), MUR_TLS_KEY: join(folder, 'server.key'),
    })
    const ca = readFileSync(file)
    const issuer = new X509Certificate(ca)
    const leaf = new X509Certificate(config.tls.cert)
    if (ca.toString().replaceAll('\r\n', '\n').trim() !== issuer.toString().trim() ||
        !issuer.ca || !issuer.verify(issuer.publicKey) || leaf.ca || !leaf.checkIssued(issuer) ||
        !leaf.verify(issuer.publicKey) || Date.parse(issuer.validFrom) > Date.now() ||
        Date.parse(issuer.validTo) <= Date.now()) {
      throw new Error('Недействительный сертификат')
    }

    return { config, ca, file, fingerprint: issuer.fingerprint256 }
  } catch {
    throw new Error('Проверьте дату и сертификаты в ' + folder +
      '. Для замены переименуйте папку, повторите pnpm dev --host и установите новый .crt на телефон.')
  }
}
