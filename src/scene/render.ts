import type { FaceMeasurement, FacePose } from '../core/face'
import { restingPose as neutral } from '../core/faceTransition'
import type { Settings } from '../core/settings'
import { Cutout, type FragmentLayout } from './cutout'
import { SceneReactions } from '../reactions/scene'
import { layouts, poseWithinStage, presets, project, stageBox } from '../art/geometry'
import { vectorFaces } from '../svg-face/view'

export type Drawing = { pose: FacePose; shake: number; time: number }

function set(element: Element, attribute: string, value: string) {
  if (element.getAttribute(attribute) !== value) {
    element.setAttribute(attribute, value)
  }
}

function eyelid(eye: Element, lid: Element, brow: Element, blink: number, smile: number) {
  // При подмигивании коэффициент заметно ниже, чем при закрытии обоих глаз.
  const close = Math.min(1, Math.max(0, (blink - 0.07) / 0.45))
  const shut = close > 0.83
  const height = Math.max(0.03, 1 - close * 0.97 - smile * 0.08)
  set(eye, 'transform', 'translate(0 ' + (close * 21).toFixed(2) + ') scale(1 ' + height.toFixed(3) + ')')
  set(eye, 'visibility', shut ? 'hidden' : 'visible')
  set(lid, 'visibility', shut ? 'visible' : 'hidden')
  set(brow, 'transform', 'translate(0 ' + (close * 8 - smile * 10).toFixed(2) + ')')
}

// Ограничение для крайних положений ушей в координатах viewBox.
export function headOffsetY(y: number, roll: number) {
  const top = 498 - 315 * Math.cos(roll) - 234 * Math.abs(Math.sin(roll))
  return Math.max(y * 440, 142 - top)
}

