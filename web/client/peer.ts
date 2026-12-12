import type { CharacterId } from '../../src/core/characters'
import { pingMs, type CameraStatus, type Notice, type Peer, type Problem, type SourceState } from '../shared/protocol'
import { Lease } from './lease'
import { studioPreview } from './studioPreview'
import { createRtc } from './rtc'
import { connect, type Socket } from './socket'
import { storeRecovery, type Keys } from './keys'

type Login = ({ type: 'viewer'; binding: string } | { type: 'join' | 'resume' }) & Keys
export type Phase = 'connecting' | 'pending' | 'waiting' | 'pairing' | 'live' | 'lost' | 'finished'
type Events = {
  previewReady?(session: string | null): void
  previewReceive?(data: string): void
  previewFailed?(): void
  previewFragments?(ready: boolean): void
  approved?(): void
  revoked?(): void
  camera?(): CameraStatus
  access?(token: string): void
  source?(state: SourceState): void
  change(phase: Phase, message?: string): void
  character(id: CharacterId): void
  withdrawn?(): void
  ready(session: string): void
  receive(data: string): void
  binary?(data: ArrayBuffer): void
  fragments?(ready: boolean): void
  clear(): void
}

const explain: Record<Problem, string> = {
  replaced: 'Доступ передан другой вкладке.',
  busy: 'К сцене уже подключено устройство. Проверьте подключение в панели.',
  invalid: 'Не удалось согласовать соединение. Повторите подключение из панели.',
  denied: 'Доступ не подтверждён. Запросите новый QR в панели.',
  revoked: 'Доступ отозван. Для подключения нужен новый QR.',
  expired: 'Этот QR или сеанс уже недействителен. Получите новый QR в панели.',
  stopped: 'Сеанс завершён. Для нового подключения отсканируйте другой QR.',
  unavailable: 'Сервис временно недоступен. Проверьте сеть и повторите.',
  capacity: 'Слишком много подключений. Повторите позже.',
  offline: 'Связь потеряна. Проверьте сеть и подключитесь снова.',
}

