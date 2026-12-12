import { tileHeight, tileWidth } from '../../web/shared/fragments'
import { features } from '../art/model'
import type { Crop, FaceMeasurement } from '../core/face'

type Crops = FaceMeasurement['crops']

export function orderedCrops(crops: Crops, mirror: boolean): Crops {
  return mirror ? { left: crops.right, right: crops.left, mouth: crops.mouth } : crops
}

// Промежуточный холст ограничивает выборку одной областью. В итоговый слой
// или соседнюю ячейку никогда не рисуем сам кадр камеры.
export class MaskedPatch {
  private readonly ctx: CanvasRenderingContext2D
  private readonly fade: CanvasGradient

  constructor(width: number, height: number) {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    this.ctx = canvas.getContext('2d')!
    this.ctx.imageSmoothingQuality = 'high'
    this.fade = this.ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    this.fade.addColorStop(0, '#fff')
    this.fade.addColorStop(0.61, '#fff')
    this.fade.addColorStop(0.73, 'rgba(255,255,255,.92)')
    this.fade.addColorStop(0.89, 'rgba(255,255,255,.26)')
    // Прозрачный пиксель по краям не даёт сглаживанию захватить соседнюю ячейку.
    this.fade.addColorStop(1 - 2 / Math.min(width, height), 'rgba(255,255,255,0)')
  }

  extract(image: CanvasImageSource, crop: Crop, mirror: boolean) {
    const { ctx } = this
    const { width, height } = ctx.canvas
    this.clear()
    ctx.save()
    try {
      ctx.translate(width / 2, height / 2)
      ctx.scale((mirror ? -width : width) / crop.width, height / crop.height)
      ctx.rotate(-crop.angle)
      ctx.translate(-crop.x, -crop.y)
      ctx.drawImage(image, 0, 0)
      ctx.setTransform(width / 2, 0, 0, height / 2, width / 2, height / 2)
      ctx.globalCompositeOperation = 'destination-in'
      ctx.fillStyle = this.fade
      ctx.fillRect(-1, -1, 2, 2)
    } finally {
      ctx.restore()
    }

    return ctx.canvas
  }

  clear() {
    this.ctx.clearRect(0, 0, this.ctx.canvas.width, this.ctx.canvas.height)
  }
}

export class FaceTiles {
  readonly canvas = document.createElement('canvas')
  private readonly output: CanvasRenderingContext2D
  private readonly patch = new MaskedPatch(tileWidth, tileHeight)

  constructor() {
    this.canvas.width = tileWidth * features.length
    this.canvas.height = tileHeight
    this.output = this.canvas.getContext('2d')!
  }

  draw(image: CanvasImageSource, crops: Crops, mirror: boolean) {
    this.clear()
    const sources = orderedCrops(crops, mirror)
    try {
      for (const [index, key] of features.entries()) {
        const patch = this.patch.extract(image, sources[key], mirror)
        this.output.drawImage(patch, index * tileWidth, 0)
      }
    } catch (error) {
      this.clear()
      throw error
    } finally {
      this.patch.clear()
    }
  }

  clear() {
    this.output.clearRect(0, 0, this.canvas.width, this.canvas.height)
  }
}
