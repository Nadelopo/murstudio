// Считаем адрес TLS-соединения, без доверия к заголовкам прокси.
export class Attempts {
  private buckets = new Map<string, { started: number; count: number }>()

  constructor(private readonly max = 60) {}

  admit(ip: string, now: number) {
    let bucket = this.buckets.get(ip)
    if (!bucket || now - bucket.started >= 60_000) {
      this.sweep(now)
      if (this.buckets.size >= 2048) return false
      bucket = { started: now, count: 0 }
      this.buckets.set(ip, bucket)
    }
    return ++bucket.count <= this.max
  }

  sweep(now: number) {
    for (const [ip, bucket] of this.buckets) {
      if (now - bucket.started >= 60_000) this.buckets.delete(ip)
    }
  }
}
