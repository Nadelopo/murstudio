export type VoiceSettings = {
  threshold: number
  sensitivity: number
}

const shoutHoldMs = 120
const shakeMs = 180
const cooldownMs = 1200
const maxGapMs = 250

function unit(value: number) {
  return Math.min(1, Math.max(0, value))
}

export function rms(samples: Float32Array) {
  if (!samples.length) {
    return 0
  }

  let sum = 0
  for (const sample of samples) {
    sum += sample * sample
  }

  return Number.isFinite(sum) ? Math.sqrt(sum / samples.length) : 0
}

function blinkAt(elapsed: number) {
  // Два моргания за цикл. Закрытие века быстрее открытия.
  const phase = elapsed % 7500
  const t = phase < 4500 ? phase - 2950 : phase - 6870
  return unit(Math.min(t / 55, (190 - t) / 85))
}

function demoDb(elapsed: number) {
  const t = elapsed % 8000
  if ((t >= 4200 && t < 4640) || t >= 7500) {
    return -Infinity
  }
  if (t >= 7100) {
    return -6
  }
  if (t >= 4640 && t < 5230) {
    return -34 + 4 * Math.cos(t / 50)
  }

  return -20 + 5.5 * Math.cos(t / 57) + 2.5 * Math.sin(t / 129)
}

// Демо проходит через тот же анализ RMS, что и микрофон, без воспроизведения звука.
const wave = Float32Array.from({ length: 512 }, (_, i) => Math.SQRT2 * Math.sin(i * Math.PI / 64))

export class VoiceAnimator {
  private readonly buffer = new Float32Array(wave.length)
  private demoStart?: number
  private start?: number
  private previous?: number
  private loudSince?: number
  private lastShake = -Infinity
  private jaw = 0

  reset() {
    this.demoStart = undefined
    this.start = undefined
    this.previous = undefined
    this.loudSince = undefined
    this.lastShake = -Infinity
    this.jaw = 0
  }

  demo(now: number) {
    this.demoStart ??= now
    const amplitude = 10 ** (demoDb(now - this.demoStart) / 20)
    for (let i = 0; i < wave.length; i++) {
      this.buffer[i] = wave[i]! * amplitude
    }

    return this.buffer
  }

  step(samples: Float32Array, now: number, settings: VoiceSettings) {
    const dt = this.previous === undefined ? 1000 / 30 : now - this.previous
    this.start ??= now
    this.previous = now

    const db = 20 * Math.log10(rms(samples))
    const range = Math.max(10, -9 - settings.threshold)
    const gain = 2 ** ((settings.sensitivity - 65) / 44)
    const target = unit((db - settings.threshold) * gain / range)

    // Постоянные времени не зависят от частоты отрисовки.
    const tau = target > this.jaw ? 38 : 65
    this.jaw += (target - this.jaw) * (1 - Math.exp(-Math.max(0, dt) / tau))
    if (this.jaw < 0.005 && target === 0) {
      this.jaw = 0
    }

    const loud = db >= -11 && db > settings.threshold
    if (dt > maxGapMs || !loud) {
      this.loudSince = undefined
    }
    if (loud) {
      this.loudSince ??= now
      if (now - this.loudSince >= shoutHoldMs && now - this.lastShake >= cooldownMs) {
        this.lastShake = now
      }
    }

    return {
      jaw: this.jaw,
      speech: target,
      shout: this.loudSince !== undefined && now - this.loudSince >= shoutHoldMs ? 1 : 0,
      blink: blinkAt(now - this.start),
      shake: unit(1 - (now - this.lastShake) / shakeMs),
      level: unit((db + 75) / 75),
    }
  }
}
