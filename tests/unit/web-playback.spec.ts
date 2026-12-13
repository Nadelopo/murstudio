import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { playback } from '../../web/client/playback'

const start = { x: 0, y: 0, roll: 0, blinkLeft: 0, blinkRight: 0, jaw: 0, smileLeft: 0, smileRight: 0 }
const end = { ...start, blinkLeft: 1, x: 0.06, roll: 0.2, jaw: 1 }
const scene = { pose: vi.fn(), clear: vi.fn() }
let tick: FrameRequestCallback | undefined
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { tick = cb; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => { tick = undefined })
  vi.clearAllMocks()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('показывает промежуточный наклон без задержки моргания и челюсти', () => {
  const out = playback(scene)
  out.pose(start, 300)
  out.pose(end, 300)
  expect(scene.pose).toHaveBeenLastCalledWith({ ...end, x: 0.03, roll: 0.1 })
  vi.advanceTimersByTime(16)
  tick!(16)
  expect(scene.pose).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(18)
  tick!(34)
  expect(scene.pose).toHaveBeenLastCalledWith(end)
})

it('не возвращает старую позу после потери или задержки перерисовки', () => {
  const out = playback(scene)
  out.pose(start, 300)
  out.pose(end, 300)
  out.clear()
  expect(tick).toBeUndefined()
  out.pose(start, 290)
  out.pose(end, 290)
  vi.advanceTimersByTime(290)
  tick!(290)
  expect(scene.clear).toHaveBeenCalledTimes(2)
  expect(scene.pose).not.toHaveBeenCalledWith(end)
})

it('плавно уходит в покой и возвращается даже при частых новых снимках', () => {
  const out = playback(scene)
  out.pose(end, 300)
  vi.advanceTimersByTime(60)
  out.idle(end, 300)
  vi.advanceTimersByTime(90)
  tick!(150)
  expect(scene.pose).toHaveBeenLastCalledWith(expect.objectContaining({ jaw: .5, roll: .1 }))
  vi.advanceTimersByTime(90)
  tick!(240)
  expect(scene.pose).toHaveBeenLastCalledWith(start)
  out.pose(end, 540)
  expect(scene.pose).toHaveBeenLastCalledWith(start)
  vi.advanceTimersByTime(90)
  out.pose(end, 630)
  expect(scene.pose).toHaveBeenLastCalledWith(expect.objectContaining({ jaw: .5, roll: .1 }))
  vi.advanceTimersByTime(90)
  tick!(420)
  expect(scene.pose).toHaveBeenLastCalledWith(end)
  out.clear()
  expect(tick).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
})
