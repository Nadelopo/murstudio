import { lifetime } from '../core/frames'
import { isCharacter, type CharacterId } from '../core/characters'
import { dress, wear } from '../scene/character'
import type { ArtNotice } from '../art/model'
import { createScene } from '../scene/render'
import { isFacePose, type SceneFrame } from './protocol'

export function createReceiver(root: SVGSVGElement, scene = createScene(root)) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let current: SceneFrame | undefined
  let visibleMask: number | undefined
  let serial = 0
  let artRevision = 0
  let custom = false
  let preset: CharacterId = 'cat'

  function select(id: CharacterId) {
    preset = id
    if (!custom) {
      // При смене встроенного героя ревизия рисунка не меняется.
      // Не оставляем декодер предыдущей маски до следующего кадра.
      if (current && current.character !== id) {
        clear()
      }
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
    visibleMask = undefined
    scene.clear()
  }

  function expire() {
    // У маски и последней числовой позы разные сроки. Повторяем готовую
    // фазу эффектов без сброса и повторной обработки жеста.
    if (visibleMask !== undefined && current && current.captured > visibleMask) {
      display(current)
    } else {
      clear()
    }
  }

  function display(frame: SceneFrame, image?: HTMLImageElement) {
    const left = lifetime - (Date.now() - frame.captured)
    if (left <= 0) {
      clear()
      return
    }

    clearTimeout(timer)
    visibleMask = image ? frame.captured : undefined
    timer = setTimeout(expire, Math.min(left, lifetime))
    scene.replay(frame.drawing, image)
    scene.reactions.replay(frame.reactions?.effects)
  }

  function receive(frame: SceneFrame) {
    if ((frame.artRevision ?? 0) !== artRevision) return
    const age = Date.now() - frame.captured
    if (!isCharacter(frame.character) || !isFacePose(frame.drawing?.pose) ||
        !Number.isSafeInteger(frame.captured) || age < 0 || age >= lifetime) {
      clear()
      return
    }

    if (frame.mode !== current?.mode) {
      clear()
    }
    select(frame.character)
    current = frame
    if (!frame.masked || frame.mode !== 'cutout') {
      serial++
      display(frame)
      return
    }

    if (visibleMask === frame.captured) {
      scene.pose(frame.drawing.pose)
      scene.reactions.replay(frame.reactions?.effects)
      return
    }

    // Пока есть свежая пара, оставляем её целиком. В отсутствие пары
    // рисуем мимику сразу, даже при сбое загрузки или декодирования WebP.
    if (visibleMask === undefined || Date.now() - visibleMask >= lifetime) {
      display(frame)
    }
    if (!frame.mask?.startsWith('data:image/webp;base64,')) return

    const ticket = ++serial
    const image = new Image()
    image.onload = () => {
      if (serial !== ticket || current?.captured !== frame.captured) return
      display(current, image)
    }
    image.src = frame.mask
  }

  return { receive, clear, select, wardrobe }
}
