export type Metrics = {
  fps: number
  latency: number | null
  width: number
  height: number
}

export function emptyMetrics(): Metrics {
  return { fps: 0, latency: null, width: 0, height: 0 }
}

// Счётчик отрисовки. Даже если голова не двигается, такты сцены продолжаются.
export class PerformanceMeter {
  private start = 0
  private count = 0
  private latest = emptyMetrics()

  constructor(private readonly display: (metrics: Metrics) => void) {}

  reset(now: number) {
    this.start = now
    this.count = 0
    this.latest = emptyMetrics()
    this.display({ ...this.latest })
  }

  sample(width: number, height: number, latency: number | null) {
    const changed = this.latest.width !== width || this.latest.height !== height ||
      (this.latest.latency === null) !== (latency === null)
    this.latest.width = width
    this.latest.height = height
    this.latest.latency = latency === null ? null : Math.max(0, Math.round(latency))
    if (changed) this.display({ ...this.latest })
  }

  tick(now: number) {
    const elapsed = now - this.start
    this.count++
    if (elapsed < 500) return

    this.latest.fps = Math.round(this.count * 1000 / elapsed)
    this.display({ ...this.latest })
    this.count = 0
    this.start = now
  }
}
