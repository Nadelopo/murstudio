import { computed, onScopeDispose, ref } from 'vue'
import type { FaceMeasurement } from '../../src/core/face'
import { lifetime } from '../../src/core/frames'
import { FaceTiles } from '../../src/scene/fragments'
import { packFragments, type Stamp } from '../shared/fragments'
import { encodeWebP, supportsWebP } from './codec'
import type { endpoint } from './peer'

type Port = Pick<ReturnType<typeof endpoint>, 'openFragments' | 'writable' | 'sendFragments'>

export function useFaceShare(peer: () => Port | undefined, lost: () => void) {
  const generation = ref<number>()
  const cutout = computed(() => generation.value !== undefined)
  const sharing = ref(false)
  const blocked = ref(false)
  const preview = ref(false)
  const ready = ref(false)
  const unsupported = ref(false)
  const tiles = new FaceTiles()
  let approvedAt = Infinity
  let attempt = 0
  let revision = 0
  let local = false
  let remote = false
  let opening = false
  let encoding: number | undefined
  let pending = 0
  let timeout: ReturnType<typeof setTimeout> | undefined

  function revoke() {
    revision++
    encoding = undefined
    approvedAt = Infinity
    sharing.value = false
    blocked.value = false
  }

  function hide() {
    revoke()
    lost()
  }

  function clear() {
    revoke()
    preview.value = false
    tiles.clear()
  }

  function unavailable() {
    clearTimeout(timeout)
    blocked.value = false
    ready.value = false
    unsupported.value = true
    if (sharing.value) {
      hide()
    }
  }

  function connect() {
    if (!local || !remote || opening || unsupported.value) return

    opening = true
    peer()?.openFragments()
  }

  function channel(open: boolean) {
    if (!opening || !cutout.value || !local || !remote || unsupported.value) return

    clearTimeout(timeout)
    if (open) {
      ready.value = true
    } else {
      unavailable()
    }
  }

  // Новая пара или поколение никогда не наследует локальное согласие.
  function disconnect() {
    clearTimeout(timeout)
    attempt++
    local = false
    remote = false
    opening = false
    ready.value = false
    unsupported.value = false
    clear()
  }

  function begin() {
    disconnect()
    if (!cutout.value) return

    const ticket = attempt
    timeout = setTimeout(unavailable, 6000)
    supportsWebP().then(ok => {
      if (ticket !== attempt) return
      if (!ok) {
        unavailable()
        return
      }

      local = true
      if (remote) {
        unsupported.value = false
      }
      connect()
    })
  }

  function capability(id: number, supported: boolean) {
    if (id !== generation.value || (remote && supported)) return

    remote = supported
    if (!supported) {
      opening = false
      unavailable()
    } else if (local) {
      unsupported.value = false
      connect()
    }
  }

  function show() {
    if (sharing.value || !preview.value || !ready.value || document.hidden) return
    // Нажатие при заполненной очереди не даёт разрешения на будущую отправку.
    blocked.value = !peer()?.writable()
    if (blocked.value) return

    if (pending >= 2) {
      unavailable()
      return
    }

    approvedAt = performance.now()
    revision++
    sharing.value = true
  }

  async function send(stamp: Stamp) {
    const ticket = revision
    encoding = ticket
    pending++
    const watchdog = setTimeout(() => {
      if (ticket === revision) {
        unavailable()
      }
    }, 2000)
    try {
      // toBlob делает снимок текущего содержимого до возврата в камеру.
      const blob = await encodeWebP(tiles.canvas)
      if (ticket !== revision) return

      const packet = blob?.type === 'image/webp' ? packFragments(stamp, await blob.arrayBuffer()) : null
      if (ticket !== revision || document.hidden || !sharing.value) return
      if (!packet) {
        unavailable()
        return
      }
      if (performance.now() - stamp.capturedAt < lifetime) {
        peer()?.sendFragments(packet)
      }
    } catch {
      if (ticket === revision) {
        unavailable()
      }
    } finally {
      clearTimeout(watchdog)
      pending--
      if (encoding === ticket) {
        encoding = undefined
      }
    }
  }

  function draw(face: FaceMeasurement, image: ImageBitmap, mirror: boolean, stamp?: Stamp) {
    if (!cutout.value || document.hidden) return

    tiles.draw(image, face.crops, mirror)
    preview.value = true
    if (sharing.value && encoding === undefined && stamp && stamp.generation === generation.value &&
        stamp.capturedAt > approvedAt && peer()?.writable()) {
      send(stamp)
    }
  }

  onScopeDispose(disconnect)
  return { cutout, generation, sharing, blocked, ready, unsupported, preview, canvas: tiles.canvas,
    draw, clear, channel, capability, hide, show, begin, disconnect }
}
