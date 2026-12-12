import type { FacePose } from '../../src/core/face'

// Трекер присылает до 15 результатов в секунду. На каждый результат
// рисуем два положения головы. Моргание и рот обновляем сразу.
export function playback(scene: { pose(value: FacePose): void; clear(): void }) {
  let latest: FacePose | undefined
  let raf = 0

  function suspend() {
    cancelAnimationFrame(raf)
    latest = undefined
  }

  function clear() {
    suspend()
    scene.clear()
  }

  function draw(value: FacePose) {
    latest = value
    scene.pose(value)
  }

  function pose(value: FacePose, expires: number) {
    cancelAnimationFrame(raf)
    const now = performance.now()
    if (now >= expires) {
      clear()
      return
    }

    if (!latest || expires - now <= 35 ||
      (value.x === latest.x && value.y === latest.y && value.roll === latest.roll)) {
      draw(value)
      return
    }

    draw({
      ...value,
      x: (latest.x + value.x) / 2,
      y: (latest.y + value.y) / 2,
      roll: (latest.roll + value.roll) / 2,
    })
    const due = now + 1000 / 30
    function finish() {
      const time = performance.now()
      if (time >= expires) clear()
      else if (time + 1 >= due) draw(value)
      else raf = requestAnimationFrame(finish)
    }
    raf = requestAnimationFrame(finish)
  }

  return { clear, pose, suspend }
}
