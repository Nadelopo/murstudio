import type { FacePose } from '../../src/core/face'
import { FaceTransition } from '../../src/core/faceTransition'

// Трекер присылает до 15 результатов в секунду. На каждый результат
// рисуем два положения головы. Моргание и рот обновляем сразу.
export function playback(scene: { pose(value: FacePose): void; clear(): void }) {
  const transition = new FaceTransition()
  let latest: FacePose | undefined
  let raf = 0
  let deadline: ReturnType<typeof setTimeout> | undefined

  function suspend() {
    cancelAnimationFrame(raf)
    clearTimeout(deadline)
    latest = undefined
  }

  function clear() {
    suspend()
    transition.reset()
    scene.clear()
  }

  function draw(value: FacePose) {
    latest = value
    scene.pose(value)
  }

  function idle(visible: FacePose, expires: number) {
    suspend()
    const now = performance.now()
    transition.lose(visible, now, expires)
    // В фоновой вкладке следующий кадр может опоздать за срок жизни позы.
    deadline = setTimeout(rest, Math.max(0, Math.ceil(expires - now)))
    function rest() {
      const pose = transition.idle(performance.now())
      if (pose) draw(pose)
      if (transition.moving) raf = requestAnimationFrame(rest)
      else clearTimeout(deadline)
    }
    rest()
  }

  function pose(value: FacePose, expires: number, withImage?: (pose: FacePose) => void) {
    cancelAnimationFrame(raf)
    clearTimeout(deadline)
    const now = performance.now()
    if (now >= expires) {
      clear()
      return
    }

    // При возврате обновляем цель, сохраняя общее время перехода. Если
    // есть вырезы, двигаем только позу от того же снимка, пока он виден.
    const current = transition.track(value, now)
    if (withImage || transition.moving) {
      if (withImage) {
        latest = undefined
        withImage(current)
      } else draw(current)

      function resume() {
        const time = performance.now()
        if (time >= expires) return
        const next = transition.track(value, time)
        if (withImage) scene.pose(next)
        else draw(next)
        if (transition.moving) raf = requestAnimationFrame(resume)
      }
      if (transition.moving) raf = requestAnimationFrame(resume)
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

  return { clear, pose, idle }
}
