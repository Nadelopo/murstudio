import { describe, expect, it } from 'vitest'
import { defineRules, parseRules, readRules, serializeRules } from '../../src/reactions/rules'

const ears = {
  on: 'shout', target: 'ears', action: 'rotate', degrees: 14, durationMs: 240, cooldownMs: 1200,
} as const

describe('Правила реакций персонажа', () => {
  it('ограничивает размер входного JSON в байтах UTF-8 и число правил с обеих сторон', () => {
    const text = '{"слой":"я"}'
    const long = text.padEnd(32768)
    expect(() => parseRules(long, [])).toThrow('32 КиБ')
    expect(parseRules('[]'.padEnd(32768), [])).toEqual([])
    expect(readRules(Array(24).fill(ears), ['ears'])).toHaveLength(24)
    expect(() => readRules(Array(25).fill(ears), ['ears'])).toThrow('24')
    expect(() => serializeRules(Array(25).fill(ears))).toThrow('24')
  })

  it('не исполняет выражения и не игнорирует лишние свойства, в том числе __proto__', () => {
    expect(() => parseRules('(() => [])()', [])).toThrow('JSON')
    expect(() => parseRules('{"on":', [])).toThrow('JSON')
    const malicious = '{"__proto__":{},' + JSON.stringify(ears).slice(1)
    expect(() => parseRules(malicious, ['ears'])).toThrow('Правило 1')
    expect(() => readRules([{ ...ears, constructor: 'bad' }], ['ears'])).toThrow('Правило 1')
    expect(() => readRules([Object.create(ears)], ['ears'])).toThrow('Правило 1')
    expect(() => readRules([Object.defineProperty({ ...ears }, 'bad', { value: 1 })], ['ears'])).toThrow('Правило 1')
    expect(() => readRules([{ ...ears, [Symbol('bad')]: 1 }], ['ears'])).toThrow('Правило 1')
  })

  it('не вызывает геттеры правил и массива при проверке или сериализации', () => {
    let called = false
    const get = () => {
      called = true
      return 14
    }
    const script = Object.defineProperty({ ...ears }, 'degrees', { get })
    expect(() => serializeRules([script])).toThrow('Правило 1')
    expect(() => readRules(Object.defineProperty([ears], '0', { get }), ['ears'])).toThrow('Правило 1')
    expect(called).toBe(false)
  })

  it('при чтении сохранённого персонажа требует плотный массив обычных объектов', () => {
    for (const data of [null, 1, ears, {}, [null], [[]], Array(2), [false], Object.assign([ears], { code: '' })]) {
      expect(() => readRules(data, ['ears'])).toThrow()
    }
    const source = [{ ...ears, degrees: 1 }]
    const result = readRules(source, ['ears'])
    source[0].degrees = 2
    expect(result[0]).toEqual({ ...ears, degrees: 1 })
  })

  it('проверяет все события, режимы, эффекты и точные границы чисел', () => {
    const rules = defineRules([
      { on: 'speech', target: 'hero', action: 'move', x: -60, y: 60, mode: 'continuous', threshold: .05 },
      { on: 'shout', target: 'hero', action: 'jump', height: 60, mode: 'once', durationMs: 2000, cooldownMs: 10000 },
      { on: 'wink', target: 'left-ear', action: 'scale', factor: .75, durationMs: 80, cooldownMs: 100 },
      { on: 'blink', target: 'face_2', action: 'opacity', value: 0, threshold: 1 },
      { on: 'smile', target: 'ears', action: 'rotate', degrees: -25, mode: 'continuous' },
      { on: 'mouthOpen', target: 'hero', action: 'jump', height: 1 },
      { on: 'mouthOpen', target: 'hero', action: 'opacity', value: 1 },
      { on: 'wink', target: 'hero', action: 'scale', factor: 1.25 },
      { ...ears, degrees: 25 },
    ])
    expect(parseRules(serializeRules(rules), ['left-ear', 'face_2', 'ears'])).toEqual(rules)
  })

  it('указывает номер правила и отсутствующее имя слоя, для PNG доступен только hero', () => {
    const hero = { ...ears, target: 'hero' }
    expect(defineRules([hero], [])).toEqual([hero])
    expect(() => readRules([hero, ears], [])).toThrow(/Правило 2.+слоя «ears»/)
    expect(() => parseRules(JSON.stringify(ears), ['Ears'])).toThrow('ears')
    expect(() => defineRules([{ ...ears, target: '#ears' }])).toThrow('target')
  })

  it.each([
    { on: 'talk' }, { on: 'toString' }, { target: '' }, { mode: 'loop' }, { mode: 'continuous' },
    { action: 'script' }, { action: 'jump' }, { degrees: null }, { degrees: '14' }, { degrees: Infinity },
    { degrees: 25.01 }, { degrees: -25.1 }, { threshold: NaN }, { threshold: 0 }, { threshold: 1.01 },
    { durationMs: 79 }, { durationMs: 80.5 }, { durationMs: 2001 }, { cooldownMs: 99 },
    { cooldownMs: 10001 }, { cooldownMs: 123.4 }, { x: 5 }, { source: 'mic' }, { script: '' },
  ])('отказывает при неверном поле %j', patch => {
    expect(() => readRules([ears, { ...ears, ...patch }], ['ears'])).toThrow('Правило 2')
  })

  it.each([
    { action: 'jump', height: 0 }, { action: 'jump', height: 61 },
    { action: 'move', x: -61, y: 0 }, { action: 'move', x: 0, y: 61 },
    { action: 'move', x: 1 }, { action: 'move', x: 1, y: 1, degrees: 0 },
    { action: 'scale', factor: .74 }, { action: 'scale', factor: 1.26 },
    { action: 'opacity', value: -1 }, { action: 'opacity', value: 1.1 },
  ])('проверяет поля отдельного действия %j', action => {
    expect(() => readRules([{ on: 'blink', target: 'hero', ...action }], [])).toThrow('Правило 1')
  })

  it('принимает правило из примера и сохраняет формат массива при обмене с TypeScript', () => {
    const rules = defineRules([ears])
    expect(parseRules(JSON.stringify(ears), ['ears'])).toEqual(rules)
    expect(JSON.parse(serializeRules(rules))).toEqual([ears])
    expect(readRules(rules, ['ears'])).toEqual([ears])
    expect(parseRules('[]', [])).toEqual([])
  })
})
