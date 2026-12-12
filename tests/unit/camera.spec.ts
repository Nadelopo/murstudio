import { afterEach, expect, it, vi } from 'vitest'
import type { TrackerMessage } from '../../src/media/protocol'
import { createCamera } from '../../src/media/camera'
import { demoFrame } from '../../src/core/demo'
import { measureFace } from '../../src/core/face'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function setup() {
  vi.useFakeTimers()
  let onFrame!: VideoFrameRequestCallback
  let worker!: Worker
  const post = vi.fn()
  const track = Object.assign(new EventTarget(), { muted: false })
  const stream = { getVideoTracks: () => [track] } as unknown as MediaStream
  const video = Object.assign(new EventTarget(), {
    videoWidth: 640,
    videoHeight: 480,
    play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
    requestVideoFrameCallback: (callback: VideoFrameRequestCallback) => {
      onFrame = callback
      return 1
    },
    cancelVideoFrameCallback: vi.fn(),
    srcObject: null,
  })
  vi.stubGlobal('document', { createElement: () => video })
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() { return { drawImage: vi.fn() } }
    transferToImageBitmap() { return { close: vi.fn() } }
  })
  vi.stubGlobal('Worker', class {
    constructor() {
      worker = this as unknown as Worker
    }
    terminate = vi.fn()
    postMessage = post
  })

  const receive = vi.fn()
  const clear = vi.fn()
  const fail = vi.fn()
  const metrics = vi.fn()
  const frozen = vi.fn()
  const camera = createCamera(stream, { receive, clear, fail, metrics, frozen })
  const reply = (data: TrackerMessage) => worker.onmessage?.(new MessageEvent('message', { data }))
  reply({ kind: 'ready' })
  await camera.ready
  camera.setMode(false)
  const frame = (mediaTime: number, delay = 0) => {
    const now = performance.now()
    onFrame(now, { mediaTime, presentationTime: now - delay } as VideoFrameCallbackMetadata)
  }

  return { receive, clear, fail, camera, track, frame, reply, post, worker, video, metrics, frozen }
}

const face = measureFace(demoFrame(0).sample)!

it.each([false, true])('повторы не обновляют задержку и не оживляют лицо после 300 мс, cutout = %s', async cutout => {
  const { camera, frame, reply, receive, clear, metrics, frozen, post, video } = await setup()
  camera.setMode(cutout)
  clear.mockClear()
  const fresh = () => reply({ kind: 'result', face, bitmap: cutout ? { close: vi.fn() } as unknown as ImageBitmap : undefined })
  vi.advanceTimersByTime(20)
  frame(1, 10)
  vi.advanceTimersByTime(35)
  fresh()
  expect(receive).toHaveBeenCalledOnce()
  expect(metrics).toHaveBeenLastCalledWith(640, 480, 45)

  for (let n = 2; n <= 4; n++) {
    vi.advanceTimersByTime(75)
    frame(n)
    reply({ kind: 'duplicate' })
  }
  expect(post).toHaveBeenCalledTimes(4)
  vi.advanceTimersByTime(29)
  expect(metrics).toHaveBeenCalledOnce()
  expect(frozen).toHaveBeenLastCalledWith(false)
  expect(clear).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(clear).toHaveBeenCalledOnce()
  expect(metrics).toHaveBeenLastCalledWith(640, 480, null)
  expect(frozen).toHaveBeenLastCalledWith(true)

  camera.setMode(!cutout)
  vi.advanceTimersByTime(100)
  frame(5)
  reply({ kind: 'duplicate' })
  camera.setMode(cutout)
  expect(frozen).toHaveBeenLastCalledWith(true)
  expect(metrics).toHaveBeenCalledTimes(2)
  expect(receive).toHaveBeenCalledOnce()
  video.videoWidth = 1920
  video.videoHeight = 1080
  frame(6)
  vi.advanceTimersByTime(21)
  fresh()
  expect(receive).toHaveBeenCalledTimes(2)
  expect(metrics).toHaveBeenLastCalledWith(1920, 1080, 21)
  expect(frozen).toHaveBeenLastCalledWith(false)
  camera.close()
  vi.advanceTimersByTime(1000)
  expect(frozen).toHaveBeenLastCalledWith(false)
})

it('не путает свежий пустой кадр с зависанием и отбрасывает запоздалый результат после смены режима', async () => {
  const { frame, reply, metrics, frozen, receive, camera } = await setup()
  vi.advanceTimersByTime(300)
  expect(frozen).toHaveBeenLastCalledWith(true)
  expect(metrics).toHaveBeenLastCalledWith(640, 480, null)
  frame(1)
  reply({ kind: 'result', face: null })
  expect(frozen).toHaveBeenLastCalledWith(false)
  expect(metrics).toHaveBeenLastCalledWith(640, 480, 0)
  vi.advanceTimersByTime(250)
  frame(2)
  camera.setMode(true)
  vi.advanceTimersByTime(10)
  reply({ kind: 'result', face })
  expect(receive).not.toHaveBeenCalled()
  vi.advanceTimersByTime(40)
  expect(frozen).toHaveBeenLastCalledWith(true)
  expect(metrics).toHaveBeenCalledTimes(3)
  camera.close()
})

it('игнорирует ошибку старого Avatar и принимает свежие пиксели Cutout тем же трекером', async () => {
  const { camera, frame, reply, post, receive, fail } = await setup()
  frame(1)
  expect(post).toHaveBeenCalledTimes(1)
  camera.setMode(true)
  reply({ kind: 'frame-error' })
  expect(fail).not.toHaveBeenCalled()

  vi.advanceTimersByTime(75)
  frame(2)
  const bitmap = { close: vi.fn() } as unknown as ImageBitmap
  reply({ kind: 'result', face, bitmap })
  expect(receive).toHaveBeenCalledWith(face, 75, bitmap)
  expect(bitmap.close).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(75)
  frame(3)
  reply({ kind: 'frame-error' })
  expect(fail).toHaveBeenCalledOnce()
  camera.close()
})

it('после Cutout → Avatar → Cutout закрывает прежний снимок до отрисовки', async () => {
  const { camera, frame, reply, receive, post, video, worker } = await setup()
  camera.setMode(true)
  frame(1)
  camera.setMode(false)
  camera.setMode(true)
  const bitmap = { close: vi.fn() } as unknown as ImageBitmap
  reply({ kind: 'result', face, bitmap })
  expect(bitmap.close).toHaveBeenCalledOnce()
  expect(receive).not.toHaveBeenCalled()

  vi.advanceTimersByTime(360)
  frame(2, 330)
  expect(post).toHaveBeenCalledTimes(1)
  camera.close()
  camera.close()
  expect(worker.terminate).toHaveBeenCalledOnce()
  expect(video.srcObject).toBeNull()
  expect(video.cancelVideoFrameCallback).toHaveBeenCalled()
})

it('сразу скрывает лицо при mute, а также через 300 мс от presentationTime при зависании', async () => {
  const { camera, frame, reply, receive, clear, track } = await setup()
  vi.advanceTimersByTime(75)
  frame(1, 50)
  reply({ kind: 'result', face })
  expect(receive).toHaveBeenCalledWith(face, 25, undefined)
  clear.mockClear()
  vi.advanceTimersByTime(249)
  expect(clear).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(clear).toHaveBeenCalledOnce()
  frame(2)
  track.muted = true
  track.dispatchEvent(new Event('mute'))
  expect(clear).toHaveBeenCalledTimes(2)
  track.muted = false
  reply({ kind: 'result', face })
  expect(receive).toHaveBeenCalledOnce()
  camera.close()
})
