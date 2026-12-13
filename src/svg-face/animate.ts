import type { FacePose } from '../core/face'
import type { SvgFace } from './bindings'
import type { Bounds } from './geometry'
import { inverse, multiply, rotate, transformPoint, translate } from './matrix'

function signed(signal = 0, gain = 1) {
  return Math.max(-1, Math.min(1, signal * gain))
}

// Локальные оси черты в исходном viewBox. Несколько раздельных объектов
// могут двигаться в одной системе, сохраняя порядок и своих родителей.
export function axes(box: Bounds) {
  return multiply(translate(box.x, box.y), rotate(box.angle))
}

export function blinkMotion(blink: number) {
  const close = Math.max(0, Math.min(1, (blink - .07) / .45))
  const shut = close > .83
  return { shut, height: shut ? 0 : 1 - close / .86 }
}

export function browMotion(signal: number | undefined, sensitivity: number, width: number, left: boolean) {
  const lift = signed(signal, sensitivity)
  return { offset: -lift * width * .23, angle: lift * (left ? -9 : 9) }
}

// Запас перемещения берём по проекции зрачка в осях глаза.
// Если зрачок уже смещён художником, в разные стороны запас разный.
export function pupilTravel(eye: Bounds, pupil: Bounds) {
  const relative = inverse(axes(eye))!
  const center = transformPoint(relative, pupil)
  const angle = (pupil.angle - eye.angle) * Math.PI / 180
  const c = Math.abs(Math.cos(angle))
  const s = Math.abs(Math.sin(angle))
  const rx = Math.max(0, (eye.width - pupil.width * c - pupil.height * s) / 2)
  const ry = Math.max(0, (eye.height - pupil.width * s - pupil.height * c) / 2)

  return (pose: FacePose, settings: Pick<SvgFace, 'gazeSensitivity' | 'pupilRange'>) => {
    const dx = signed(pose.gazeX, settings.gazeSensitivity)
    const dy = signed(pose.gazeY, settings.gazeSensitivity)
    const range = settings.pupilRange / Math.max(1, Math.hypot(dx, dy))
    const x = range * dx * Math.max(0, rx - Math.sign(dx) * center.x)
    const y = range * dy * Math.max(0, ry - Math.sign(dy) * center.y)
    return { x, y }
  }
}

export function mouthMotion(pose: FacePose, box: Bounds, settings: SvgFace['mouth']) {
  const { smileLeft: left, smileRight: right } = pose
  const open = Math.min(1, Math.max(0, (pose.jaw - .02) * 1.25))
  const width = box.width
  const x = settings.offsetX * width
  const y = settings.offsetY * width
  const scale = 1 + .09 * (left + right)
  const half = width * scale / 2
  const height = width * settings.height * open
  const angle = (left - right) * 7
  const raised = (left + right) * width * .035
  const line = box.height < width * .03
  const smile = line && !!(left || right)
  // Две дуги с общими уголками. Тонкий штрих нельзя открыть растяжением.
  const start = -width * left * .13
  const end = -width * right * .13
  const top = 'M' + -half + ' ' + start + ' Q0 ' + raised + ' ' + half + ' ' + end
  const opening = open ? top + ' Q0 ' + (raised + height * 2) + ' ' + -half + ' ' + start + 'Z' : ''
  return { open, x, y, scale, angle, raised, smile, top, opening }
}
