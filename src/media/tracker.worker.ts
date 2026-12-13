import { FaceLandmarker } from '@mediapipe/tasks-vision'
import loader from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url'
import binary from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url'
import { masksFit, measureFace } from '../core/face'
import { FrameFingerprint, sampleSize } from '../core/frames'
import type { FrameRequest, TrackerMessage } from './protocol'

const scope = self as unknown as DedicatedWorkerGlobalScope
const localUrl = (path: string) => new URL(path, scope.location.origin).href
const model = localUrl('/models/face_landmarker.task')
const wasm = localUrl(binary)

// MediaPipe включает собственный сбор статистики. В этом отдельном Worker
// разрешаем fetch только двух локальных файлов. Дополнительный барьер — CSP.
const load = scope.fetch.bind(scope)
scope.fetch = (input, init) => {
  const request = new Request(input, init)
  if (request.method !== 'GET' || (request.url !== wasm && request.url !== model)) {
    return Promise.reject(new Error('Трекер работает только с локальными ресурсами'))
  }

  return load(request, { redirect: 'error' })
}

function send(message: TrackerMessage, transfer: Transferable[] = []) {
  scope.postMessage(message, transfer)
}

async function start() {
  const fingerprint = new FrameFingerprint()
  const sample = new OffscreenCanvas(1, 1)
  const context = sample.getContext('2d', { alpha: false, willReadFrequently: true })
  if (!context) {
    throw new Error('Canvas 2D недоступен')
  }

  function changed(bitmap: ImageBitmap) {
    const { width, height } = sampleSize(bitmap.width, bitmap.height)
    if (sample.width !== width || sample.height !== height) {
      sample.width = width
      sample.height = height
    }

    try {
      context!.drawImage(bitmap, 0, 0, width, height)
      const { data } = context!.getImageData(0, 0, width, height)
      return fingerprint.changed(bitmap.width, bitmap.height, new Uint32Array(data.buffer))
    } finally {
      context!.clearRect(0, 0, width, height)
    }
  }

  const tracker = await FaceLandmarker.createFromOptions({
    wasmLoaderPath: localUrl(loader),
    wasmBinaryPath: wasm,
  }, {
    baseOptions: { modelAssetPath: model, delegate: 'CPU' },
    runningMode: 'VIDEO',
    numFaces: 1,
    outputFaceBlendshapes: true,
  })

  scope.onmessage = ({ data }: MessageEvent<FrameRequest>) => {
    const { bitmap, time, cutout } = data
    try {
      // Виртуальная камера может продвигать mediaTime без нового изображения.
      // Отпечаток принадлежит камере и переживает переключение Avatar ↔ Cutout.
      if (!changed(bitmap)) {
        bitmap.close()
        send({ kind: 'duplicate' })
        return
      }

      const result = tracker.detectForVideo(bitmap, time)
      const points = result.faceLandmarks[0]
      const scores: Record<string, number> = {}
      for (const { categoryName, score } of result.faceBlendshapes[0]?.categories ?? []) {
        scores[categoryName] = score
      }

      const face = points ? measureFace({ points, scores, width: bitmap.width, height: bitmap.height }) : null
      if (cutout && face && masksFit(face.crops, bitmap.width, bitmap.height)) {
        // Возвращаем именно тот снимок, на котором рассчитаны точки.
        send({ kind: 'result', face, bitmap }, [bitmap])
      } else {
        bitmap.close()
        // У края кадра вырез может выйти за границы. Для числовой позы
        // достаточно точек лица, и изображение в этом случае не возвращаем.
        send({ kind: 'result', face })
      }
    } catch {
      bitmap.close()
      send({ kind: 'frame-error' })
    }
  }

  send({ kind: 'ready' })
}

start().catch(() => send({ kind: 'error' }))
