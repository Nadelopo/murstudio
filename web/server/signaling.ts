import { isIP } from 'node:net'
import type { Description } from '../shared/protocol'

// Профиль браузерного DataChannel без внешних ICE-серверов. В сигнализации
// передаются только host-кандидаты, включая скрытые за именами mDNS.
const port = (text: string) => /^[1-9]\d{0,4}$/.test(text) && Number(text) <= 65535
const mdns = /^[a-z0-9][a-z0-9-]{0,62}\.local\.?$/i
const ufrag = /^[a-z0-9+/]{4,256}$/i

function isCandidate(value: string) {
  const [foundation, component, transport, priority, host, number, typ, kind, ...extras] = value.split(' ')
  if (kind !== 'host' || typ !== 'typ' || component !== '1' || !/^[a-z0-9+/]{1,32}$/i.test(foundation) ||
    !/^(?:udp|tcp)$/i.test(transport) || !/^\d{1,10}$/.test(priority) || Number(priority) > 0xffffffff ||
    !(isIP(host) || mdns.test(host)) || !port(number) || extras.length % 2 !== 0) {
    return false
  }

  const seen = new Set<string>()
  for (let i = 0; i < extras.length; i += 2) {
    const key = extras[i]
    const item = extras[i + 1]
    if (seen.has(key)) {
      return false
    }

    seen.add(key)
    if (key === 'tcptype' && /^(active|passive|so)$/.test(item)) continue
    if (key === 'ufrag' && ufrag.test(item)) continue
    if (/^(generation|network-id|network-cost)$/.test(key) && /^\d{1,10}$/.test(item)) continue
    return false
  }

  return seen.has('tcptype') === (transport.toLowerCase() === 'tcp')
}

function isAddress(text: string) {
  const parts = /^IN IP([46]) (\S+)$/.exec(text)
  return !!parts && isIP(parts[2]) === Number(parts[1])
}

// Не допускаем произвольные a=, в частности описания RTP и вложенные данные.
// Уровень сессии и уровень приложения делят единственный набор параметров ICE/DTLS.
const attributes = new Map<string, RegExp>([
  ['group', /^BUNDLE [\w.-]{1,32}$/],
  ['extmap-allow-mixed', /^$/],
  ['msid-semantic', /^ ?WMS(?: \*)?$/],
  ['ice-ufrag', ufrag],
  ['ice-pwd', /^[a-z0-9+/]{22,256}$/i],
  ['ice-options', /^(?:trickle|renomination|ice2)(?: (?:trickle|renomination|ice2)){0,2}$/],
  ['fingerprint', /^sha-256 (?:[\da-f]{2}:){31}[\da-f]{2}$/i],
  ['mid', /^[\w.-]{1,32}$/],
  ['max-message-size', /^\d{1,10}$/],
  ['sendrecv', /^$/],
  ['end-of-candidates', /^$/],
])

function validSdp(type: Description['type'], sdp: string) {
  if (sdp.length > 16 * 1024) {
    return false
  }

  const lines = sdp.split(/\r?\n/)
  if (lines.at(-1) === '') {
    lines.pop()
  }
  if (lines.length > 128 || lines.some(line => !/^[\x20-\x7e]{1,1024}$/.test(line))) {
    return false
  }

  const origin = /^o=[\w.-]{1,64} \d{1,20} \d{1,20} (.+)$/.exec(lines[1])
  if (lines[0] !== 'v=0' || !origin || !isAddress(origin[1]) || lines[2] !== 's=-' || lines[3] !== 't=0 0') {
    return false
  }

  const mediaIndex = lines.findIndex(line => line.startsWith('m='))
  const media = /^m=application (\d+) UDP\/DTLS\/SCTP webrtc-datachannel$/.exec(lines[mediaIndex])
  const connection = lines[mediaIndex + 1]
  if (!media || !port(media[1]) || !connection?.startsWith('c=') || !isAddress(connection.slice(2))) {
    return false
  }

  let candidate = false
  const fields = new Map<string, string>()
  for (let i = 4; i < lines.length; i++) {
    if (i === mediaIndex || i === mediaIndex + 1) continue

    // Всё остальное обязано быть атрибутом. Второе m= любого типа недопустимо.
    const attr = /^a=([a-z-]+)(?::(.+))?$/.exec(lines[i])
    if (!attr) {
      return false
    }

    const [, name, value = ''] = attr
    if (name === 'candidate') {
      if (i < mediaIndex || !isCandidate(value)) {
        return false
      }

      candidate = true
      continue
    }

    // Firefox указывает направление и для сессии, и для канала данных.
    // Только этот флаг без значения может встречаться на обоих уровнях.
    const key = name === 'sendrecv' && i < mediaIndex ? 'session:sendrecv' : name
    if (fields.has(key) ||
      (i < mediaIndex && ['mid', 'sctp-port', 'max-message-size', 'end-of-candidates'].includes(name))) {
      return false
    }

    const valid = name === 'setup' ? validSetup(type, value)
      : name === 'sctp-port' ? port(value) : attributes.get(name)?.test(value)
    if (!valid) {
      return false
    }
    fields.set(key, value)
  }

  return candidate &&
    ['mid', 'sctp-port', 'ice-ufrag', 'ice-pwd', 'fingerprint', 'setup'].every(key => fields.has(key)) &&
    (!fields.has('group') || fields.get('group') === 'BUNDLE ' + fields.get('mid'))
}

function validSetup(type: Description['type'], value: string) {
  return type === 'offer' ? value === 'actpass' : value === 'active' || value === 'passive'
}

export function isDescription(value: unknown): value is Description {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Reflect.ownKeys(value).length !== 2 ||
    !Object.hasOwn(value, 'type') || !Object.hasOwn(value, 'sdp')) {
    return false
  }

  const { type, sdp } = value as Record<string, unknown>
  return (type === 'offer' || type === 'answer') && typeof sdp === 'string' && validSdp(type, sdp)
}
