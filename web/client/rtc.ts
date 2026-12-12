import type { Description, Peer } from '../shared/protocol'
import { maxPacket } from '../shared/fragments'

type Events = {
  signal(value: Description): void
  opened(): void
  receive(data: string): void
  binary?(data: ArrayBuffer): void
  fragments?(ready: boolean): void
  failed(reason: string): void
}

const label = 'mur-v1'
const webpLabel = 'mur-webp-v1'
const noRoute = 'Нет прямой связи с OBS. Проверьте общую сеть Wi-Fi и повторите.'
const noSupport = 'Этот браузер не смог открыть канал WebRTC. Проверьте поддержку WebRTC на обоих устройствах.'

// Одна секция m=application. Дорожки, STUN и TURN здесь не нужны.
export function createRtc(role: Peer, events: Events) {
  const rtc = new RTCPeerConnection({ iceServers: [] })
  let channel: RTCDataChannel | undefined
  let binary: RTCDataChannel | undefined
  let closed = false
  let active = false
  let sent = false
  let disconnected: number | undefined
  const timeout = window.setTimeout(() => fail(noRoute), 12500)

  function fail(message: string) {
    if (closed) return
    close()
    events.failed(message)
  }

  function publish() {
    if (closed || sent || rtc.iceGatheringState !== 'complete') return
    const description = rtc.localDescription
    if (!description || (description.type !== 'offer' && description.type !== 'answer')) return
    if (!description.sdp.includes('a=candidate:')) {
      fail(noRoute)
      return
    }
    sent = true
    events.signal({ type: description.type, sdp: description.sdp })
  }

  async function local() {
    const description = role === 'phone' ? await rtc.createOffer() : await rtc.createAnswer()
    if (closed) return
    await rtc.setLocalDescription(description)
    publish()
  }

  function attachBinary(data: RTCDataChannel) {
    if (closed || binary || data.ordered || data.maxRetransmits !== 0) {
      data.close()
      return
    }

    binary = data
    data.binaryType = 'arraybuffer'
    data.onmessage = event => {
      if (closed || !active || role !== 'viewer' || binary !== data) return
      if (event.data instanceof ArrayBuffer && event.data.byteLength <= maxPacket) {
        events.binary?.(event.data)
      }
    }
    data.onopen = () => {
      if (!closed && binary === data) {
        events.fragments?.(true)
      }
    }
    data.onclose = data.onerror = () => {
      if (closed || binary !== data) return

      binary = undefined
      events.fragments?.(false)
      data.close()
    }
    if (data.readyState === 'open') {
      events.fragments?.(true)
    }
  }

  function attach(data: RTCDataChannel) {
    if (role === 'viewer' && events.binary && data.label === webpLabel && active) {
      attachBinary(data)
      return
    }
    if (closed || channel || data.label !== label) {
      data.close()
      return
    }
    channel = data
    data.onmessage = event => {
      if (closed || !active) return
      if (typeof event.data !== 'string' || event.data.length > 1024) {
        fail('Получены неверные данные. Подключитесь снова.')
        return
      }
      events.receive(event.data)
    }
    data.onclose = data.onerror = () => fail(noRoute)
    function ready() {
      if (closed || active) return
      clearTimeout(timeout)
      active = true
      events.opened()
    }
    data.onopen = ready
    if (data.readyState === 'open') ready()
  }

  rtc.onicegatheringstatechange = publish
  function checkRoute() {
    if (closed) return
    const states = [rtc.connectionState, rtc.iceConnectionState]
    if (states.includes('failed') || states.includes('closed')) return fail(noRoute)
    if (states.includes('disconnected')) {
      // Кратковременная смена маршрута не закрывает канал. Просроченные
      // движения по-прежнему отбрасываются приёмником через 300 мс.
      disconnected ??= window.setTimeout(() => fail(noRoute), 2500)
    } else {
      clearTimeout(disconnected)
      disconnected = undefined
    }
  }
  rtc.onconnectionstatechange = checkRoute
  rtc.oniceconnectionstatechange = checkRoute
  rtc.ontrack = () => fail(noSupport)
  if (role === 'phone') {
    attach(rtc.createDataChannel(label))
    local().catch(() => fail(noSupport))
  } else {
    rtc.ondatachannel = event => attach(event.channel)
  }

  function close() {
    if (closed) return
    closed = true
    clearTimeout(disconnected)
    active = false
    clearTimeout(timeout)
    binary?.close()
    channel?.close()
    rtc.close()
  }

  function writable() {
    return role === 'phone' && !closed && active && binary?.readyState === 'open' && binary.bufferedAmount === 0
  }

  return {
    close,
    writable,
    openFragments() {
      if (closed || !active || role !== 'phone') return

      if (binary) {
        if (binary.readyState === 'open') {
          events.fragments?.(true)
        }
        return
      }
      try {
        attachBinary(rtc.createDataChannel(webpLabel, { ordered: false, maxRetransmits: 0 }))
      } catch {
        events.fragments?.(false)
      }
    },
    sendFragments(packet: ArrayBuffer) {
      if (!writable() || !binary || packet.byteLength > maxPacket) return
      try {
        binary.send(packet)
      } catch {
        binary.close()
      }
    },
    send(text: string) {
      if (closed || !active || channel?.readyState !== 'open' || channel.bufferedAmount > 8192) return false
      try {
        channel.send(text)
        return true
      } catch {
        fail(noRoute)
        return false
      }
    },
    async remote(description: Description) {
      if (closed) return
      try {
        if (description.type !== (role === 'phone' ? 'answer' : 'offer') ||
            /^m=(?!application )/m.test(description.sdp)) {
          fail(noSupport)
          return
        }
        await rtc.setRemoteDescription(description)
        if (!closed && role === 'viewer') await local()
      } catch {
        fail(noSupport)
      }
    },
  }
}
