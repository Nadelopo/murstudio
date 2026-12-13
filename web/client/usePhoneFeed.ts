import { onScopeDispose, ref } from 'vue'
import type { FaceMeasurement, FacePose } from '../../src/core/face'
import { lifetime } from '../../src/core/frames'
import type { FragmentLayout } from '../../src/scene/cutout'
import { FaceTiles } from '../../src/scene/fragments'
import { packFragments } from '../shared/fragments'
import { MotionSender, type TrackingLoss } from '../shared/motion'
import { cameraMessage } from '../shared/phoneControls'
import { encodeWebP, supportsWebP } from './codec'

type Port = {
  send(text: string): boolean
  openFragments(): void
  writable(): boolean
  sendFragments(packet: ArrayBuffer): void
}

// Каждый адресат получает своё согласование WebP и свой номер кадра.
// Потеря одной пары не меняет сессию второй.
function target(port: () => Port | undefined) {
  const ready = ref(false)
  const unsupported = ref(false)
  let session = ''
  let generation: number | undefined
  let sender: MotionSender | undefined
  let remote: boolean | undefined
  let local = false
  let opening = false
  let revision = 0
  let since = 0
  let pendingHide: string | null = null
  let timeout: ReturnType<typeof setTimeout> | undefined

  function invalidate() {
    clearTimeout(timeout)
    pendingHide = null
    revision++
    since = performance.now()
    ready.value = false
    unsupported.value = false
    opening = false
    local = false
  }

  function connect() {
    if (!local || !remote || opening || !sender) return
    opening = true
    port()?.openFragments()
  }

  function flushHide() {
    if (pendingHide && port()?.send(pendingHide)) pendingHide = null
  }

  function configure(next: number | undefined, allowed: boolean) {
    invalidate()
    if (generation !== next) remote = undefined
    generation = next
    if (!allowed || !generation || !sender) return

    const current = revision
    timeout = setTimeout(() => { unsupported.value = true }, 6000)
    void supportsWebP().then(ok => {
      if (current !== revision) return
      local = ok
      unsupported.value = !local || remote === false
      connect()
    })
  }

  function close() {
    invalidate()
    sender = undefined
    session = ''
    remote = undefined
    generation = undefined
  }

  return {
    ready, unsupported, close, configure,
    start(id: string) {
      close()
      session = id
      sender = new MotionSender(id, text => port()?.send(text) ?? false)
    },
    channel(open: boolean) {
      if (!generation || !opening || !local || !remote) return
      clearTimeout(timeout)
      ready.value = open
      unsupported.value = !open
      if (!open) opening = false
    },
    ping(text: string) {
      const ping = sender?.receive(text)
      if (!ping) return false
      flushHide()
      if (generation && ping.generation === generation && ping.webp !== undefined) {
        remote = ping.webp
        if (!remote) {
          opening = ready.value = false
          unsupported.value = true
        } else {
          connect()
        }
      }
      return true
    },
    layout(value: FragmentLayout) {
      if (!session || !generation) return false
      const text = cameraMessage(session, generation, { kind: 'layout', value })
      return !!text && !!port()?.send(text)
    },
    hideFace() {
      configure(generation, false)
      if (!session || !generation) return
      pendingHide = cameraMessage(session, generation, { kind: 'hideFace' })
      flushHide()
    },
    lost(reason?: TrackingLoss) {
      since = performance.now()
      sender?.lost(reason)
    },
    wink() { return sender?.wink() ?? false },
    pose(value: FacePose, capturedAt: number) {
      if (!sender || capturedAt <= since) return
      flushHide()
      if (pendingHide) return
      const stamp = sender.pose(value, capturedAt, generation)
      if (!stamp || !ready.value || !port()?.writable()) return

      const current = revision
      return (bytes: ArrayBuffer) => {
        if (current !== revision || !ready.value || !port()?.writable() || capturedAt <= since) return
        const packet = packFragments(stamp, bytes)
        if (packet) port()?.sendFragments(packet)
        else unsupported.value = true
      }
    },
  }
}

export function usePhoneFeed(studioPort: () => Port | undefined, obsPort: () => Port | undefined) {
  const studio = target(studioPort)
  const obs = target(obsPort)
  const tiles = new FaceTiles()
  const encodingError = ref(false)
  let revision = 0
  let encoding = false
  let pending = 0

  function cancelEncoding() {
    revision++
    encoding = false
    tiles.clear()
  }

  function hideFace() {
    cancelEncoding()
    encodingError.value = false
    studio.hideFace()
    obs.hideFace()
  }

  function lost(reason?: TrackingLoss) {
    cancelEncoding()
    studio.lost(reason)
    obs.lost(reason)
  }

  async function encode(capturedAt: number, targets: Array<((bytes: ArrayBuffer) => void) | undefined>) {
    const current = revision
    encoding = true
    pending++
    const timeout = setTimeout(() => {
      if (current === revision) encodingError.value = true
    }, 2000)
    try {
      const blob = await encodeWebP(tiles.canvas)
      if (current !== revision || document.hidden) return
      if (blob?.type !== 'image/webp') {
        encodingError.value = true
        return
      }

      const bytes = await blob.arrayBuffer()
      if (current !== revision || document.hidden || performance.now() - capturedAt >= lifetime) return
      encodingError.value = false
      for (const deliver of targets) deliver?.(bytes)
    } catch {
      if (current === revision) encodingError.value = true
    } finally {
      clearTimeout(timeout)
      pending--
      if (current === revision) encoding = false
    }
  }

  function frame(pose: FacePose, capturedAt: number, mirror: boolean, face?: FaceMeasurement, image?: ImageBitmap) {
    if (document.hidden) return

    const toPanel = studio.pose(pose, capturedAt)
    const toObs = obs.pose(pose, capturedAt)
    if ((!toPanel && !toObs) || !face || !image || encoding || pending >= 2) return

    // ImageBitmap действует до конца callback. Забираем только три области,
    // один раз кодируем их и добавляем заголовок каждого получателя отдельно.
    tiles.draw(image, face.crops, mirror)
    void encode(capturedAt, [toPanel, toObs])
    tiles.clear()
  }

  onScopeDispose(() => {
    lost()
    obs.close()
    studio.close()
  })

  return { studio, obs, frame, lost, hideFace, encodingError }
}
