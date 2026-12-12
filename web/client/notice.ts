import { isCharacter } from '../../src/core/characters'
import { type Entry, idPattern, inviteMs, isCameraStatus, type Notice, problems, secretPattern, sources } from '../shared/protocol'

function record(input: unknown): input is Record<string, unknown> {
  return !!input && typeof input === 'object' && !Array.isArray(input)
}

function matches(value: unknown, pattern: RegExp) {
  return typeof value === 'string' && pattern.test(value)
}

function phrase(value: unknown) {
  return matches(value, /^[А-ЯЁ][а-яё]{1,14} [1-9]\d{3}$/)
}

function pending(value: unknown) {
  return value === null || (record(value) && Object.keys(value).length === 2 &&
    matches(value.id, idPattern) && phrase(value.phrase))
}

// Даже ответ сервиса проверяем в контексте роли этого сокета. Ссылка
// вывода не принимает ни ключ управления, ни право восстановления телефона.
export function validNotice(entry: Entry['type'], data: unknown): data is Notice {
  if (!record(data)) return false
  const fields = Object.keys(data).length
  const owner = entry === 'create' || entry === 'owner'
  const phone = entry === 'join' || entry === 'resume'
  const peer = phone || entry === 'viewer'
  const preview = owner || phone

  switch (data.type) {
    case 'access':
      return fields === 2 && (owner || entry === 'viewer') && matches(data.token, secretPattern)
    case 'source':
      return fields === 4 && (owner || peer) && sources.some(source => data.source === source) &&
        Number.isSafeInteger(data.generation) && Number(data.generation) >= 0 &&
        (data.mode === 'voice' || data.mode === 'avatar' || data.mode === 'cutout')
    case 'pulse':
      return fields === 1
    case 'previewPulse':
      return fields === 2 && preview && Number.isSafeInteger(data.nonce) && Number(data.nonce) > 0
    case 'preview':
      return fields === 2 && preview && (data.session === null || matches(data.session, idPattern))
    case 'error':
      return fields === 2 && problems.some(code => data.code === code)
    case 'created':
      return fields === 4 && entry === 'create' && matches(data.scene, idPattern) &&
        matches(data.ownerKey, secretPattern) && matches(data.viewerKey, secretPattern)
    case 'invite':
      return owner && matches(data.key, secretPattern) && (fields === 3 && data.ttl === inviteMs ||
        fields === 4 && matches(data.room, idPattern) && Number.isInteger(data.ttl) &&
        Number(data.ttl) > 0 && Number(data.ttl) <= inviteMs)
    case 'activeInvite':
      return fields === 2 && entry === 'owner' && typeof data.ttl === 'number' &&
        Number.isInteger(data.ttl) && data.ttl > 0 && data.ttl <= inviteMs
    case 'rotated':
      return fields === 2 && owner && matches(data.viewerKey, secretPattern)
    case 'state':
      return (fields === 12 || (fields === 13 && isCameraStatus(data.camera))) &&
        owner && isCharacter(data.character) &&
        (data.hasLink ? matches(data.linkTag, /^[a-f0-9]{32}$/) : data.linkTag === null) &&
        pending(data.pendingPhone) && pending(data.pendingViewer) &&
        ['bound', 'hasLink', 'resumable', 'failed', 'viewer', 'phone', 'connected']
          .every(key => typeof data[key] === 'boolean')
    case 'pending':
      return fields === 2 && (entry === 'join' || entry === 'viewer') && phrase(data.phrase)
    case 'approved':
      return phone ? fields === 2 && matches(data.recovery, secretPattern) : fields === 1 && entry === 'viewer'
    case 'withdrawn':
      return fields === 1 && phone
    case 'pair':
      return fields === 3 && peer && (data.session === null || matches(data.session, idPattern)) &&
        isCharacter(data.character)
    case 'lease':
      return fields === 3 && peer && matches(data.session, idPattern) && Number.isSafeInteger(data.nonce) &&
        Number(data.nonce) >= 0
    case 'previewSignal':
    case 'signal': {
      const offer = data.description
      if (fields !== 3 || !(data.type === 'previewSignal' ? preview : peer) || !matches(data.session, idPattern) ||
          !record(offer) || Object.keys(offer).length !== 2 ||
          offer.type !== (phone ? 'answer' : 'offer') || typeof offer.sdp !== 'string' ||
          offer.sdp.length > 16 * 1024) return false
      const media = offer.sdp.split(/\r?\n/).filter(line => line.startsWith('m='))
      return media.length === 1 && /^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel$/.test(media[0])
    }
    default:
      return false
  }
}
