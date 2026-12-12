import { lifetime } from '../core/frames'
import { isCharacter, type CharacterId } from '../core/characters'
import { dress, wear } from '../scene/character'
import type { ArtNotice } from '../art/model'
import { createScene } from '../scene/render'
import type { SceneFrame } from './protocol'

export function createReceiver(root: SVGSVGElement, scene = createScene(root)) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let current: SceneFrame | undefined
  let decoded: HTMLImageElement | undefined
  let serial = 0
  let artRevision = 0
  let custom = false
  let preset: CharacterId = 'cat'

  function select(id: CharacterId) {
    preset = id
    if (!custom) {
      dress(root, id)
    }
  }

  function wardrobe(value: ArtNotice) {
    if (value.preset) {
      preset = value.preset
    }
    if (value.revision === artRevision && value.active === custom) return

    clear()
    artRevision = value.revision
    custom = value.active
    scene.reactions.configure(value.presetRules)
    if (value.active && value.character) {
      wear(root, value.character)
    } else {
      dress(root, preset)
    }
    scene.clear()
  }

  function clear() {
    clearTimeout(timer)
    serial++
    current = undefined
    decoded = undefined
    scene.clear()
  }

  function display(frame: SceneFrame, image?: HTMLImageElement) {
    const left = lifetime - (Date.now() - frame.captured)
    if (left <= 0) {
      clear()
      return
    }

    clearTimeout(timer)
    timer = setTimeout(clear, Math.min(left, lifetime))
    scene.replay(frame.drawing, image)
    scene.reactions.replay(frame.reactions?.effects)
  }

  function receive(frame: SceneFrame) {
    if ((frame.artRevision ?? 0) !== artRevision) return
    if (!isCharacter(frame.character) || Date.now() - frame.captured >= lifetime) {
      clear()
      return
    }

    if (frame.mode !== current?.mode) clear()
    select(frame.character)
    const previous = current
    current = frame
    if (!frame.masked || frame.mode !== 'cutout') {
      serial++
      decoded = undefined
      display(frame)
      return
    }

    if (frame.captured !== previous?.captured) decoded = undefined
    if (decoded) {
      scene.pose(frame.drawing.pose)
      scene.reactions.replay(frame.reactions?.effects)
      return
    }

    if (!frame.mask?.startsWith('data:image/webp;base64,')) return

    const ticket = ++serial
    decoded = undefined
    const image = new Image()
    image.onload = () => {
      if (serial !== ticket || current?.captured !== frame.captured) return
      decoded = image
      display(current, image)
    }
    image.onerror = () => {
      if (serial === ticket) clear()
    }
    image.src = frame.mask
  }

  return { receive, clear, select, wardrobe }
}
