import { lifetime } from '../core/frames'
import { isCharacter } from '../core/characters'
import { dress } from '../scene/character'
import { createScene } from '../scene/render'
import type { SceneFrame } from './protocol'

export function createReceiver(root: SVGSVGElement, scene = createScene(root)) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let current: SceneFrame | undefined
  let decoded: HTMLImageElement | undefined
  let serial = 0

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
  }

  function receive(frame: SceneFrame) {
    if (!isCharacter(frame.character) || Date.now() - frame.captured >= lifetime) {
      clear()
      return
    }

    if (frame.mode !== current?.mode) clear()
    dress(root, frame.character)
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

  return { receive, clear }
}
