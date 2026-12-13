import { onScopeDispose, ref, shallowRef } from 'vue'
import { FaceAnimator, type FaceMeasurement, type FacePose } from '../../src/core/face'
import { validResolution } from '../../src/core/devices'
import { createCamera, TrackerLoadError } from '../../src/media/camera'
import { createDeviceList } from '../../src/media/devices'
import type { CameraStatus } from '../shared/protocol'
import type { TrackingLoss } from '../shared/motion'

type Output = {
  pose(value: FacePose, capturedAt: number, face?: FaceMeasurement, image?: ImageBitmap): void
  cutout(): boolean
  lost(reason: TrackingLoss): void
  allowed(): boolean
}

type Choice = {
  id: string
  name: string
}

type Capture = {
  source?: MediaStream
  camera?: ReturnType<typeof createCamera>
  list?: ReturnType<typeof createDeviceList>
  ended(): void
}

const trackerTimeoutMs = 90_000
const unavailable = 'Камера недоступна. Проверьте подключение и включите камеру снова.'
const trackingError = 'Ошибка распознавания лица. Включите камеру снова или обновите браузер.'

function failure(reason: unknown) {
  const name = reason instanceof Error ? reason.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Доступ к камере запрещён. Разрешите его в браузере и повторите попытку.'
  }
  if (name === 'NotReadableError') {
    return 'Камера занята. Закройте другие приложения с камерой и повторите попытку.'
  }

  return unavailable
}

