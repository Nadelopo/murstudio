import type { Description, Peer } from '../shared/protocol'

type Events = {
  signal(value: Description): void
  opened(): void
  receive(data: string): void
  failed(reason: string): void
}

const label = 'mur-v1'
const noRoute = 'Нет прямой связи с OBS. Проверьте общую сеть Wi-Fi и повторите.'
const noSupport = 'Этот браузер не смог открыть канал WebRTC. Проверьте поддержку WebRTC на обоих устройствах.'

// Отдельный экземпляр на каждую пару. В сеть уходят только описания
// единственного канала данных с уже собранными адресами локальной сети.
export function createRtc(role: Peer, events: Events) {
  const rtc = new RTCPeerConnection({ iceServers: [] })
  let channel: RTCDataChannel | undefined
  let closed = false
  let active = false
  let sent = false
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

  function attach(data: RTCDataChannel) {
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
  rtc.onconnectionstatechange = () => {
    if (['failed', 'closed', 'disconnected'].includes(rtc.connectionState)) fail(noRoute)
  }
  rtc.oniceconnectionstatechange = () => {
    if (['failed', 'closed', 'disconnected'].includes(rtc.iceConnectionState)) fail(noRoute)
  }
  rtc.ontrack = () => fail(noSupport)
  if (role === 'phone') {
    attach(rtc.createDataChannel(label))
    void local().catch(() => fail(noSupport))
  } else {
    rtc.ondatachannel = event => attach(event.channel)
  }

  function close() {
    if (closed) return
    closed = true
    active = false
    clearTimeout(timeout)
    channel?.close()
    rtc.close()
  }

  return {
    close,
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
