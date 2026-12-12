import type { Packet } from '../../src/obs/protocol'
import type { FrameRequest, TrackerMessage } from '../../src/media/protocol'

export type Stamp = {
  id: number
  time: number
  worker: number
  age: number
  bytes: number
  pixels: boolean
}

export type StageProbe = {
  current: number
  source(image: HTMLImageElement): MediaStream
}
export type Measured = typeof window & { stageProbe: StageProbe }
export type TimedPacket = Packet & { readings: { sample?: { time: number; worker: number } } }

// Встраивается только в тестовый профиль. Время от отправки снимка
// рабочему потоку до его ответа включает передачу и проверку повторов.
export function instrumentCamera() {
  const meter: StageProbe = {
    current: 0,
    // У ПК и телефона одинаковый поток, вплоть до фона, метки и частоты.
    // В остальных сценариях можно отдельно останавливать и менять снимки.
    source(image) {
      const canvas = document.createElement('canvas')
      canvas.width = 640
      canvas.height = 480
      const ctx = canvas.getContext('2d')!
      const stream = canvas.captureStream(30)
      const track = stream.getVideoTracks()[0]
      const start = performance.now()
      function draw() {
        if (track.readyState === 'ended') return

        const time = performance.now() - start
        const tile = [0, 4, 2, 5][Math.floor(time / 1300) % 4]
        ctx.fillStyle = '#d7d4d2'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.save()
        ctx.translate(320, 240)
        ctx.rotate(Math.sin(time / 520) * .16)
        ctx.drawImage(image, (tile % 3) * 512, Math.floor(tile / 3) * 512, 512, 512, -210, -210, 420, 420)
        ctx.restore()
        ctx.fillStyle = 'rgb(' + Math.floor(time / 16) % 255 + ',0,0)'
        ctx.fillRect(624, 0, 16, 16)
        requestAnimationFrame(draw)
      }

      draw()
      return stream
    },
  }
  Object.assign(window, { stageProbe: meter })
  window.Worker = class extends window.Worker {
    constructor(url: URL | string, options?: WorkerOptions) {
      super(url, options)
      let start = 0
      this.postMessage = new Proxy(this.postMessage, {
        apply(post, worker, args) {
          if ((args[0] as FrameRequest)?.bitmap) {
            start = performance.now()
          }
          return Reflect.apply(post, worker, args)
        },
      })
      this.addEventListener('message', ({ data }: MessageEvent<TrackerMessage>) => {
        if (data.kind === 'result') {
          meter.current = performance.now() - start
        }
      })
    }
  }

  window.addEventListener('load', () => {
    const publish = window.murPublish
    if (!publish) return

    // Только для стенда в отдельном Chrome. Дополнительные числа попадают
    // в показания панели. Формат кадра вывода остаётся штатным.
    window.murPublish = (packet: TimedPacket) => {
      packet.readings.sample = { time: performance.timeOrigin + performance.now(), worker: meter.current }
      return publish(packet)
    }
  }, { once: true })
}