export function endpoint(initial: Login, events: Events) {
  const role: Peer = initial.type === 'viewer' ? 'viewer' : 'phone'
  let login = initial
  let socket: Socket | undefined
  let rtc: ReturnType<typeof createRtc> | undefined
  let lease: Lease | undefined
  let renew: number | undefined
  let expiry: number | undefined
  let retryTimer: number | undefined
  let attempts = 0
  let session = ''
  let channelOpen = false
  let live = false
  let finished = false
  let pending = false
  let stopping: Keys | undefined
  let cancelUntil = 0
  const preview = role === 'phone' && events.previewReady ? studioPreview('phone', command => socket?.send(command), {
    ready: id => events.previewReady?.(id),
    receive: data => events.previewReceive?.(data),
    failed: () => events.previewFailed?.(),
    fragments: ready => events.previewFragments?.(ready),
  }) : undefined

  function retire() {
    disconnect()
    if (!stopping || performance.now() >= cancelUntil) return
    events.change('finished', 'На телефоне всё остановлено. После обрыва право возврата истечёт в течение двух минут. Его можно отозвать в панели.')
    socket = connect({ ...stopping, type: 'retire' }, () => {}, code => {
      if (code === 'offline' || code === 'unavailable') {
        retryTimer = window.setTimeout(retire, 4000)
      } else {
        stopping = undefined
        events.change('finished', code === 'stopped' ? explain.stopped :
          'Камера выключена. Прежний ключ не действует. Проверьте подключение в панели.')
      }
    })
  }

  function clearPair() {
    clearInterval(renew)
    clearTimeout(expiry)
    live = false
    channelOpen = false
    session = ''
    lease = undefined
    rtc?.close()
    rtc = undefined
    events.clear()
  }

  function disconnect() {
    clearTimeout(retryTimer)
    preview?.reset()
    socket?.close()
    socket = undefined
    events.access?.('')
    if (role === 'phone') events.revoked?.()
    clearPair()
  }

  function lost(code: Problem) {
    disconnect()
    if (code === 'revoked' && role === 'viewer') events.revoked?.()
    if (finished) {
      if (stopping && !['stopped', 'revoked'].includes(code)) retire()
      else {
        stopping = undefined
        events.change('finished', explain.stopped)
      }
      return
    }
    const resume = login.type !== 'join' && (code === 'busy' || code === 'offline' || code === 'unavailable')
    const retryJoin = login.type === 'join' && !pending && code === 'offline'
    if (resume || retryJoin) {
      events.change('lost', explain[code])
      if (resume && (role === 'viewer' || attempts < 3)) {
        const delay = Math.min(8000, 900 * 2 ** attempts++)
        retryTimer = window.setTimeout(start, delay)
      }
      return
    }
    finished = true
    if (role === 'phone') storeRecovery(null)
    events.change('finished', code === 'offline' ? explain.expired : explain[code])
  }

  function authorized() {
    return !!lease?.active(performance.now())
  }

  function ready() {
    if (live || !channelOpen || !authorized()) return
    live = true
    attempts = 0
    // Быстрое обновление OBS создаёт новую пару при работающей камере.
    const camera = role === 'phone' ? events.camera?.() : undefined
    if (!socket?.send({ type: 'status', session, connected: true, camera })) {
      lost('offline')
      return
    }
    events.ready(session)
    events.change('live')
  }

  function heartbeat() {
    const nonce = lease?.request(performance.now())
    if (nonce == null || !socket?.send({ type: 'lease', session, nonce })) lost('offline')
  }

  function watchExpiry() {
    clearTimeout(expiry)
    const remaining = lease?.remaining(performance.now())
    if (remaining === undefined) return
    if (remaining <= 0) lost('offline')
    else expiry = window.setTimeout(watchExpiry, Math.ceil(remaining))
  }

  function failed(reason: string) {
    socket?.send({ type: 'status', session, connected: false })
    rtc?.close()
    rtc = undefined
    channelOpen = false
    live = false
    events.clear()
    events.change('lost', reason)
  }

  function pair(id: string) {
    clearPair()
    if (!id) {
      events.change('waiting')
      return
    }
    session = id
    events.change('pairing')
    lease = new Lease(performance.now())
    renew = window.setInterval(heartbeat, pingMs)
    heartbeat()
    watchExpiry()
    if (!lease) return
    try {
      rtc = createRtc(role, {
        signal(description) {
          if (!socket?.send({ type: 'signal', session, description })) lost('offline')
        },
        failed,
        opened() {
          channelOpen = true
          ready()
        },
        receive(data) {
          if (live && authorized()) events.receive(data)
        },
        binary: events.binary ? data => {
          if (live && authorized()) events.binary?.(data)
        } : undefined,
        fragments(ready) {
          if (live && authorized()) {
            events.fragments?.(ready)
          }
        },
      })
    } catch {
      failed('В этом браузере нет WebRTC. Попробуйте обновить браузер или OBS.')
    }
  }

  function update(message: Notice) {
    if (finished) return
    switch (message.type) {
      case 'preview':
      case 'previewSignal':
        preview?.notice(message)
        break
      case 'access':
        events.access?.(message.token)
        break
      case 'source':
        if (message.source !== 'phone' && session) {
          clearPair()
        }
        events.source?.(message)
        break
      case 'withdrawn':
        clearPair()
        events.withdrawn?.()
        events.change('waiting')
        break
      case 'pending':
        pending = true
        events.change('pending', message.phrase)
        break
      case 'approved':
        pending = false
        if (message.recovery && role === 'phone') {
          login = { type: 'resume', scene: login.scene, key: message.recovery }
          storeRecovery({ scene: login.scene, key: message.recovery })
          events.approved?.()
          if (preview) socket?.send({ type: 'previewEnable' })
        }
        break
      case 'pair':
        events.character(message.character)
        if (!message.session || message.session !== session) pair(message.session ?? '')
        break
      case 'signal':
        if (message.session === session) {
          rtc?.remote(message.description)
        }
        break
      case 'lease':
        if (message.session === session && lease?.accept(message.nonce, performance.now())) {
          watchExpiry()
          ready()
        }
        break
    }
  }

  function start() {
    if (finished) return
    disconnect()
    events.change('connecting')
    socket = connect(login, update, lost, preview?.confirmed)
  }

  return {
    start,
    close: disconnect,
    preview,
    retryPreview: preview?.retry,
    stop() {
      finished = true
      preview?.reset()
      clearTimeout(retryTimer)
      clearPair()
      if (role === 'phone') {
        storeRecovery(null)
        if (login.type === 'resume') {
          stopping = { scene: login.scene, key: login.key }
          cancelUntil = performance.now() + 120000
          if (socket?.send({ type: 'stop' })) {
            events.change('finished', 'Камера выключена. Завершаем сеанс…')
            retryTimer = window.setTimeout(retire, 2500)
          } else retire()
          return
        }
      }
      disconnect()
      events.change('finished', explain.stopped)
    },
    retry() {
      attempts = 0
      if (finished) return
      if (!session || !socket?.send({ type: 'retry' })) start()
    },
    camera(value: CameraStatus) {
      if (role !== 'phone' || !live || !authorized()) return

      if (!socket?.send({ type: 'status', session, connected: true, camera: value })) {
        lost('offline')
      }
    },
    send(text: string) {
      return !!(live && authorized() && rtc?.send(text))
    },
    openFragments() {
      if (live && authorized()) {
        rtc?.openFragments()
      }
    },
    writable() {
      return !!(live && authorized() && rtc?.writable())
    },
    sendFragments(packet: ArrayBuffer) {
      if (live && authorized()) {
        rtc?.sendFragments(packet)
      }
    },
  }
}
