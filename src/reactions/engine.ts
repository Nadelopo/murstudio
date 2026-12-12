import type { FacePose } from '../core/face'
import type { ReactionEvent, ReactionRule } from './rules'

export type Signals = Record<ReactionEvent, number>
export type Effect = {
  target: string
  x: number
  y: number
  degrees: number
  scale: number
  opacity: number
}

type Trigger = {
  high: boolean
  start: number
}

export const thresholds: Signals = {
  speech: .2, shout: .5, blink: .45, wink: .45, smile: .5, mouthOpen: .3,
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function unit(value: number) {
  return Number.isFinite(value) ? clamp(value, 0, 1) : 0
}

export function signals(pose: FacePose, audio?: Pick<Signals, 'speech' | 'shout'>): Signals {
  const left = unit(pose.blinkLeft)
  const right = unit(pose.blinkRight)
  const blink = Math.min(left, right)

  return {
    speech: unit(audio?.speech ?? 0),
    shout: unit(audio?.shout ?? 0),
    blink,
    wink: !audio && blink <= .2 ? Math.abs(left - right) : 0,
    smile: (unit(pose.smileLeft) + unit(pose.smileRight)) / 2,
    mouthOpen: unit(pose.jaw),
  }
}

function pulse(progress: number) {
  return progress > 0 && progress < 1 ? .5 - .5 * Math.cos(2 * Math.PI * progress) : 0
}

function strength(rule: ReactionRule, trigger: Trigger, value: number, now: number) {
  if (rule.mode === 'continuous') {
    const min = rule.threshold ?? 0
    return min === 1 ? Number(value === 1) : Math.max(0, (value - min) / (1 - min))
  }

  const threshold = rule.threshold ?? thresholds[rule.on]
  const duration = rule.durationMs ?? 300
  const cooldown = Math.max(duration, rule.cooldownMs ?? 800)
  if (value <= threshold * .75) {
    trigger.high = false
  } else if (!trigger.high && value >= threshold) {
    // Даже во время паузы расходуем фронт сигнала. Удержание не создаёт очередь.
    trigger.high = true
    if (now - trigger.start >= cooldown) {
      trigger.start = now
    }
  }

  return pulse((now - trigger.start) / duration)
}

function identity(target: string): Effect {
  return { target, x: 0, y: 0, degrees: 0, scale: 1, opacity: 1 }
}

function add(effect: Effect, rule: ReactionRule, amount: number) {
  switch (rule.action) {
    case 'jump':
      effect.y -= rule.height * amount
      break
    case 'move':
      effect.x += rule.x * amount
      effect.y += rule.y * amount
      break
    case 'rotate':
      effect.degrees += rule.degrees * amount
      break
    case 'scale':
      effect.scale += (rule.factor - 1) * amount
      break
    case 'opacity':
      effect.opacity += (rule.value - 1) * amount
      break
  }
}

function combine(values: Iterable<Effect>) {
  const effects: Effect[] = []
  for (const effect of values) {
    // Ограничиваем итог, чтобы противоположные движения взаимно гасились независимо от порядка.
    effect.x = clamp(effect.x, -60, 60)
    effect.y = clamp(effect.y, -60, 60)
    effect.degrees = clamp(effect.degrees, -25, 25)
    effect.scale = clamp(effect.scale, .75, 1.25)
    effect.opacity = unit(effect.opacity)
    if (effect.x || effect.y || effect.degrees || effect.scale !== 1 || effect.opacity !== 1) {
      effects.push(effect)
    }
  }

  return effects
}

export class ReactionEngine {
  private readonly triggers: Trigger[]

  constructor(private readonly rules: readonly ReactionRule[]) {
    this.triggers = rules.map(() => ({ high: false, start: -Infinity }))
  }

  reset() {
    for (const trigger of this.triggers) {
      trigger.start = -Infinity
      trigger.high = false
    }
  }

  step(input: Signals, now: number): Effect[] {
    if (!this.rules.length || !Number.isFinite(now)) {
      return []
    }

    const targets = new Map<string, Effect>()
    for (const [index, rule] of this.rules.entries()) {
      const amount = strength(rule, this.triggers[index], unit(input[rule.on]), now)
      if (!amount) continue

      const target = targets.get(rule.target) ?? identity(rule.target)
      add(target, rule, amount)
      targets.set(rule.target, target)
    }

    return combine(targets.values())
  }

  preview(ruleIndex: number, progress: number): Effect[] {
    const rule = this.rules[ruleIndex]
    if (!rule) {
      return []
    }

    const target = identity(rule.target)
    add(target, rule, pulse(progress))
    return combine([target])
  }
}
