import expressions from './expressions.png'
import type { demoFrame } from '../core/demo'

export function createDemoImage() {
  const image = new Image()
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 512
  const ctx = canvas.getContext('2d')!
  let available = false
  let failed = false

  return {
    render({ tile, matrix }: ReturnType<typeof demoFrame>) {
      if (!image.src) {
        image.src = expressions
        image.decode().then(() => { available = true }).catch(() => { failed = true })
      }
      if (failed) {
        throw new Error('Не удалось открыть демонстрационные кадры')
      }
      if (!available) {
        return null
      }

      ctx.resetTransform()
      ctx.clearRect(0, 0, 512, 512)
      ctx.setTransform(matrix)
      ctx.drawImage(image, (tile % 3) * 512, Math.floor(tile / 3) * 512, 512, 512, 0, 0, 512, 512)
      return canvas
    },
  }
}
