import { readdirSync } from 'node:fs'
import type { Page } from '@playwright/test'
import type { FaceMeasurement } from '../../src/core/face'
import type { TrackerMessage } from '../../src/media/protocol'
import type { Measured } from '../support/sampling'

type Probe = {
  requests: MediaStreamConstraints[]
  stream?: MediaStream
  workers: number
  processed: number
  duplicates: number
  returnedImages: number
  result: FaceMeasurement | null
  tile: number
  angle: number
  freeze: boolean
  repeat: boolean
  gaze?: number
  brow?: number
}

export type CameraWindow = typeof window & { probe: Probe }

// Источник входит через стандартный getUserMedia. Настоящие Worker, WebGL,
// WASM и модель остаются в цепочке. Декодированные изображения нигде не сохраняем.
export async function syntheticCamera(page: Page, fixtureUrl?: string, background = '#22ff88') {
  const name = fixtureUrl ? '' : readdirSync('dist/assets').find(item => /^expressions-.*\.png$/.test(item))
  if (!fixtureUrl && !name) {
    throw new Error('В production-сборке нет синтетических снимков')
  }

  await page.addInitScript(({ path, background }) => {
    const probe: Probe = {
      requests: [], workers: 0, processed: 0, duplicates: 0, returnedImages: 0,
      result: null, tile: 0, angle: 0, freeze: false, repeat: false,
    }
    Object.assign(window, { probe })
    const WorkerClass = window.Worker
    window.Worker = class extends WorkerClass {
      constructor(url: URL | string, options?: WorkerOptions) {
        super(url, options)
        probe.workers++
        this.addEventListener('message', ({ data }: MessageEvent<TrackerMessage>) => {
          if (data.kind === 'duplicate') {
            probe.duplicates++
            return
          }
          if (data.kind !== 'result') return

          probe.result = data.face
          probe.processed++
          if (data.bitmap) {
            probe.returnedImages++
          }
        })
      }
    }

    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async (constraints: MediaStreamConstraints) => {
        probe.requests.push(constraints)
        if (constraints.audio || !constraints.video) {
          throw new Error('Нужен запрос только видео')
        }

        const image = new Image()
        image.src = path
        await image.decode()
        const sampler = (window as Measured).stageProbe
        if (sampler) {
          probe.stream = sampler.source(image)
          return probe.stream
        }

        const frame = document.createElement('canvas')
        frame.width = 640
        frame.height = 480
        const ctx = frame.getContext('2d')!
        const stream = frame.captureStream(0)
        const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack
        probe.stream = stream
        let sequence = 0
        function marks() {
          // Метка в углу кодирует горизонтальное смещение только этого кадра.
          const shifted = Math.floor(sequence / 3) % 2 === 1
          ctx.fillStyle = shifted ? 'white' : 'black'
          ctx.fillRect(0, 0, 12, 12)
          ctx.save()
          ctx.translate(320 + (shifted ? 75 : -75), 240)
          ctx.rotate(0.26)
          ctx.fillStyle = '#ef2038'
          ctx.fillRect(-188, -113, 160, 106)
          ctx.fillStyle = '#2e46f0'
          ctx.fillRect(28, -113, 160, 106)
          ctx.fillStyle = '#faa935'
          ctx.fillRect(-105, 26, 210, 118)
          ctx.fillStyle = 'white'
          for (const x of [-108, 108]) {
            ctx.fillRect(x - 33, -64, 10, 8)
          }
          ctx.restore()
        }

        function update() {
          if (track.readyState === 'ended') return

          if (!probe.freeze) {
            if (!probe.repeat) {
              sequence++
            }
            ctx.fillStyle = probe.tile === -2 ? '#22ff88' : background
            ctx.fillRect(0, 0, 640, 480)
            const { tile, angle } = probe
            if (tile === -2) {
              marks()
            } else if (tile >= 0) {
              ctx.save()
              ctx.translate(320, 240)
              ctx.rotate(angle)
              ctx.drawImage(image, (tile % 3) * 512, Math.floor(tile / 3) * 512, 512, 512, -210, -210, 420, 420)
              // При нейтральной позе меняем только радужки или одну бровь.
              // Координаты трекера по-прежнему вычисляет рабочая модель.
              if (!tile && (probe.gaze || probe.brow)) {
                ctx.translate(-210, -210)
                ctx.scale(420 / 512, 420 / 512)
                if (probe.gaze) {
                  for (const x of [185, 335]) {
                    ctx.save()
                    ctx.beginPath()
                    ctx.ellipse(x, 199, 31, 13, 0, 0, Math.PI * 2)
                    ctx.clip()
                    ctx.drawImage(image, x - 46, 178, 92, 42, x - 46 + probe.gaze, 178, 92, 42)
                    ctx.restore()
                  }
                }
                if (probe.brow) {
                  const x = probe.brow
                  ctx.drawImage(image, x, 130, 113, 48, x, 112, 113, 48)
                  ctx.drawImage(image, x, 124, 113, 12, x, 160, 113, 14)
                }
              }
              ctx.restore()
            }

            // За пределами лица меняется маленькая метка. repeat оставляет
            // все пиксели прежними, но отправляет кадры с новым mediaTime.
            ctx.fillStyle = `rgb(${(sequence & 15) * 17}, ${((sequence >> 4) & 15) * 17}, 100)`
            ctx.fillRect(frame.width - 16, 0, 16, 16)
            track.requestFrame()
          }

          requestAnimationFrame(update)
        }

        update()
        return stream
      },
    })
  }, { path: fixtureUrl || '/assets/' + name, background })
}

