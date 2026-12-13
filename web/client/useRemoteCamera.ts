import { onScopeDispose, ref, shallowRef, watch, type ShallowRef } from 'vue'
import type { Settings } from '../../src/core/settings'
import type { createScene } from '../../src/scene/render'
import { cameraMessage, readCameraMessage, type CameraCommand, type CameraReport } from '../shared/phoneControls'
import type { PreviewAction, SourceState } from '../shared/protocol'
import { phonePlayback, type MotionFrame, type TileFrame } from './phonePlayback'
import { studioPreview } from './studioPreview'

export type StudioCamera = {
  scene(): ReturnType<typeof createScene>
  settings: Settings
}

// Состояние захвата подтверждает сам телефон. Панель не хранит имена
// камер, идентификаторы устройств, разрешение на вырезы или калибровку.
export function useRemoteCamera(active: ShallowRef<SourceState | undefined>,
  request: (message: PreviewAction) => void, studio?: StudioCamera) {
  const previewReady = ref(false)
  const previewFailed = ref(false)
  const motion = shallowRef<MotionFrame>()
  const tiles = shallowRef<TileFrame>()
  const camera = shallowRef<CameraReport>()
  const commandFailed = ref(false)
  let session = ''
  let extended = false
  let player: ReturnType<typeof phonePlayback> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined

  const preview = studioPreview('owner', request, {
    ready(id) {
      clearTimeout(retry)
      player?.close()
      player = undefined
      camera.value = undefined
      commandFailed.value = false
      previewFailed.value = false
      session = id ?? ''
      previewReady.value = !!id
      const state = active.value
      if (!id || !studio || state?.source !== 'phone') return

      player = phonePlayback(studio.scene(), text => preview.send(text), {
        layout: () => studio.settings,
        motion(frame) { motion.value = frame },
        tiles(frame) { tiles.value = frame },
      })
      player.reset(extended)
      player.source(state)
      player.ready(id)
      configure()
    },
    failed() { previewFailed.value = true },
    receive(text) {
      const state = active.value
      if (!player || state?.source !== 'phone') return
      if (text.includes('"control"')) {
        const message = readCameraMessage(text, session, state.generation)
        if (message?.kind === 'camera') {
          const first = !camera.value
          camera.value = message.value
          if (first) configure()
        } else if (message?.kind === 'hideFace') {
          player.fragments(false)
        }
        return
      }
      player.receive(text)
    },
    binary(packet) { player?.binary(packet) },
    fragments(ready) { player?.fragments(ready) },
  })

  function command(message: CameraCommand) {
    const state = active.value
    if (!session || state?.source !== 'phone') return false
    const text = cameraMessage(session, state.generation, message)
    return !!text && preview.send(text)
  }

  function configure() {
    clearTimeout(retry)
    if (!session || !studio) return

    const { face, eyes, mouth } = studio.settings
    if (!command({ kind: 'configure', value: { mirror: face.mirror, smoothing: face.smoothing, eyes, mouth } })) {
      retry = setTimeout(configure, 200)
    }
  }

  function changeCamera(index: number, resolution: string) {
    const report = camera.value
    if (!report || !report.capture) return
    commandFailed.value = !command({ kind: 'device', capture: report.capture, devices: report.devices, index, resolution })
  }

  function operate(kind: 'reset' | 'calibrate' | 'winkTest' | 'stopCamera') {
    commandFailed.value = !command({ kind, capture: camera.value?.capture ?? 0 })
  }

  function visibility() {
    player?.visibility()
    if (!document.hidden) configure()
  }

  function resetPlayback(requestExtended: boolean) {
    extended = requestExtended
    player?.reset(extended)
  }

  watch(active, (state, previous) => {
    if (state?.source !== 'phone' || previous?.generation === state.generation || !player) return
    camera.value = undefined
    player.source(state)
    configure()
  }, { flush: 'sync' })
  if (studio) {
    watch(() => [studio.settings.face, studio.settings.eyes, studio.settings.mouth], configure, { deep: true })
    document.addEventListener('visibilitychange', visibility)
    onScopeDispose(() => {
      document.removeEventListener('visibilitychange', visibility)
      preview.reset()
    })
  }
  return { preview, previewReady, previewFailed, retryPreview: preview.retry, resetPlayback, motion, tiles, camera,
    commandFailed, operate, changeCamera }
}
