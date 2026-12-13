import type { FacePose } from './face'

export const restingPose: FacePose = {
  x: 0, y: 0, roll: 0, blinkLeft: 0, blinkRight: 0, smileLeft: 0, smileRight: 0, jaw: 0,
}

const duration = 180

// Интерполируем только рисунок. Снимки, калибровка и распознавание жестов
// используют исходные данные и не получают промежуточную позу как новый кадр.
export class FaceTransition {
  private missing = false
  private from?: FacePose
  private start = 0
  private end = 0

  get moving() {
    return !!this.from
  }

  reset() {
    this.missing = false
    this.from = undefined
  }

  lose(visible: FacePose, now: number, expires: number) {
    if (this.missing) return
    this.missing = true
    this.from = visible
    this.start = now
    this.end = Math.min(now + duration, expires)
  }

  idle(now: number) {
    if (this.missing) return this.blend(restingPose, now)
  }

  track(target: FacePose, now: number) {
    if (this.missing) {
      this.from = this.blend(restingPose, now)
      this.missing = false
      this.start = now
      this.end = now + duration
    }
    return this.blend(target, now)
  }

  private blend(target: FacePose, now: number): FacePose {
    const from = this.from
    if (!from || now >= this.end) {
      this.from = undefined
      return target
    }
    if (now <= this.start) return from

    const t = (now - this.start) / (this.end - this.start)
    const weight = t * t * (3 - 2 * t)
    const mix = (key: keyof FacePose) => (from[key] ?? 0) * (1 - weight) + (target[key] ?? 0) * weight
    return {
      x: mix('x'), y: mix('y'), roll: mix('roll'), jaw: mix('jaw'),
      blinkLeft: mix('blinkLeft'), blinkRight: mix('blinkRight'),
      smileLeft: mix('smileLeft'), smileRight: mix('smileRight'),
      browLeft: mix('browLeft'), browRight: mix('browRight'), gazeX: mix('gazeX'), gazeY: mix('gazeY'),
    }
  }
}
