import { leaseMs, type Notice, type PreviewAction } from '../shared/protocol'
import { createRtc } from './rtc'

type Events = {
  ready(session: string | null): void
  receive(data: string): void
  binary?(data: ArrayBuffer): void
  fragments?(ready: boolean): void
  failed(): void
}

// Отдельная пара телефон ↔ панель. Служебные команды подтверждают права,
// а параметры камеры, позы и вырезы остаются на прямых каналах.
export function studioPreview(role: 'phone' | 'owner', request: (message: PreviewAction) => void, events: Events) {
  let rtc: ReturnType<typeof createRtc> | undefined
  let session = ''
  let deadline = 0
  let timeout: number | undefined
  let expired = false

  function valid() {
    return !!session && performance.now() < deadline
  }

  function reset() {
    clearTimeout(timeout)
    rtc?.close()
    rtc = undefined
    session = ''
    expired = false
    events.ready(null)
  }

  function fail() {
    reset()
    events.failed()
  }

  function renew() {
    clearTimeout(timeout)
    if (!session) return
    const left = deadline - performance.now()
    if (left <= 0) {
      fail()
      expired = true
    } else timeout = window.setTimeout(renew, Math.ceil(left))
  }

  function retry() {
    expired = false
    request({ type: 'previewRetry' })
  }

  function notice(message: Notice) {
    if (message.type === 'previewSignal' && message.session === session) {
      void rtc?.remote(message.description)
    }
    if (message.type !== 'preview') return

    reset()
    if (!message.session) return
    session = message.session
    renew()
    if (!session) return
    try {
      rtc = createRtc(role === 'phone' ? 'phone' : 'viewer', {
        signal(description) { if (valid()) request({ type: 'previewSignal', session, description }) },
        opened() { if (valid()) events.ready(session) },
        receive(data) { if (valid()) events.receive(data) },
        binary: events.binary ? data => { if (valid()) events.binary?.(data) } : undefined,
        fragments(ready) { if (valid()) events.fragments?.(ready) },
        failed: fail,
      })
    } catch {
      fail()
    }
  }

  return {
    notice, reset, retry,
    confirmed(started: number) {
      // В фоновой вкладке таймер истечения мог ещё не сработать.
      if (session && performance.now() >= deadline) {
        fail()
        expired = true
      }
      deadline = started + leaseMs
      if (expired && performance.now() < deadline) retry()
      renew()
    },
    send(text: string) { return valid() && !!rtc?.send(text) },
    openFragments() { if (valid()) rtc?.openFragments() },
    writable() { return valid() && !!rtc?.writable() },
    sendFragments(packet: ArrayBuffer) { if (valid()) rtc?.sendFragments(packet) },
  }
}
