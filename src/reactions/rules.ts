export const events = ['speech', 'shout', 'blink', 'wink', 'smile', 'mouthOpen'] as const
export const maxRules = 24
export const maxRulesBytes = 32 * 1024

export type ReactionEvent = typeof events[number]

type Timing =
  | { mode: 'continuous' }
  | {
    mode?: 'once'
    durationMs?: number
    cooldownMs?: number
  }

type Effect =
  | {
    action: 'jump'
    height: number
  }
  | {
    action: 'move'
    x: number
    y: number
  }
  | {
    action: 'rotate'
    degrees: number
  }
  | {
    action: 'scale'
    factor: number
  }
  | {
    action: 'opacity'
    value: number
  }

export type ReactionRule = Timing & Effect & {
  on: ReactionEvent
  target: string
  threshold?: number
}

type Fields = Record<string, unknown>

function dataValue(record: object, key: string | number): unknown {
  const property = Object.getOwnPropertyDescriptor(record, key)
  if (!property?.enumerable || !Object.hasOwn(property, 'value')) {
    throw new Error('Используйте обычные поля JSON без пропусков и геттеров.')
  }
  return property.value
}

function readFields(input: unknown): Fields {
  if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype) {
    throw new Error('Ожидается объект JSON.')
  }

  const fields: Fields = Object.create(null)
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== 'string') {
      throw new Error('Имя поля должно быть строкой.')
    }
    fields[key] = dataValue(input, key)
  }
  return fields
}

function number(fields: Fields, key: string, min: number, max: number, integer = false) {
  const value = fields[key]
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max ||
      (integer && !Number.isInteger(value))) {
    const format = integer ? 'целое число' : 'число'
    throw new Error('В поле ' + key + ' укажите ' + format + ' от ' + min + ' до ' + max + '.')
  }
  return value
}

function timing(fields: Fields): Timing {
  if (fields.mode === 'continuous') {
    return { mode: 'continuous' }
  }
  if (fields.mode !== 'once' && Object.hasOwn(fields, 'mode')) {
    throw new Error('В поле mode укажите once или continuous.')
  }

  const options: Timing = {}
  if (fields.mode === 'once') {
    options.mode = 'once'
  }
  if (Object.hasOwn(fields, 'durationMs')) {
    options.durationMs = number(fields, 'durationMs', 80, 2000, true)
  }
  if (Object.hasOwn(fields, 'cooldownMs')) {
    options.cooldownMs = number(fields, 'cooldownMs', 100, 10000, true)
  }
  return options
}

function effect(fields: Fields): Effect {
  const { action } = fields
  switch (action) {
    case 'jump':
      return { action, height: number(fields, 'height', 1, 60) }
    case 'move':
      return { action, x: number(fields, 'x', -60, 60), y: number(fields, 'y', -60, 60) }
    case 'rotate':
      return { action, degrees: number(fields, 'degrees', -25, 25) }
    case 'scale':
      return { action, factor: number(fields, 'factor', .75, 1.25) }
    case 'opacity':
      return { action, value: number(fields, 'value', 0, 1) }
    default:
      throw new Error('Допустимые действия в поле action — jump, move, rotate, scale и opacity.')
  }
}

function rule(fields: Fields, targets?: readonly string[]): ReactionRule {
  const on = events.find(event => event === fields.on)
  if (!on) {
    throw new Error('В поле on выберите событие из списка ' + events.join(', ') + '.')
  }
  const { target } = fields
  if (typeof target !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(target)) {
    throw new Error('В поле target укажите hero или имя группы SVG.')
  }
  if (targets && target !== 'hero' && !targets.includes(target)) {
    throw new Error('В рисунке нет слоя «' + target + '». Для всего персонажа укажите hero.')
  }

  const result: ReactionRule = { on, target, ...effect(fields), ...timing(fields) }
  if (Object.hasOwn(fields, 'threshold')) {
    result.threshold = number(fields, 'threshold', .05, 1)
  }
  for (const key of Object.keys(fields)) {
    if (!Object.hasOwn(result, key)) {
      throw new Error('Лишнее поле «' + key.slice(0, 40) + '».')
    }
  }
  return result
}

function validate(value: unknown, targets?: readonly string[]): ReactionRule[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw new Error('В описании персонажа нужен массив правил.')
  }
  if (value.length > maxRules) {
    throw new Error('Допустимо до ' + maxRules + ' правил на персонажа.')
  }
  if (Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error('В массиве правил есть пропуски или посторонние поля.')
  }

  const result: ReactionRule[] = []
  for (let index = 0; index < value.length; index++) {
    try {
      result.push(rule(readFields(dataValue(value, index)), targets))
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : 'Проверьте поля правила.'
      throw new Error('Правило ' + (index + 1) + '. ' + message)
    }
  }
  return result
}

export function readRules(value: unknown, targets: readonly string[]): ReactionRule[] {
  return validate(value, targets)
}

export function parseRules(text: string, targets: readonly string[]): ReactionRule[] {
  if (text.length > maxRulesBytes || new TextEncoder().encode(text).length > maxRulesBytes) {
    throw new Error('Размер JSON не должен превышать 32 КиБ.')
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new Error('Проверьте синтаксис JSON. Нужен массив правил или одно правило.')
  }
  return readRules(Array.isArray(value) ? value : [value], targets)
}

// Без списка слоёв набор можно подготовить до загрузки рисунка.
// При загрузке в сцену readRules проверяет цели по фактическим группам SVG.
export function defineRules(rules: readonly ReactionRule[], targets?: readonly string[]): ReactionRule[] {
  return validate(rules, targets)
}

export function serializeRules(rules: readonly ReactionRule[]): string {
  return JSON.stringify(defineRules(rules), null, 2)
}
