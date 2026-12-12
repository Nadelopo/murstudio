import { readdirSync } from 'node:fs'
import type { BrowserContext } from 'playwright-core'
import { instrumentCamera, type Measured } from './sampling'

// Только для изолированного тестового сервера. Даже при ошибке в подмене
// Chromium запущен с --use-fake-device-for-media-stream, без настоящих устройств.
export async function simulateInputs(context: BrowserContext) {
  const filename = readdirSync('dist/assets').find(item => /^expressions-.*\.png$/.test(item))
  if (!filename) throw new Error('Нет тестового материала')

  if (process.env.MUR_STUDIO_SOAK_SECONDS) {
    await context.addInitScript(instrumentCamera)
  }
  await context.addInitScript(path => {
    const devices = [
      { kind: 'videoinput', deviceId: 'virtual-cam', label: 'Тестовая камера' },
      { kind: 'audioinput', deviceId: 'virtual-mic', label: 'Тестовый микрофон' },
    ]
    Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', { value: async () => devices })
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async (constraints: MediaStreamConstraints) => {
        if (constraints.audio && !constraints.video) {
          if (JSON.stringify((constraints.audio as MediaTrackConstraints).deviceId) !== '{"exact":"virtual-mic"}') {
            throw new Error('В фоновом профиле нужен локальный ID микрофона.')
          }
          const sound = new AudioContext()
          const input = sound.createOscillator()
          const gain = sound.createGain()
          const stream = sound.createMediaStreamDestination()
          input.connect(gain).connect(stream)
          gain.gain.value = .12
          input.start()
          await sound.resume()
          return stream.stream
        }
        if (!constraints.video || constraints.audio) throw new Error('Неверный тип входа')
        if (JSON.stringify((constraints.video as MediaTrackConstraints).deviceId) !== '{"exact":"virtual-cam"}') {
          throw new Error('В фоновом профиле нужен локальный ID камеры.')
        }

        const image = new Image()
        image.src = path
        await image.decode()
        const sampler = (window as Measured).stageProbe
        if (sampler) {
          return sampler.source(image)
        }

        const canvas = document.createElement('canvas')
        canvas.width = 640
        canvas.height = 480
        const ctx = canvas.getContext('2d')!
        const stream = canvas.captureStream(30)
        const start = performance.now()
        function draw() {
          ctx.fillStyle = '#22ff88'
          ctx.fillRect(0, 0, canvas.width, canvas.height)
          ctx.save()
          ctx.translate(320, 240)
          // Имитируем зависание на 1,4 с каждые 4,5 с.
          const time = Math.min(3100, (performance.now() - start) % 4500)
          ctx.rotate(Math.sin(time / 400) * .14)
          ctx.drawImage(image, 1024, 0, 512, 512, -210, -210, 420, 420)
          ctx.restore()
          requestAnimationFrame(draw)
        }

        draw()
        return stream
      },
    })
  }, '/assets/' + filename)
}