export function usePhoneCamera(output: Output) {
  const stream = shallowRef<MediaStream | null>(null)
  const state = ref<CameraStatus>('off')
  const loading = ref(false)
  const mirror = ref(true)
  const smoothing = ref(35)
  const resolution = ref('640x480')
  const captureId = ref(0)
  const deviceRevision = ref(0)
  const calibrated = ref(false)
  const found = ref(false)
  const frozen = ref(false)
  const message = ref('')
  const devices = ref<Choice[]>([])
  const selected = ref('')
  const animator = new FaceAnimator()
  let latest: FaceMeasurement | undefined
  let capture: Capture | undefined
  let disposed = false
  let idle = false

  function clear(reason: TrackingLoss = 'lost') {
    if (!found.value && !(idle && reason === 'lost')) return

    latest = undefined
    animator.resetMotion()
    idle = reason === 'idle'
    found.value = false
    output.lost(reason)
  }

  function reset() {
    calibrated.value = false
    animator.reset()
    clear()
  }

  function stop(reason = '', result: 'off' | 'error' = 'off') {
    const owner = capture
    capture = undefined
    owner?.list?.dispose()
    if (owner?.source) {
      for (const track of owner.source.getTracks()) {
        track.removeEventListener('ended', owner.ended)
        track.stop()
      }
    }

    stream.value = null
    selected.value = ''
    devices.value = []
    owner?.camera?.close()
    loading.value = false
    frozen.value = false
    message.value = reason
    reset()
    state.value = result
  }

  function pause() {
    if (capture || state.value === 'error') {
      stop('Камера выключена после скрытия страницы. Вернитесь в эфир кнопкой.')
    }
  }

  function visibility() {
    if (document.visibilityState !== 'visible') {
      pause()
    }
  }

  function rotate() {
    const camera = capture?.camera
    if (!camera) return

    reset()
    // Внутренний FrameGate сменит поколение, сохранив сам поток и трекер.
    camera.setMode(output.cutout())
  }

  function allowed() {
    return !disposed && document.visibilityState === 'visible' && output.allowed()
  }

  async function start() {
    if (capture || !allowed()) return

    const owner: Capture = {
      ended() {
        if (capture === owner) {
          stop('Камера отключена. Проверьте подключение и включите камеру снова.', 'error')
        }
      },
    }
    capture = owner
    captureId.value++
    loading.value = true
    state.value = 'off'
    // Уведомление о повторе после отказа может синхронно закрыть соединение.
    if (capture !== owner) return

    message.value = ''
    const id = selected.value

    try {
      const [width, height] = validResolution(resolution.value).split('x').map(Number)
      const source = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          width: { ideal: width },
          height: { ideal: height },
          frameRate: { ideal: 30 },
          ...(id ? { deviceId: { exact: id } } : { facingMode: { ideal: 'user' } }),
        },
      })
      if (capture !== owner) {
        for (const track of source.getTracks()) {
          track.stop()
        }
        return
      }

      owner.source = source
      if (!allowed()) {
        stop()
        return
      }
      const [track] = source.getVideoTracks()
      if (!track || track.readyState !== 'live') {
        owner.ended()
        return
      }
      track.addEventListener('ended', owner.ended)
      const actual = track.getSettings().deviceId
      if (id && actual && actual !== id) {
        stop(unavailable, 'error')
        return
      }

      stream.value = source
      owner.list = createDeviceList((inputs, error) => {
        if (capture !== owner) return
        message.value = error

        const cameras = inputs.filter(input => input.kind === 'videoinput' && input.deviceId)
        // Индекс из панели действителен только для того же списка объективов.
        // Сами deviceId остаются на телефоне даже при смене порядка устройств.
        if (cameras.length !== devices.value.length || cameras.some((input, i) => input.deviceId !== devices.value[i].id)) {
          deviceRevision.value++
        }
        devices.value = cameras.map((input, index) => ({
          id: input.deviceId,
          name: input.label || 'Камера ' + (index + 1),
        }))
        selected.value = actual && cameras.some(input => input.deviceId === actual) ? actual : ''
      })
      owner.list.refresh()
      const driver = createCamera(source, {
        receive(face, capturedAt, image) {
          if (capture !== owner || loading.value) return
          if (!allowed()) {
            clear()
            return
          }

          latest = face
          idle = false
          found.value = true
          const pose = animator.step(face, capturedAt, { mirror: mirror.value, smoothing: smoothing.value })
          if (image && output.cutout()) {
            output.pose(pose, capturedAt, face, image)
          } else {
            output.pose(pose, capturedAt)
          }
        },
        missing() {
          if (capture === owner) clear('idle')
        },
        clear() {
          if (capture === owner) {
            clear()
          }
        },
        frozen(value) {
          if (capture === owner) {
            frozen.value = value
          }
        },
        fail(reason) {
          if (capture === owner) {
            stop(reason instanceof TrackerLoadError ? reason.message : trackingError, 'error')
          }
        },
      }, trackerTimeoutMs)
      owner.camera = driver
      await driver.ready
      if (capture !== owner) return
      if (!allowed()) {
        stop()
        return
      }

      driver.setMode(output.cutout())
      loading.value = false
      state.value = 'on'
    } catch (reason) {
      if (capture === owner) {
        stop(stream.value ? trackingError : failure(reason), 'error')
      }
    }
  }

  function select(id: string, size = resolution.value) {
    if ((id === selected.value && size === resolution.value) || disposed) return

    const restart = !!stream.value && !loading.value
    stop()
    selected.value = id
    resolution.value = validResolution(size)
    if (restart) {
      start()
    }
  }

  function calibrate() {
    if (!latest || !allowed()) return

    animator.calibrate(latest)
    calibrated.value = true
  }

  document.addEventListener('visibilitychange', visibility)
  window.addEventListener('pagehide', pause)
  window.addEventListener('orientationchange', rotate)
  window.screen.orientation?.addEventListener('change', rotate)
  onScopeDispose(() => {
    disposed = true
    document.removeEventListener('visibilitychange', visibility)
    window.removeEventListener('pagehide', pause)
    window.removeEventListener('orientationchange', rotate)
    window.screen.orientation?.removeEventListener('change', rotate)
    stop()
  })

  function updateMode() {
    capture?.camera?.setMode(output.cutout())
  }

  function hideFace() {
    capture?.camera?.setMode(false, 'keepTracking')
  }

  return { stream, state, loading, mirror, calibrated, found, frozen, message, devices, selected,
    start, stop, select, calibrate, updateMode, hideFace, reset, smoothing, resolution, captureId, deviceRevision }
}
