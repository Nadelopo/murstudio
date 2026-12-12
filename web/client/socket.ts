import type { Entry, Notice, Problem, Request } from '../shared/protocol'
import { validNotice } from './notice'

export type Socket = {
  send(command: Request): boolean
  close(): void
}

export function connect(entry: Entry, notice: (message: Notice) => void, lost: (code: Problem) => void): Socket {
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/signal')
  let done = false
  let reason: Problem = 'offline'
  let timeout = window.setTimeout(disconnected, 9000)

  function disconnected() {
    if (done) return
    close()
    lost(reason)
  }

  function send(command: Request) {
    if (done || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 64 * 1024) return false
    ws.send(JSON.stringify(command))
    return true
  }

  function close() {
    done = true
    clearTimeout(timeout)
    window.removeEventListener('offline', disconnected)
    ws.close()
  }

  window.addEventListener('offline', disconnected)
  ws.onopen = () => {
    if (!done) send(entry)
  }
  ws.onmessage = event => {
    if (done) return

    clearTimeout(timeout)
    timeout = window.setTimeout(disconnected, 10000)
    let message: Notice
    try {
      if (typeof event.data !== 'string' || event.data.length > 24 * 1024) throw new Error()
      message = JSON.parse(event.data)
      if (!validNotice(entry.type, message)) throw new Error()
    } catch {
      reason = 'invalid'
      disconnected()
      return
    }

    if (message.type === 'pulse') return
    if (message.type === 'error') {
      reason = message.code
      // При ошибке действия владелец сохраняет соединение и может повторить запрос.
      if ((entry.type !== 'owner' && entry.type !== 'create') ||
          !['expired', 'unavailable', 'busy'].includes(reason)) {
        disconnected()
        return
      }
    }
    reason = 'offline'
    notice(message)
  }
  ws.onerror = disconnected
  ws.onclose = disconnected
  return { send, close }
}
