import { createHash, randomBytes } from 'node:crypto'
import { validNotice } from '../web/client/notice'
import { idPattern, type Notice, type Request } from '../web/shared/protocol'
import { parseRequest } from '../web/server/request'
import type { Client, PhoneLink, Scenes } from '../web/server/scenes'

type Packet = {
  room: string
  host: string
  open: string | null
  session: string | null
  messages: Notice[]
  close: boolean
}

type Reply = {
  state: 'waiting' | 'join' | 'resume' | 'away' | 'stopped' | 'closed'
  session: string | null
  fresh: boolean
  messages: Request[]
}

export type Exchange = (packet: Packet) => Promise<unknown>

function phoneCommand(message: unknown) {
  const parsed = parseRequest(JSON.stringify(message))
  if (!parsed) return false
  switch (parsed.type) {
    case 'previewSignal':
    case 'signal':
      return parsed.description.type === 'offer'
    case 'previewEnable':
    case 'previewRetry':
    case 'retry':
    case 'lease':
    case 'status':
      return true
    default:
      return false
  }
}

function validReply(data: unknown): data is Reply {
  if (!data || typeof data !== 'object' || Object.keys(data).length !== 4) return false
  const { state, session, fresh, messages } = data as Reply
  if (!Array.isArray(messages) || messages.length > 32 || typeof fresh !== 'boolean') return false
  if (state === 'join' || state === 'resume') {
    return typeof session === 'string' && idPattern.test(session) && messages.every(phoneCommand)
  }
  return ['waiting', 'away', 'stopped', 'closed'].includes(state) &&
    session === null && !fresh && !messages.length
}

// Такой ответ возможен, когда ни одна попытка условной записи не прошла.
// Повтор с исходными командами безопасен только при явном отказе записи.
function writeConflict(reply: unknown) {
  if (!reply || typeof reply !== 'object' || Object.keys(reply).length !== 2) return false
  const { closed, messages } = reply as { closed?: unknown; messages?: unknown }
  return closed === true && Array.isArray(messages) && messages.length === 1 &&
    messages[0]?.type === 'error' && messages[0].code === 'unavailable' && Object.keys(messages[0]).length === 2
}

// ПК инициирует все запросы. Удалённая сторона представляет только телефон,
// ключи локальной сцены и право восстановления существуют только в процессе ПК.
export function hostedPhones(scenes: Scenes, post: Exchange): PhoneLink {
  return (scene, localKey, ready, ended) => {
    const room = randomBytes(16).toString('base64url')
    const host = randomBytes(32).toString('base64url')
    const ticket = randomBytes(32).toString('base64url')
    let open: string | null = createHash('sha256').update(ticket).digest('hex')
    let recovery = ''
    let session: string | null = null
    let client: Client | undefined
    const queue: Notice[] = []
    let closed = false
    let pending: Promise<void> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined

    async function close() {
      if (closed) return
      closed = true
      clearTimeout(timer)
      queue.length = 0
      if (pending) await pending
      // Закрытие не должно обогнать регистрацию при быстрой отмене QR.
      await post({ room, host, session, open: null, messages: [], close: true }).catch(() => {})
    }

    function startClient(kind: 'join' | 'resume') {
      let interrupted = false
      const current: Client = {
        send(notice) {
          if (closed || client !== current || notice.type === 'previewPulse') return
          if (notice.type === 'approved' && notice.recovery) {
            recovery = notice.recovery
            queue.push({ type: 'approved', recovery: 'local' })
          } else if (validNotice('join', notice) &&
              (notice.type !== 'source' || notice.source === 'phone')) {
            if (notice.type === 'error' && notice.code === 'offline' && recovery) {
              interrupted = true
              queue.length = 0
            }
            queue.push(notice)
          }
          if (queue.length > 32) {
            queueMicrotask(() => ended(true))
          } else if (!pending) {
            clearTimeout(timer)
            timer = setTimeout(poll, 0)
          }
        },
        close() {
          if (closed || client !== current) return
          if (interrupted) {
            // Локальный lease уже истёк. Уведомляем сайт об обрыве, оставляя
            // прежней вкладке стандартные две минуты для восстановления.
            client = undefined
          } else {
            queueMicrotask(() => ended(false))
          }
        },
      }
      client = current
      scenes.receive(current, { type: kind, scene, key: kind === 'join' ? localKey : recovery })
    }

    function processReply(reply: Reply) {
      if (reply.state === 'closed' || reply.state === 'stopped') {
        ended(false)
        return
      }
      if (open) {
        if (reply.state !== 'waiting') throw new Error('Регистрация')
        open = null
        ready(room, ticket)
      }
      if (session !== reply.session) {
        if (client) scenes.disconnect(client)
        if (closed) return
        client = undefined
        session = reply.session
        queue.length = 0
        if (reply.state === 'join' || reply.state === 'resume') {
          if ((reply.state === 'resume') !== !!recovery) throw new Error('Сеанс')
          startClient(reply.state)
        }
      }
      for (const command of reply.messages) {
        if (!client || closed) return
        scenes.receive(client, command)
      }
      if (client && !closed && reply.fresh && recovery) {
        scenes.receive(client, { type: 'previewPulse', nonce: 1 })
      }
    }

    function poll() {
      if (closed || pending) return
      const start = performance.now()
      pending = exchange().finally(() => {
        pending = undefined
        if (closed) return
        // Во время передачи время в пути входит в интервал опроса.
        const delay = session ? Math.max(0, 340 - (performance.now() - start)) : 650
        timer = setTimeout(poll, queue.length ? 0 : delay)
      })
    }

    async function exchange() {
      try {
        const packet = { room, host, session, open, messages: queue.splice(0), close: false }
        let reply: unknown
        try {
          reply = await post(packet)
        } catch (reason) {
          // Подтверждение с прежним nonce не продлевает срок повторно.
          // При потере ответа не повторяем регистрацию, действия и SDP.
          if (closed || open || packet.messages.some(message => message.type !== 'lease')) throw reason
          reply = await post(packet)
        }
        if (!closed && !open && writeConflict(reply)) {
          await new Promise(resolve => setTimeout(resolve, 50 + Math.random() * 50))
          if (closed) return
          reply = await post(packet)
        }
        if (closed) return
        if (!validReply(reply)) throw new Error('Отказ регистрации или разрыв связи')
        processReply(reply)
      } catch {
        if (!closed) ended(true)
      }
    }

    queueMicrotask(poll)
    return close
  }
}
