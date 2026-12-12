import { leaseMs, pingMs, type Entry, type Notice, type Problem, type Request } from '../shared/protocol'
import { validNotice } from './notice'

export type Socket = {
  send(command: Request): boolean
  close(): void
}

export function connect(entry: Entry, notice: (message: Notice) => void, lost: (code: Problem) => void,
  confirmed?: (started: number) => void): Socket {
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/signal')
  let done = false
  let reason: Problem = 'offline'
  let timeout = window.setTimeout(disconnected, 9000)
  let local = false
  let requested = false
  let interval: number | undefined
  let nonce = 0
  const pending = new Map<number, number>()

  function disconnected() {
    if (done) return
    close()
    lost(reason)
  }

  function write(command: Request) {
    if (done || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 64 * 1024) return false
    ws.send(JSON.stringify(command))
    return true
  }

  // Общий pulse приходит только раз в четыре секунды и не подтверждает
  // никаких прав. Время специального запроса измеряем на этой стороне.
  function pulse() {
    const now = performance.now()
    for (const [id, started] of pending) {
      if (now - started >= leaseMs) {
        pending.delete(id)
      }
    }

    const id = ++nonce
    pending.set(id, now)
    if (write({ type: 'previewPulse', nonce: id })) {
      return true
    }
    pending.delete(id)
    return false
  }

  function send(command: Request) {
    if (command.type !== 'previewEnable') {
      return write(command)
    }
    if (done || !confirmed || entry.type === 'viewer' || entry.type === 'retire') {
      return false
    }

    // У отдельного сайта нет события source. Даже при общем клиенте
    // он не получит неизвестные команды предпросмотра.
    requested = true
    if (!local || interval !== undefined) {
      return true
    }
    if (!pulse() || !write(command)) {
      return false
    }
    interval = window.setInterval(pulse, pingMs)
    return true
  }

  function close() {
    done = true
    clearTimeout(timeout)
    clearInterval(interval)
    pending.clear()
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
    if (message.type === 'previewPulse') {
      const started = pending.get(message.nonce)
      if (started === undefined) return

      for (const id of pending.keys()) {
        if (id <= message.nonce) {
          pending.delete(id)
        }
      }
      if (performance.now() - started < leaseMs) {
        confirmed?.(started)
      }
      return
    }
    if (message.type === 'source' && !local) {
      local = true
      if (requested) {
        send({ type: 'previewEnable' })
      }
    }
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