export function inspectCamera(page: Page) {
  return page.evaluate(() => {
    const { stream, ...data } = (window as CameraWindow).probe
    return { ...data, state: stream?.getVideoTracks()[0].readyState }
  })
}

export function show(page: Page, tile: number, angle = 0, freeze = false) {
  return page.evaluate(values => {
    Object.assign((window as CameraWindow).probe, values)
  }, { tile, angle, freeze, repeat: false, gaze: 0, brow: 0 })
}

export function expression(page: Page, gaze = 0, brow = 0) {
  return page.evaluate(values => {
    Object.assign((window as CameraWindow).probe, values)
  }, { tile: 0, angle: 0, freeze: false, repeat: false, gaze, brow })
}

export function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true })
}

export async function canvasPixels(page: Page) {
  return page.locator('#inserts canvas').evaluate((element: HTMLCanvasElement) => {
    const ctx = element.getContext('2d')!
    const { width, height } = element
    const { data } = ctx.getImageData(0, 0, width, height)
    let opaque = 0
    let feather = 0
    let unmasked = 0
    let sourceBackground = 0
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3]
      if (!alpha) continue

      const x = (i / 4 % width) / 2 + 278
      const y = Math.floor(i / 4 / width) / 2 + 330
      if (alpha >= 250) {
        opaque++
      } else {
        feather++
      }
      if (alpha > 100 && data[i] < 60 && data[i + 1] > 230 && data[i + 2] > 100) {
        sourceBackground++
      }
      const close = (u: number, v: number, rx: number, ry: number) => ((x - u) / rx) ** 2 + ((y - v) / ry) ** 2 <= 1
      if (!close(467, 491, 94, 90) && !close(684, 486, 94, 90) && !close(583, 589, 106, 105)) {
        unmasked++
      }
    }

    const alphaAt = (x: number, y: number) => data[((y - 330) * 2 * width + (x - 278) * 2) * 4 + 3]
    return {
      visible: element.closest('#inserts')?.getAttribute('visibility') === 'visible',
      centers: [alphaAt(467, 491), alphaAt(684, 486), alphaAt(583, 582)],
      opaque, feather, unmasked, sourceBackground,
    }
  })
}
