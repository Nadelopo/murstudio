import { describe, expect, it } from 'vitest'
import { demoFrame } from '../../src/core/demo'
import { FaceAnimator, measureFace, type FacePose } from '../../src/core/face'
import { ReactionEngine, signals } from '../../src/reactions/engine'
import type { ReactionRule } from '../../src/reactions/rules'

const neutral: FacePose = {
  x: 0, y: 0, roll: 0, blinkLeft: 0, blinkRight: 0, smileLeft: 0, smileRight: 0, jaw: 0,
}
const still = signals(neutral)
const smile = { ...still, smile: 1 }
const jump = { on: 'smile', target: 'hero', action: 'jump', height: 40 } as const
const ears = {
  on: 'shout', target: 'ears', action: 'rotate', degrees: 14, durationMs: 240, cooldownMs: 1200,
} as const

describe('События мимики и звука', () => {
  it('не выводит речь или крик из движения губ, различает улыбку и челюсть', () => {
    expect(signals({ ...neutral, jaw: 1, smileLeft: .9, smileRight: .3 })).toEqual({
      speech: 0, shout: 0, blink: 0, wink: 0, smile: .6, mouthOpen: 1,
    })
  })

  it('не считает автоматическое моргание подмигиванием даже при асимметрии или тишине', () => {
    const closed = { ...neutral, blinkLeft: 1, blinkRight: .95 }
    expect(signals(closed, { speech: .7, shout: 1 })).toMatchObject({
      speech: .7, shout: 1, blink: .95, wink: 0,
    })
    expect(signals({ ...closed, blinkRight: 0 }, { speech: 0, shout: 0 }).wink).toBe(0)
    expect(signals({ ...closed, blinkRight: .24 }).wink).toBe(0)
    expect(signals({ ...closed, blinkRight: .1 }).wink).toBeCloseTo(.9)
  })

  it.each([false, true])('обрабатывает демо обеих сторон и обоих глаз, зеркало %s', mirror => {
    const face = new FaceAnimator()
    const read = (ms: number) => signals(face.step(measureFace(demoFrame(ms).sample)!, ms, { mirror, smoothing: 35 }))
    expect(read(820).smile).toBe(1)
    expect(read(1900)).toMatchObject({ wink: 1, blink: 0 })
    expect(read(4140)).toMatchObject({ wink: 0, blink: 1 })
    expect(read(6530)).toMatchObject({ wink: 1, blink: 0 })
  })

  it('не допускает NaN или выход за пределы единичного диапазона', () => {
    expect(signals({ ...neutral, jaw: NaN, smileLeft: 2, smileRight: -2 }, { speech: Infinity, shout: 12 }))
      .toEqual({ ...still, smile: .5, shout: 1 })
  })
})

describe('Разовые эффекты', () => {
  it('выполняет поворот из примера за 240 мс с плавным возвратом независимо от частоты шагов', () => {
    const engine = new ReactionEngine([ears])
    expect(engine.step({ ...still, shout: .49 }, 100)).toEqual([])
    expect(engine.step({ ...still, shout: .5 }, 120)).toEqual([])
    expect(engine.step(still, 180)[0].degrees).toBeCloseTo(7)
    expect(engine.step(still, 240)).toEqual([
      { target: 'ears', degrees: 14, x: 0, y: 0, scale: 1, opacity: 1 },
    ])
    expect(engine.step(still, 300)[0].degrees).toBeCloseTo(7)
    expect(engine.step(still, 360)).toEqual([])
  })

  it('не ставит прыжки в очередь при непрерывной улыбке и разрешает новую после спада', () => {
    const engine = new ReactionEngine([jump])
    engine.step(smile, 0)
    expect(engine.step(smile, 150)[0].y).toBe(-40)
    for (let time = 300; time < 10000; time += 33) {
      expect(engine.step(smile, time)).toEqual([])
    }

    engine.step({ ...still, smile: .38 }, 10000)
    engine.step(smile, 10100)
    expect(engine.step(smile, 10250)).toEqual([])
    engine.step({ ...still, smile: .375 }, 10300)
    engine.step({ ...still, smile: .5 }, 10400)
    expect(engine.step(smile, 10550)[0].y).toBe(-40)
  })

  it('пропускает повторное пересечение во время паузы и не запускает отложенный прыжок', () => {
    const engine = new ReactionEngine([{ ...jump, threshold: .8 }])
    engine.step({ ...still, smile: .7 }, 0)
    expect(engine.step(still, 150)).toEqual([])
    engine.step(smile, 160)
    expect(engine.step(still, 310)[0].y).toBe(-40)
    engine.step(smile, 959)
    expect(engine.step(smile, 1110)).toEqual([])
    engine.step(still, 1120)
    engine.step(smile, 1130)
    expect(engine.step(still, 1280)[0].y).toBe(-40)
  })

  it('не обрывает эффект повтором даже с коротким cooldown, а reset убирает и эффект, и паузу', () => {
    const engine = new ReactionEngine([{ ...jump, durationMs: 600, cooldownMs: 100 }])
    engine.step(smile, 0)
    engine.step(still, 100)
    expect(engine.step(smile, 300)[0].y).toBe(-40)
    engine.reset()
    expect(engine.step(still, 301)).toEqual([])
    engine.step(smile, 310)
    expect(engine.step(smile, 610)[0].y).toBe(-40)
  })

  it('обрабатывает два правила на одном событии с независимыми таймерами', () => {
    const engine = new ReactionEngine([ears, { ...jump, on: 'shout', cooldownMs: 400 }])
    engine.step({ ...still, shout: 1 }, 0)
    expect(engine.step(still, 120)).toHaveLength(2)
    engine.step({ ...still, shout: 1 }, 400)
    expect(engine.step(still, 550)).toMatchObject([{ target: 'hero', y: -40 }])
    engine.step({ ...still, shout: 1 }, 1200)
    expect(engine.step(still, 1320)).toHaveLength(2)
  })
})

