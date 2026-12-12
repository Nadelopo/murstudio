import { leaseMs } from '../shared/protocol'

// Срок отсчитывается от запроса, а не от доставки ответа. Сильно
// задержанное подтверждение не может продлить уже отозванное право.
export class Lease {
  private issued = 0
  private acknowledged = 0
  private requests = new Map<number, number>()
  private deadline: number

  constructor(now: number) {
    this.deadline = now + leaseMs
  }

  request(now: number) {
    if (!Number.isFinite(now) || now >= this.deadline) return null
    const nonce = ++this.issued
    this.requests.set(nonce, now)
    return nonce
  }

  accept(nonce: number, now: number) {
    const sent = this.requests.get(nonce)
    if (!Number.isFinite(now) || sent === undefined || nonce <= this.acknowledged || now >= this.deadline ||
        sent > now || sent + leaseMs <= now) return false

    for (const id of this.requests.keys()) {
      if (id <= nonce) this.requests.delete(id)
    }
    this.acknowledged = nonce
    this.deadline = sent + leaseMs
    return true
  }

  remaining(now: number) {
    return Math.max(0, this.deadline - now)
  }

  active(now: number) {
    return this.acknowledged > 0 && now < this.deadline
  }
}
