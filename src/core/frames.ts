export const lifetime = 300
const interval = 1000 / 15

// В маленьком кадре читаем каждый пиксель. Для HD ограничиваем копирование
// из видеопамяти и проход по буферу до 307 200 пикселей на один расчёт.
export function sampleSize(width: number, height: number) {
  const scale = Math.min(1, Math.sqrt(640 * 480 / (width * height)))
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  }
}

export class FrameFingerprint {
  private width = 0
  private height = 0
  private first = 0
  private second = 0

  changed(width: number, height: number, rgba: Uint32Array) {
    // Два независимых 32-битных отпечатка. Не сохраняем ни снимок, ни его миниатюру.
    let first = 0x811c9dc5
    let second = 0x9e3779b9
    for (let i = 0; i < rgba.length; i++) {
      first = Math.imul(first ^ rgba[i], 0x01000193)
      second = Math.imul(second + rgba[i], 0x85ebca77)
      second = (second << 13) | (second >>> 19)
    }

    if (this.width === width && this.height === height && this.first === first && this.second === second) {
      return false
    }

    this.width = width
    this.height = height
    this.first = first
    this.second = second
    return true
  }
}

// Номер поколения меняется при смене сцены, даже если Worker остаётся прежним.
// Слот занят до ответа. Пропущенные кадры не накапливаются.
export class FrameGate {
  private generation = 0
  private nextTime = 0
  private lastMediaTime = -1
  private pending?: {
    generation: number
    at: number
  }

  reset() {
    this.generation++
    this.nextTime = 0
  }

  accept(mediaTime: number, at: number) {
    if (mediaTime === this.lastMediaTime) {
      return false
    }

    this.lastMediaTime = mediaTime
    if (this.pending || at + 2 < this.nextTime) {
      return false
    }

    this.nextTime = Math.max(at, this.nextTime) + interval
    this.pending = { generation: this.generation, at }
    return true
  }

  finish(now: number) {
    const pending = this.pending
    this.pending = undefined

    if (!pending || this.generation !== pending.generation || now - pending.at >= lifetime) {
      return null
    }

    return pending.at
  }
}

export class Freshness {
  private timer?: ReturnType<typeof setTimeout>

  constructor(private readonly expire: () => void) {}

  update(at: number) {
    this.cancel()
    const left = lifetime - (performance.now() - at)
    if (left <= 0) {
      this.expire()
      return false
    }

    this.timer = setTimeout(this.expire, Math.ceil(left))
    return true
  }

  cancel() {
    clearTimeout(this.timer)
    this.timer = undefined
  }
}
