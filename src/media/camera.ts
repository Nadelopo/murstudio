import type { FaceMeasurement } from '../core/face'
import { FrameGate, Freshness, lifetime } from '../core/frames'
import type { FrameRequest, TrackerMessage } from './protocol'

export type CameraOutput = {
  receive(face: FaceMeasurement, time: number, image?: ImageBitmap): void
  missing?(): void
  clear(): void
  fail(reason: Error): void
  metrics?(width: number, height: number, latencyMs: number | null): void
  frozen?(value: boolean): void
}

export class TrackerLoadError extends Error {
  constructor() {
    super('Не удалось загрузить модель мимики. Проверьте соединение и включите камеру снова.')
  }
}

export function createCamera(stream: MediaStream, output: CameraOutput, trackerTimeoutMs = 20_000) {
  const track = stream.getVideoTracks()[0]
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true

  // Единственный буфер снимка не подключён к DOM.
  const snapshot = new OffscreenCanvas(1, 1)
  const context = snapshot.getContext('2d', { alpha: false })
  if (!context) {
    throw new Error('Canvas 2D недоступен')
  }

  const worker = new Worker(new URL('./tracker.worker.ts', import.meta.url), { type: 'module' })
  const gate = new FrameGate()
  let frozen = false
  const freshness = new Freshness(() => {
    if (closed) return

    frozen = true
    output.clear()
    output.metrics?.(video.videoWidth, video.videoHeight, null)
    output.frozen?.(true)
  })
  let frameHandle = 0
  let closed = false
  let playing = false
  let trackerReady = false
  let cutout = false
  let after = Infinity
  let resolve!: () => void
  let reject!: (reason: Error) => void
  const started = new Promise<void>((success, failure) => {
    resolve = success
    reject = failure
  })

  function reportFailure(error: Error) {
    if (closed) return

    reject(error)
    output.fail(error)
  }

  function fail() {
    reportFailure(new Error('Ошибка обработки видеопотока'))
  }

  function trackerFailed() {
    if (trackerReady) {
      fail()
      return
    }

    reportFailure(new TrackerLoadError())
  }

  function invalidate() {
    after = performance.now()
    gate.reset()
    // Сбросить лицо, но не продлевать срок жизни последнего изменившегося кадра.
    output.clear()
  }

  function onFrame(now: number, meta: VideoFrameCallbackMetadata) {
    if (closed) return

    frameHandle = video.requestVideoFrameCallback(onFrame)
    if (track.muted || !video.videoWidth || !video.videoHeight) return
    const captured = meta.captureTime
    const at = Math.min(now, meta.presentationTime, captured && captured > 0 ? captured : Infinity)
    if (at < after || now - at >= lifetime || !gate.accept(meta.mediaTime, at)) return

    try {
      if (snapshot.width !== video.videoWidth || snapshot.height !== video.videoHeight) {
        snapshot.width = video.videoWidth
        snapshot.height = video.videoHeight
      }

      context!.drawImage(video, 0, 0)
      const bitmap = snapshot.transferToImageBitmap()
      const request: FrameRequest = { bitmap, time: at, cutout }
      worker.postMessage(request, [bitmap])
    } catch {
      fail()
    }
  }

  worker.onmessage = ({ data }: MessageEvent<TrackerMessage>) => {
    if (data.kind === 'ready') {
      clearTimeout(trackerTimer)
      trackerReady = true
      if (playing) {
        resolve()
      }
      return
    }
    if (data.kind === 'error') {
      trackerFailed()
      return
    }

    const now = performance.now()
    const time = gate.finish(now)
    if (data.kind === 'duplicate') return

    if (data.kind === 'frame-error') {
      if (time !== null && !track.muted) {
        fail()
      }
      return
    }

    try {
      if (closed || time === null || track.muted || !freshness.update(time)) return

      frozen = false
      output.frozen?.(false)
      output.metrics?.(snapshot.width, snapshot.height, now - time)
      if (!data.face) {
        if (output.missing) output.missing()
        else output.clear()
      } else {
        output.receive(data.face, time, cutout ? data.bitmap : undefined)
      }
    } catch {
      fail()
    } finally {
      data.bitmap?.close()
    }
  }
  worker.onerror = trackerFailed
  worker.onmessageerror = trackerFailed
  // Загрузка WASM по сети может продолжаться, когда видео уже воспроизводится.
  const trackerTimer = setTimeout(trackerFailed, trackerTimeoutMs)
  const videoTimer = setTimeout(fail, 20_000)

  function close() {
    if (closed) return

    closed = true
    clearTimeout(trackerTimer)
    clearTimeout(videoTimer)
    freshness.cancel()
    gate.reset()
    track.removeEventListener('mute', invalidate)
    video.removeEventListener('error', fail)
    video.cancelVideoFrameCallback(frameHandle)
    video.pause()
    video.srcObject = null
    worker.terminate()
    snapshot.width = 1
    snapshot.height = 1
    resolve()
  }

  async function activate() {
    video.srcObject = stream
    track.addEventListener('mute', invalidate)
    video.addEventListener('error', fail)
    video.play().then(() => {
      clearTimeout(videoTimer)
      playing = true
      if (trackerReady) {
        resolve()
      }
    }, fail)
    await started
    if (closed) return

    // Не оставлять «ожидание лица» навечно, если поток не даёт даже первого кадра.
    freshness.update(performance.now())
    frameHandle = video.requestVideoFrameCallback(onFrame)
  }

  return {
    ready: activate(),
    close,
    setMode(showVideo: boolean, change?: 'keepTracking') {
      cutout = showVideo
      // Отзыв вырезов не меняет систему координат. У уже снятого кадра
      // числовая поза ещё пригодна, а bitmap отсекается при получении.
      if (!showVideo && change === 'keepTracking') return
      invalidate()
      output.frozen?.(frozen)
    },
  }
}
