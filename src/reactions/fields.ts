import type { ReactionEvent, ReactionRule } from './rules'

export const labels: Record<ReactionEvent, string> = {
  speech: 'Речь',
  shout: 'Крик',
  blink: 'Моргание',
  wink: 'Подмигивание',
  smile: 'Улыбка',
  mouthOpen: 'Открытие рта',
}

export const actions = {
  jump: 'Прыжок', move: 'Сдвиг', rotate: 'Поворот', scale: 'Масштаб', opacity: 'Прозрачность',
}

type Parameter = {
  key: 'height' | 'x' | 'y' | 'degrees' | 'factor' | 'value'
  title: string
  min: number
  max: number
  step: number
  start: number
}

export const parameters: Record<ReactionRule['action'], Parameter[]> = {
  jump: [
    { key: 'height', title: 'Высота', min: 1, max: 60, step: 1, start: 42 },
  ],
  move: [
    { key: 'x', title: 'Сдвиг X', min: -60, max: 60, step: 1, start: 0 },
    { key: 'y', title: 'Сдвиг Y', min: -60, max: 60, step: 1, start: -24 },
  ],
  rotate: [
    { key: 'degrees', title: 'Угол, °', min: -25, max: 25, step: 1, start: 14 },
  ],
  scale: [
    { key: 'factor', title: 'Масштаб', min: .75, max: 1.25, step: .01, start: 1.12 },
  ],
  opacity: [
    { key: 'value', title: 'Непрозрачность', min: 0, max: 1, step: .01, start: .5 },
  ],
}

export function changeAction(rule: ReactionRule, action: ReactionRule['action']) {
  const value = { ...rule } as Record<string, unknown>
  for (const { key } of parameters[rule.action]) {
    delete value[key]
  }
  for (const { key, start } of parameters[action]) {
    value[key] = start
  }
  return { ...value, action }
}

export function changeMode(rule: ReactionRule, continuous: boolean) {
  const value = { ...rule } as Record<string, unknown>
  delete value.durationMs
  delete value.cooldownMs
  return { ...value, mode: continuous ? 'continuous' : 'once' }
}
