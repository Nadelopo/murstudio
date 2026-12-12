import type { Crop, FaceMeasurement } from '../core/face'
import type { MaskSettings, Settings } from '../core/settings'

type Crops = FaceMeasurement['crops']
type Target = {
  x: number
  y: number
  width: number
  height: number
}

function target(crop: Crop, centerX: number, centerY: number, base: number, settings: MaskSettings): Target {
  const scale = settings.size / 100
  const aspect = Math.min(0.94, Math.max(0.47, crop.height / crop.width))
  return {
    x: centerX + settings.x,
    y: centerY + settings.y,
    width: base * scale,
    height: base * aspect * scale,
  }
}

export function placements(crops: Crops, settings: Settings) {
  const { mirror } = settings.face
  const { left, right, mouth } = crops
  const distance = Math.hypot(right.x - left.x, right.y - left.y)
  const width = Math.min(207, Math.max(162, 155 * mouth.width / distance))
  const centerY = 580 + Math.min(15, Math.max(0, 40 * (mouth.height / mouth.width - 0.52)))
  const first = mirror ? right : left
  const second = mirror ? left : right

  return [
    { crop: first, dest: target(first, 467, 491, 183, settings.eyes) },
    { crop: second, dest: target(second, 684, 486, 183, settings.eyes) },
    { crop: mouth, dest: target(mouth, 583, centerY, width, settings.mouth) },
  ]
}

// У одного прозрачного слоя те же координаты, что у группы головы SVG.
// На него попадают только готовые фрагменты с альфа-маской.
export class Cutout {
  private readonly output: CanvasRenderingContext2D
  private readonly patch = document.createElement('canvas')
  private readonly ctx: CanvasRenderingContext2D
  private readonly fade: CanvasGradient

  constructor(container: SVGForeignObjectElement) {
    const canvas = container.querySelector('canvas')!
    this.output = canvas.getContext('2d')!
    const scaleX = canvas.width / container.width.baseVal.value
    const scaleY = canvas.height / container.height.baseVal.value
    this.output.scale(scaleX, scaleY)
    this.output.translate(-container.x.baseVal.value, -container.y.baseVal.value)
    this.patch.width = 384
    this.patch.height = 288
    this.ctx = this.patch.getContext('2d')!
    this.ctx.imageSmoothingQuality = 'high'
    this.fade = this.ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    this.fade.addColorStop(0, '#fff')
    this.fade.addColorStop(0.61, '#fff')
    this.fade.addColorStop(0.73, 'rgba(255,255,255,.92)')
    this.fade.addColorStop(0.89, 'rgba(255,255,255,.26)')
    this.fade.addColorStop(1, 'rgba(255,255,255,0)')
  }

  private extract(image: CanvasImageSource, crop: Crop, mirror: boolean) {
    const { ctx } = this
    const { width, height } = this.patch
    ctx.clearRect(0, 0, width, height)
    ctx.save()
    try {
      ctx.translate(width / 2, height / 2)
      ctx.scale((mirror ? -width : width) / crop.width, height / crop.height)
      ctx.rotate(-crop.angle)
      ctx.translate(-crop.x, -crop.y)
      ctx.drawImage(image, 0, 0)
    } finally {
      ctx.restore()
    }

    ctx.save()
    ctx.translate(width / 2, height / 2)
    ctx.scale(width / 2, height / 2)
    ctx.globalCompositeOperation = 'destination-in'
    ctx.fillStyle = this.fade
    ctx.fillRect(-1, -1, 2, 2)
    ctx.restore()
  }

  draw(image: CanvasImageSource, crops: Crops, settings: Settings) {
    const ctx = this.output
    this.clear()
    try {
      for (const { crop, dest } of placements(crops, settings)) {
        this.extract(image, crop, settings.face.mirror)
        ctx.drawImage(this.patch, dest.x - dest.width / 2, dest.y - dest.height / 2, dest.width, dest.height)
      }
    } catch (error) {
      this.clear()
      throw error
    } finally {
      this.ctx.clearRect(0, 0, this.patch.width, this.patch.height)
    }
  }

  clear() {
    this.output.save()
    this.output.resetTransform()
    this.output.clearRect(0, 0, this.output.canvas.width, this.output.canvas.height)
    this.output.restore()
  }

  // В пассивной сцене нет доступа к исходному видео. Приходит уже готовая
  // прозрачная композиция из трёх масок в координатах этого же слоя.
  load(mask: CanvasImageSource) {
    this.clear()
    const ctx = this.output
    ctx.save()
    try {
      ctx.resetTransform()
      ctx.drawImage(mask, 0, 0, ctx.canvas.width, ctx.canvas.height)
    } finally {
      ctx.restore()
    }
  }
}
