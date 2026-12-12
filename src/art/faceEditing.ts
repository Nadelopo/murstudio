import type { Point, Region } from './model'

export type Gesture = 'move' | 'resize' | 'rotate'
type Size = {
  width: number
  height: number
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function move(region: Region, dx: number, dy: number) {
  return {
    ...region,
    x: clamp(region.x + dx, 0, 1),
    y: clamp(region.y + dy, 0, 1),
  }
}

export function nudge(region: Region, key: string, pixels: number, art: Size) {
  const horizontal = Number(key === 'ArrowRight') - Number(key === 'ArrowLeft')
  const vertical = Number(key === 'ArrowDown') - Number(key === 'ArrowUp')

  return move(region, horizontal * pixels / art.width, vertical * pixels / art.height)
}

export function symmetricEye(source: Region, target: Region): Region {
  return {
    ...target,
    x: 1 - source.x,
    y: source.y,
    width: source.width,
    height: source.height,
    angle: -source.angle,
  }
}

// Считаем смещение от начала жеста. Поворот и проекции выполняются в пикселях,
// иначе на широком рисунке одинаковые перемещения дают разные углы.
export function dragRegion(region: Region, action: Gesture, start: Point, current: Point, box: Size): Region {
  const dx = current.x - start.x
  const dy = current.y - start.y
  if ((!dx && !dy) || !box.width || !box.height) {
    return region
  }

  if (action === 'move') {
    return move(region, dx / box.width, dy / box.height)
  }

  if (action === 'rotate') {
    const centerX = region.x * box.width
    const centerY = region.y * box.height
    const angleAt = (point: Point) => Math.atan2(point.y - centerY, point.x - centerX)
    const degrees = region.angle + (angleAt(current) - angleAt(start)) * 180 / Math.PI
    const angle = (Math.round(degrees) + 540) % 360 - 180
    return { ...region, angle }
  }

  const radians = region.angle * Math.PI / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  return {
    ...region,
    width: clamp(region.width + 2 * (dx * cos + dy * sin) / box.width, .02, 1),
    height: clamp(region.height + 2 * (dy * cos - dx * sin) / box.height, .02, 1),
  }
}
