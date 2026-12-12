import { it, expect } from 'vitest'
import { validNotice } from '../../web/client/notice'
import type { Entry, Notice } from '../../web/shared/protocol'

const scene = 'A'.repeat(22)
const key = 'z'.repeat(43)
const pending = { id: scene, phrase: 'Маяк 2734' }
const owner = ['create', 'owner']
const phone = ['join', 'resume']
const peers = [...phone, 'viewer']
const all: Entry['type'][] = ['create', 'owner', 'viewer', 'join', 'resume', 'retire']
const sdp = 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
const cases: { message: Notice; roles: string[] }[] = [
  { message: { type: 'error', code: 'revoked' }, roles: all },
  { message: { type: 'pulse' }, roles: all },
  { message: { type: 'created', scene, ownerKey: key, viewerKey: 'y'.repeat(43) }, roles: ['create'] },
  { message: { type: 'invite', ttl: 90000, key }, roles: owner },
  { message: { type: 'rotated', viewerKey: key }, roles: owner },
  { message: { type: 'state', character: 'cat', bound: true, connected: false, failed: false,
      phone: false, viewer: true, resumable: false, hasLink: true, pendingPhone: pending, pendingViewer: null },
    roles: owner },
  { message: { type: 'pending', phrase: pending.phrase }, roles: ['join', 'viewer'] },
  { message: { type: 'approved', recovery: key }, roles: phone },
  { message: { type: 'approved' }, roles: ['viewer'] },
  { message: { type: 'withdrawn' }, roles: phone },
  { message: { type: 'pair', session: null, character: 'potato' }, roles: peers },
  { message: { type: 'pair', session: scene, character: 'panda' }, roles: peers },
  { message: { type: 'lease', session: scene, nonce: 1 }, roles: peers },
  { message: { type: 'signal', session: scene, description: { type: 'offer', sdp } }, roles: ['viewer'] },
  { message: { type: 'signal', session: scene, description: { type: 'answer', sdp } }, roles: phone },
]

it.each(cases)('проверяет формат и получателя события $message.type', ({ message, roles }) => {
  for (const role of all) {
    expect(validNotice(role, message)).toBe(roles.includes(role))
    expect(validNotice(role, { ...message, extra: true })).toBe(false)
  }
})

it('отбрасывает повреждённые или неуместные данные до изменения интерфейса', () => {
  for (const message of [null, 1, [], { type: 'error', code: 'anything' },
    { type: 'pair', session: scene, character: 'custom' }, { type: 'lease', session: scene, nonce: -1 },
    { type: 'pending', phrase: key }, { type: 'invite', key, ttl: 90001 },
    { type: 'signal', session: scene, description: { type: 'answer', sdp: sdp + 'm=video 9 RTP\r\n' } }]) {
    expect(all.some(role => validNotice(role, message))).toBe(false)
  }
})
