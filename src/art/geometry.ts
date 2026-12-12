import { characterById, characters, type CharacterId } from '../core/characters'
import type { CustomCharacter, Feature, Point, Preset, Region } from './model'

export const stageBox = { x: 123, y: 134, width: 850, height: 822 }
export const originalLayer = { x: 278, y: 330, width: 600, height: 440 }

function builtInRegion(x: number, y: number, width: number, height: number): Region {
  return {
    x: (x - stageBox.x) / stageBox.width, y: (y - stageBox.y) / stageBox.height,
    width: width / stageBox.width, height: height / stageBox.height,
    enabled: true, backing: null, angle: 0,
  }
}

function preset(id: CharacterId): Preset {
  return {
    version: 1, revision: 1, id, name: characterById(id).name,
    width: stageBox.width, height: stageBox.height,
    pivot: { x: (561 - stageBox.x) / stageBox.width, y: (498 - stageBox.y) / stageBox.height },
    layers: [
      { kind: 'preset', name: 'body', source: 'body' },
      { kind: 'preset', name: 'base', source: 'base' },
      { kind: 'preset', name: 'front', source: id === 'cat' ? 'front' : 'overlay' },
    ],
    face: {
      left: builtInRegion(467, 491, 183, 130),
      right: builtInRegion(684, 486, 183, 130),
      mouth: builtInRegion(583, 580, 186, 128),
    },
    rules: [],
  }
}

export const presets = new Map(characters.map(({ id }) => [id, preset(id)]))

export function artBox({ width, height }: Pick<CustomCharacter, 'width' | 'height'>) {
  // Оставляем поля для поворота и смещения головы.
  const scale = Math.min(640 / width, 625 / height)
  return {
    x: 548 - width * scale / 2, y: 545 - height * scale / 2,
    width: width * scale, height: height * scale, scale,
  }
}

export function project(box: typeof stageBox, point: Point) {
  return { x: box.x + point.x * box.width, y: box.y + point.y * box.height }
}

export function featureBox(box: typeof stageBox, area: Region) {
  return {
    ...project(box, area), width: area.width * box.width, height: area.height * box.height,
    angle: area.angle, enabled: area.enabled, backing: area.backing,
  }
}

export function customLayout(character: CustomCharacter) {
  const box = artBox(character)
  const region = (key: Feature) => featureBox(box, character.face[key])
  return {
    box, pivot: project(box, character.pivot),
    left: region('left'), right: region('right'), mouth: region('mouth'),
  }
}

export type Layout = ReturnType<typeof customLayout>
export const layouts = new WeakMap<SVGSVGElement, Layout>()

export function poseWithinStage(layout: Layout, roll: number, x: number, y: number) {
  const { width, height } = layout.box
  const cos = Math.cos(roll)
  const sin = Math.sin(roll)
  const dx = 548 - layout.pivot.x
  const dy = 545 - layout.pivot.y
  const rotatedX = Math.abs(width * cos) + Math.abs(height * sin)
  const rotatedY = Math.abs(height * cos) + Math.abs(width * sin)
  const marginX = Math.max(0, (stageBox.width - rotatedX) / 2)
  const marginY = Math.max(0, (stageBox.height - rotatedY) / 2)
  const offsetX = dx * (cos - 1) - dy * sin
  const offsetY = dy * (cos - 1) + dx * sin
  return {
    x: Math.max(-marginX, Math.min(marginX, x + offsetX)) - offsetX,
    y: Math.max(-marginY, Math.min(marginY, y + offsetY)) - offsetY,
  }
}
