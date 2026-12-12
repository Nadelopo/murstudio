import { describe, it, expect } from 'vitest'
import { Attempts } from '../../web/server/limits'
import { parseRequest } from '../../web/server/request'

const scene = 'A'.repeat(22)
const key = 'b'.repeat(43)
const valid = [
  { type: 'create', character: 'cat' }, { type: 'set', character: 'frog' },
  { type: 'viewer', scene, key, binding: key }, { type: 'owner', scene, key },
  { type: 'join', scene, key }, { type: 'resume', scene, key },
  { type: 'retire', scene, key },
  { type: 'previewEnable' }, { type: 'previewRetry' }, { type: 'previewPulse', nonce: 1 },
  { type: 'previewEnable' }, { type: 'previewRetry' }, { type: 'previewPulse', nonce: 1 },
  { type: 'invite' }, { type: 'rotate' }, { type: 'retry' }, { type: 'delete' }, { type: 'stop' },
  { type: 'decide', role: 'viewer', id: scene, accept: true }, { type: 'revoke', role: 'phone' },
  { type: 'lease', session: scene, nonce: 0 }, { type: 'status', session: scene, connected: false },
  { type: 'status', session: scene, connected: true, camera: 'on' },
  { type: 'status', session: scene, connected: true, camera: 'off' },
  { type: 'status', session: scene, connected: true, camera: 'error' },
]

describe('Схема WSS', () => {
  it.each(valid)('разрешает только известные поля $type', command => {
    expect(parseRequest(JSON.stringify(command))).toEqual(command)
    expect(parseRequest(JSON.stringify({ ...command, extra: true }))).toBeNull()
  })
  it('отбрасывает медиа, некорректные данные и лишние команды', () => {
    expect(parseRequest('{')).toBeNull()
    for (const message of [null, [], 'create', { type: 'pose' }, { type: 'create', character: 'wolf' },
      { type: 'viewer', scene, key }, { type: 'viewer', scene, key, binding: [] },
      { type: 'owner', scene: 1, key }, { type: 'join', scene, key: 'secret' },
      { type: 'decide', role: 'owner', id: scene, accept: true },
      { type: 'lease', session: scene, nonce: -1 }, { type: 'lease', session: scene, nonce: 1.5 },
      { type: 'lease', session: 'old', nonce: 1 }, { type: 'signal', session: scene, description: 'video' },
      { type: 'previewPulse', nonce: 0 }, { type: 'previewPulse', nonce: 0.1 },
      { type: 'previewSignal', session: scene, description: 'video' },
      { type: 'previewRetry', key }, { type: 'previewEnable', scene },
      { type: 'previewPulse', nonce: 0 }, { type: 'previewPulse', nonce: 0.1 },
      { type: 'previewSignal', session: scene, description: 'video' },
      { type: 'previewRetry', key }, { type: 'previewEnable', scene },
      { type: 'status', session: scene, connected: true, camera: 'front' },
      { type: 'status', session: scene, connected: true, camera: { label: 'front' } },
      { type: 'status', session: scene, connected: false, camera: 'on' },
      { type: 'status', session: scene, connected: 1 }, { type: 'stop', image: 'data:' }]) {
      expect(parseRequest(JSON.stringify(message))).toBeNull()
    }
  })
  it('ограничивает попытки на адрес и освобождает истёкшие записи', () => {
    const attempts = new Attempts(2)
    expect(attempts.admit('first', 0)).toBe(true)
    expect(attempts.admit('first', 5)).toBe(true)
    expect(attempts.admit('first', 59999)).toBe(false)
    expect(attempts.admit('other', 59999)).toBe(true)
    expect(attempts.admit('first', 60000)).toBe(true)
  })
})
