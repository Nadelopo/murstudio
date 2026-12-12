import { isCharacter } from '../../src/core/characters'
import { idPattern, secretPattern, type Request } from '../shared/protocol'
import { isDescription } from './signaling'

function valid(value: unknown, format: RegExp) {
  return typeof value === 'string' && format.test(value)
}

function isRequest(input: unknown): input is Request {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const obj = input as Record<string, unknown>
  const count = Object.keys(obj).length
  const peer = obj.role === 'viewer' || obj.role === 'phone'
  const session = valid(obj.session, idPattern)
  switch (obj.type) {
    case 'create':
    case 'set':
      return count === 2 && isCharacter(obj.character)
    case 'owner':
    case 'viewer':
    case 'join':
    case 'retire':
    case 'resume':
      return valid(obj.scene, idPattern) && valid(obj.key, secretPattern) &&
        (obj.type === 'viewer' ? count === 4 && valid(obj.binding, secretPattern) : count === 3)
    case 'invite':
    case 'rotate':
    case 'delete':
    case 'stop':
    case 'retry':
      return count === 1
    case 'decide':
      return count === 4 && peer && valid(obj.id, idPattern) && typeof obj.accept === 'boolean'
    case 'revoke':
      return count === 2 && peer
    case 'lease':
      return count === 3 && session && Number.isSafeInteger(obj.nonce) && Number(obj.nonce) >= 0
    case 'status':
      return count === 3 && session && typeof obj.connected === 'boolean'
    case 'signal':
      return count === 3 && session && isDescription(obj.description)
    default:
      return false
  }
}

export function parseRequest(json: string): Request | null {
  try {
    const data: unknown = JSON.parse(json)
    if (isRequest(data)) return data
  } catch {
    // Не записываем в журнал даже фрагмент неверного сообщения.
  }
  return null
}