export function createScene(root: SVGSVGElement) {
  const reactions = new SceneReactions(root)
  const pivot = project(stageBox, presets.get('cat')!.pivot)
  const get = (id: string) => root.querySelector('#' + id)!
  const performer = get('performer')
  const head = get('head')
  const features = get('features')
  const inserts = root.querySelector<SVGForeignObjectElement>('#inserts')!
  const masks = new Cutout(inserts)
  const eyeLeft = get('eye-left')
  const eyeRight = get('eye-right')
  const lidLeft = get('lid-left')
  const lidRight = get('lid-right')
  const browLeft = get('brow-left')
  const browRight = get('brow-right')
  const lips = get('lip-edge')
  const opening = get('mouth-opening')
  const tongue = get('tongue-shape')
  let live = false
  let drawing: Drawing = { pose: neutral, shake: 0, time: 0 }

  function mouth(jaw: number, left: number, right: number) {
    const height = Math.round(94 * Math.min(1, jaw * 1.22))
    const l = Math.round(55 + left * 12)
    const r = Math.round(55 + right * 12)
    const yl = Math.round(4 - 15 * left)
    const yr = Math.round(4 - 15 * right)
    const simple = root.dataset.character === 'potato'
    const curve = simple ? 'M-' + l + ' ' + yl + 'Q0 26 ' + r + ' ' + yr :
      'M-' + l + ' ' + yl + 'C-' + (l + 2) + ' ' + (yl + 20) + ' -19 20 0 0' +
      'C19 20 ' + (r + 2) + ' ' + (yr + 20) + ' ' + r + ' ' + yr
    set(lips, 'd', curve)
    set(opening, 'display', height > 2 ? 'inline' : 'none')
    set(tongue, 'display', height > 2 ? 'inline' : 'none')
    if (height <= 2) return

    const bottom = 11 + height * 0.88
    // Верх рта повторяет обе кривые улыбки, в том числе при асимметричной мимике.
    const t = 0.37 + height * 0.004
    const side = (sign: number, width: number, tip: number) => {
      const a = 19 * t
      const b = 2 * a * (1 - t) + (width + 2) * t * t
      const c = 3 * a * (1 - t) ** 2 + 3 * (width + 2) * t ** 2 * (1 - t) + width * t ** 3
      const h = 20 * t
      const j = 2 * h * (1 - t) + (tip + 20) * t * t
      const k = 3 * h * (1 - t) ** 2 + 3 * (tip + 20) * t ** 2 * (1 - t) + tip * t ** 3
      return [
        [sign * a, h].join(' '),
        [sign * b, j].join(' '),
        [sign * c, k].join(' '),
      ]
    }
    const start = side(-1, l, yl)
    const end = side(1, r, yr)
    const half = 13 + height * 0.19
    set(opening, 'd', simple ? curve + 'C' + r + ' ' + bottom + ' -' + l + ' ' + bottom + ' -' + l + ' ' + yl + 'Z' :
      'M0 0 C' + start.join(' ') + ' Q-' + half + ' ' + bottom + ' 0 ' + bottom +
      ' Q' + half + ' ' + bottom + ' ' + end[2] + ' C' + end[1] + ' ' + end[0] + ' 0 0Z')
    set(tongue, 'transform', 'translate(0 ' + (11 + height * 0.23) + ') scale(1 ' + (height / 94) + ') translate(0 -32)')
  }

  function paint(pose: FacePose, shake = 0, time = 0) {
    drawing = { pose, shake, time }
    const dx = shake * 10 * Math.sin(time / 10)
    const dy = -shake * 13 + shake * 9 * Math.sin(time / 14)
    const angle = (pose.roll * 180 / Math.PI).toFixed(2)
    const layout = layouts.get(root)
    const p = layout?.pivot ?? pivot
    const { x, y } = layout
      ? poseWithinStage(layout, pose.roll, pose.x * 480, pose.y * 440)
      : { x: pose.x * 480, y: headOffsetY(pose.y, pose.roll) }
    const face = vectorFaces.get(root)
    const tx = x + (face?.split ? dx : 0)
    const ty = y + (face?.split ? dy : 0)
    const movement = 'translate(' + tx.toFixed(2) + ' ' + ty.toFixed(2) + ') rotate(' + angle + ' ' + p.x + ' ' + p.y + ')'
    set(performer, 'transform', face?.split ? 'translate(0 0)' : 'translate(' + dx.toFixed(2) + ' ' + dy.toFixed(2) + ')')
    set(head, 'transform', movement)
    face?.paint(pose, live, tx || ty || pose.roll ? movement : '')
    if (live) return

    eyelid(eyeLeft, lidLeft, browLeft, pose.blinkLeft, pose.smileLeft)
    eyelid(eyeRight, lidRight, browRight, pose.blinkRight, pose.smileRight)
    mouth(pose.jaw, pose.smileLeft, pose.smileRight)
  }

  function showMask(value: boolean) {
    if (live === value) return

    live = value
    set(inserts, 'visibility', live ? 'visible' : 'hidden')
    set(features, 'display', live ? 'none' : 'inline')
    const philtrum = get('philtrum')
    if (philtrum) set(philtrum, 'display', live ? 'none' : 'inline')
    if (live) {
      set(browLeft, 'transform', 'translate(0 0)')
      set(browRight, 'transform', 'translate(0 0)')
    } else {
      masks.clear()
    }
  }

  function clear() {
    reactions.reset()
    showMask(false)
    paint(neutral)
  }

  clear()
  return {
    clear,
    reactions,
    drawing: () => drawing,
    replay(frame: Drawing, mask?: CanvasImageSource) {
      if (mask) masks.load(mask)
      showMask(!!mask)
      paint(frame.pose, frame.shake, frame.time)
    },
    voice(jaw: number, blink: number, shake: number, time: number) {
      showMask(false)
      paint({ ...neutral, blinkLeft: blink, blinkRight: blink, jaw }, shake, time)
    },
    pose(pose: FacePose) {
      paint(pose)
    },
    unmask() {
      if (!live) return

      showMask(false)
      paint(drawing.pose, drawing.shake, drawing.time)
    },
    fragments(pose: FacePose, image: CanvasImageSource, layout?: FragmentLayout) {
      masks.fragments(image, layout)
      showMask(true)
      paint(pose)
    },
    cutout(face: FaceMeasurement, image: CanvasImageSource, settings: Settings) {
      masks.draw(image, face.crops, settings)
      if (!live) {
        showMask(true)
        paint(drawing.pose, drawing.shake, drawing.time)
      }
    },
  }
}
