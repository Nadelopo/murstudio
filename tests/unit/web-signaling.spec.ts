import { describe, expect, it } from 'vitest'
import { isDescription } from '../../web/server/signaling'

// Синтетические значения, без адресов и идентификаторов с тестовой машины.
const media = 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel'
const candidate = 'a=candidate:123 1 udp 2122260223 sample.local 49152 typ host generation 0 network-cost 999'
const fingerprint = 'a=fingerprint:sha-256 ' + Array(32).fill('AB').join(':')
const lines = [
  'v=0',
  'o=- 123456789 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'a=group:BUNDLE 0',
  'a=extmap-allow-mixed',
  'a=msid-semantic: WMS',
  media,
  'c=IN IP4 0.0.0.0',
  candidate,
  'a=ice-ufrag:ABcd',
  'a=ice-pwd:1234567890abcdefghij+/AB',
  'a=ice-options:trickle',
  fingerprint,
  'a=setup:actpass',
  'a=mid:0',
  'a=sctp-port:5000',
  'a=max-message-size:262144',
]
const offer = { type: 'offer', sdp: lines.join('\r\n') + '\r\n' }

describe('SDP для единственного WebRTC DataChannel', () => {
  it('принимает предложение с полным набором ICE и ответ другого узла', () => {
    expect(isDescription(offer)).toBe(true)
    for (const role of ['active', 'passive']) {
      expect(isDescription({ type: 'answer', sdp: offer.sdp.replace('actpass', role) })).toBe(true)
    }
  })

  it('принимает sendrecv Firefox по одному разу в сессии и в секции канала данных', () => {
    const sdp = [
      'v=0',
      'o=mozilla...THIS_IS_SDPARTA-99.0 123 0 IN IP4 0.0.0.0',
      's=-',
      't=0 0',
      'a=sendrecv',
      fingerprint,
      'a=group:BUNDLE 0',
      'a=ice-options:trickle',
      'a=msid-semantic:WMS *',
      media,
      'c=IN IP4 0.0.0.0',
      'a=candidate:0 1 UDP 2122252543 sample.local 49152 typ host',
      'a=candidate:1 1 TCP 2105524479 sample.local 9 typ host tcptype active',
      'a=sendrecv',
      'a=end-of-candidates',
      'a=extmap-allow-mixed',
      'a=ice-pwd:1234567890abcdefghij+/AB',
      'a=ice-ufrag:ABcdEfgh',
      'a=mid:0',
      'a=setup:actpass',
      'a=sctp-port:5000',
      'a=max-message-size:1073741823',
    ].join('\r\n') + '\r\n'
    expect(isDescription({ type: 'offer', sdp })).toBe(true)
    expect(isDescription({ type: 'answer', sdp: sdp.replace('actpass', 'active') })).toBe(true)
    expect(isDescription({ ...offer, sdp: sdp.replace('a=sendrecv', 'a=sendrecv:data') })).toBe(false)
    expect(isDescription({ ...offer, sdp: offer.sdp + 'a=sendrecv:data' })).toBe(false)
    for (const field of ['a=sendrecv', fingerprint, 'a=ice-options:trickle']) {
      expect(isDescription({ ...offer, sdp: sdp.replace(media, field + '\r\n' + media) })).toBe(false)
      expect(isDescription({ ...offer, sdp: sdp + field + '\r\n' })).toBe(false)
    }
  })

  it('допускает разные локальные адреса, несколько кандидатов и необязательные поля', () => {
    const sdp = lines
      .filter(line => !/^a=(extmap-allow-mixed|msid-semantic|ice-options|max-message-size)/.test(line))
      .concat([
        'a=candidate:2 1 UDP 12345 192.0.2.1 40000 typ host',
        'a=candidate:abc 1 tcp 12345 2001:db8::1 9 typ host tcptype active generation 0 ufrag ABcd network-id 2',
        'a=end-of-candidates',
      ])
      .join('\n')
      .replace('c=IN IP4 0.0.0.0', 'c=IN IP6 ::')
      .replace('BUNDLE 0', 'BUNDLE data')
      .replace('a=mid:0', 'a=mid:data')
    expect(isDescription({ type: 'offer', sdp })).toBe(true)
  })

  it('ограничивает число строк и длину SDP независимо друг от друга', () => {
    const count = 128 - lines.length
    const maxLines = offer.sdp + (candidate + '\r\n').repeat(count)
    expect(isDescription({ ...offer, sdp: maxLines })).toBe(true)
    expect(isDescription({ ...offer, sdp: maxLines + candidate })).toBe(false)

    const extended = candidate.replace('sample.local', 'a'.repeat(60) + '.local') + ' ufrag ABcd network-id 2\r\n'
    const oversized = offer.sdp + extended.repeat(count)
    expect(oversized.length).toBeGreaterThan(16 * 1024)
    expect(isDescription({ ...offer, sdp: offer.sdp + extended })).toBe(true)
    expect(isDescription({ ...offer, sdp: oversized })).toBe(false)
  })

  it.each([
    null, undefined, true, 12, offer.sdp, {}, [offer], { type: 'offer' }, { sdp: offer.sdp },
    { ...offer, type: 'pranswer' }, { ...offer, type: 'rollback' }, { ...offer, type: 'answer' },
    { ...offer, sdp: null }, { ...offer, sdp: [] }, { ...offer, sdp: '' },
    { ...offer, candidate }, { ...offer, extra: undefined }, Object.create(offer),
  ])('отклоняет чужой формат описания №%#', description => {
    expect(isDescription(description)).toBe(false)
  })

  it.each([
    'v=', 'o=', 's=', 't=', 'm=', 'c=', 'a=candidate:', 'a=ice-ufrag:', 'a=ice-pwd:',
    'a=fingerprint:', 'a=setup:', 'a=mid:', 'a=sctp-port:',
  ])('требует поле %s', prefix => {
    const sdp = lines.filter(line => !line.startsWith(prefix)).join('\r\n')
    expect(isDescription({ ...offer, sdp })).toBe(false)
  })

  it.each([
    ['v=0', 'v=1'],
    ['IN IP4 127.0.0.1', 'IN IP4 invalid'],
    ['BUNDLE 0', 'BUNDLE other'],
    [media, 'm=audio 9 UDP/TLS/RTP/SAVPF 111'],
    [media, 'm=video 9 UDP/TLS/RTP/SAVPF 96'],
    [media, 'm=application 9 UDP/DTLS/SCTP unknown'],
    ['9 UDP/DTLS/SCTP', '0 UDP/DTLS/SCTP'],
    ['9 UDP/DTLS/SCTP', '70000 UDP/DTLS/SCTP'],
    ['c=IN IP4', 'c=IN IP6'],
    ['sample.local', 'example.org'],
    ['49152 typ', '65536 typ'],
    ['1 udp', '2 udp'],
    ['1 udp', '1 tcp'],
    ['typ host', 'typ relay'],
    ['generation 0', 'generation'],
    ['generation 0', 'generation 0 generation 1'],
    ['generation 0', 'payload arbitrary'],
    ['a=ice-ufrag:ABcd', 'a=ice-ufrag:???'],
    ['1234567890abcdefghij+/AB', 'short'],
    [fingerprint, 'a=fingerprint:sha-256 01:02'],
    ['actpass', 'active'],
    ['sctp-port:5000', 'sctp-port:0'],
    ['sctp-port:5000', 'sctp-port:70000'],
    ['sctp-port:5000', 'sctp-port:1.5'],
    ['a=mid:0', 'a=mid:0\u0000'],
    ['a=mid:0', 'a=mid:0\rm=audio 9 UDP/TLS/RTP/SAVPF 111'],
  ])('отклоняет некорректное поле №%#', (before, after) => {
    const sdp = offer.sdp.replace(before, after)
    expect(sdp).not.toBe(offer.sdp)
    expect(isDescription({ ...offer, sdp })).toBe(false)
  })

  it.each([
    media,
    'm=audio 0 UDP/TLS/RTP/SAVPF 111',
    'm=video 9 UDP/TLS/RTP/SAVPF 96',
    ' M=VIDEO 9 UDP/TLS/RTP/SAVPF 96',
    'a=rtpmap:111 opus/48000/2',
    'a=ssrc:1234 cname:test',
    'a=mid:1',
    'a=sctp-port:5001',
    'a=image:data:image/png;base64,AAAA',
    'a=unknown:unexpected',
    '\r\n',
    candidate.repeat(15),
  ])('отклоняет лишние поля и превышения ограничений №%#', suffix => {
    expect(isDescription({ ...offer, sdp: offer.sdp + suffix })).toBe(false)
  })
})
