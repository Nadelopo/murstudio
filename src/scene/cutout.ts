import { tileHeight, tileWidth } from '../../web/shared/fragments'
import { isCharacter } from '../core/characters'
import type { Crop, FaceMeasurement } from '../core/face'
import type { MaskSettings, Settings } from '../core/settings'
import { featureBox, layouts, presets, stageBox, type Layout } from '../art/geometry'
import { features } from '../art/model'
import { MaskedPatch, orderedCrops } from './fragments'

export type FragmentLayout = Pick<Settings, 'eyes' | 'mouth'>

type Crops = FaceMeasurement['crops']
type Target = {
  x: number
  y: number
  width: number
  height: number
  angle?: number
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

const targets = features.map(key => featureBox(stageBox, presets.get('cat')!.face[key]))

export function placements(crops: Crops, settings: Settings, layout?: Layout) {
  const { mirror } = settings.face
  const { left, right, mouth } = crops
  const distance = Math.hypot(right.x - left.x, right.y - left.y)
  const width = Math.min(207, Math.max(162, 155 * mouth.width / distance))
  const centerY = targets[2].y + Math.min(15, Math.max(0, 40 * (mouth.height / mouth.width - 0.52)))
  const sources = orderedCrops(crops, mirror)
  if (layout) {
    return features.filter(key => layout[key].enabled).map(key => ({
      crop: sources[key], dest: layout[key] as Target,
    }))
  }

  const { left: first, right: second } = sources
  return [
    { crop: first, dest: target(first, targets[0].x, targets[0].y, targets[0].width, settings.eyes) },
    { crop: second, dest: target(second, targets[1].x, targets[1].y, targets[1].width, settings.eyes) },
    { crop: mouth, dest: target(mouth, targets[2].x, centerY, width, settings.mouth) },
  ]
}

// У одного прозрачного слоя те же координаты, что у группы головы SVG.
// На него попадают только готовые фрагменты с альфа-маской.
export class Cutout {
  private readonly output: CanvasRenderingContext2D
  private patch?: MaskedPatch

  constructor(private readonly container: SVGForeignObjectElement) {
    this.output = container.querySelector('canvas')!.getContext('2d')!
  }

  private compose(draw: (root: SVGSVGElement, layout?: Layout) => void) {
    const { output: ctx, container } = this
    const root = container.ownerSVGElement!
    this.clear()
    ctx.save()
    try {
      ctx.setTransform(ctx.canvas.width / container.width.baseVal.value, 0,
        0, ctx.canvas.height / container.height.baseVal.value, 0, 0)
      ctx.translate(-container.x.baseVal.value, -container.y.baseVal.value)
      draw(root, layouts.get(root))
    } catch (error) {
      this.clear()
      throw error
    } finally {
      ctx.restore()
    }
  }

  private place(image: CanvasImageSource, dest: Target, index?: number) {
    const ctx = this.output
    const { width, height } = dest
    ctx.save()
    try {
      ctx.translate(dest.x, dest.y)
      ctx.rotate((dest.angle ?? 0) * Math.PI / 180)
      if (index === undefined) {
        ctx.drawImage(image, -width / 2, -height / 2, width, height)
      } else {
        ctx.drawImage(image, index * tileWidth, 0, tileWidth, tileHeight, -width / 2, -height / 2, width, height)
      }
    } finally {
      ctx.restore()
    }
  }

  draw(image: CanvasImageSource, crops: Crops, settings: Settings) {
    const patch = this.patch ??= new MaskedPatch(384, 288)
    this.compose((_, layout) => {
      try {
        for (const { crop, dest } of placements(crops, settings, layout)) {
          this.place(patch.extract(image, crop, settings.face.mirror), dest)
        }
      } finally {
        patch.clear()
      }
    })
  }

  fragments(atlas: CanvasImageSource, settings?: FragmentLayout) {
    this.compose((root, layout) => {
      const id = root.dataset.character
      const preset = presets.get(isCharacter(id) ? id : 'cat')!
      // Номер ячейки не меняется при выключении области или смене героя.
      for (const [index, key] of features.entries()) {
        const dest = layout?.[key] ?? featureBox(stageBox, preset.face[key])
        if (!dest.enabled) continue

        // Для встроенных героев featureBox создаёт новую область в координатах
        // головы. Свою разметку из редактора оставляем без изменений.
        if (!layout && settings) {
          const mask = key === 'mouth' ? settings.mouth : settings.eyes
          const scale = mask.size / 100
          dest.x += mask.x
          dest.y += mask.y
          dest.width *= scale
          dest.height *= scale
        }
        this.place(atlas, dest, index)
      }
    })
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