describe('Привязки, наложения и примерка', () => {
  it('сразу следует силе улыбки, порог отсекает слабые движения', () => {
    const turn = { on: 'smile', target: 'ears', mode: 'continuous', action: 'rotate', degrees: -20 } as const
    const engine = new ReactionEngine([turn, { ...turn, target: 'body', threshold: .5 }])
    expect(engine.step({ ...still, smile: .4 }, 0)).toMatchObject([{ target: 'ears', degrees: -8 }])
    expect(engine.step({ ...still, smile: .75 }, 60)).toMatchObject([
      { target: 'ears', degrees: -15 }, { target: 'body', degrees: -10 },
    ])
    expect(engine.step(still, 61)).toEqual([])
    const fullOnly = new ReactionEngine([{ ...turn, threshold: 1 }])
    expect(fullOnly.step({ ...still, smile: .999 }, 0)).toEqual([])
    expect(fullOnly.step(smile, 1)[0].degrees).toBe(-20)
  })

  it('складывает вклад каждого правила и ограничивает итог на каждом слое отдельно', () => {
    const base = { on: 'smile', mode: 'continuous', target: 'hero' } as const
    const rules: ReactionRule[] = [
      { ...base, action: 'move', x: 60, y: -20 },
      { ...base, action: 'rotate', degrees: -24 },
      { ...base, action: 'opacity', value: .4 },
      { ...base, action: 'scale', factor: 1.2 },
      { ...base, action: 'jump', height: 50 },
      { ...base, target: 'eyes', action: 'scale', factor: .8 },
      { ...base, target: 'eyes', action: 'move', x: -40, y: 60 },
    ]
    const engine = new ReactionEngine([...rules, ...rules, { ...base, action: 'rotate', degrees: 24 }])
    const result = engine.step(smile, 0)
    expect(result).toEqual([
      { target: 'hero', x: 60, y: -60, degrees: -24, opacity: 0, scale: 1.25 },
      { target: 'eyes', x: -60, y: 60, degrees: 0, opacity: 1, scale: .75 },
    ])
    expect(engine.step(still, 77)).toEqual([])
    expect(result[0].opacity).toBe(0)
  })

  it('показывает только выбранное правило, не меняя состояние основного показа', () => {
    const engine = new ReactionEngine([ears, { ...jump, mode: 'continuous' }])
    engine.step({ ...still, shout: 1 }, 0)
    expect(engine.preview(1, 0)).toEqual([])
    expect(engine.preview(1, .5)).toMatchObject([{ target: 'hero', y: -40 }])
    expect(engine.preview(1, 1)).toEqual([])
    expect(engine.preview(0, .5)).toMatchObject([{ target: 'ears', degrees: 14 }])
    expect(engine.preview(-1, .5)).toEqual([])
    expect(engine.preview(1, NaN)).toEqual([])
    expect(engine.step(still, 120)).toMatchObject([{ target: 'ears', degrees: 14 }])
  })
})
