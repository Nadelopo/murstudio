import { afterEach, expect, it, vi } from 'vitest'
import { FrameFingerprint, FrameGate, Freshness, sampleSize } from '../../src/core/frames'

afterEach(() => {
  vi.useRealTimers()
})

it('проверяет все пиксели кадра 640×480 и ограничивает затраты на больших разрешениях', () => {
  expect(sampleSize(640, 480)).toEqual({ width: 640, height: 480 })
  expect(sampleSize(192, 108)).toEqual({ width: 192, height: 108 })
  for (const [width, height] of [[1920, 1080], [1080, 1920], [3840, 2160]]) {
    const sample = sampleSize(width, height)
    expect(sample.width * sample.height).toBeLessThanOrEqual(640 * 480)
    expect(sample.width * sample.height).toBeGreaterThan(300_000)
    expect(sample.width / sample.height).toBeCloseTo(width / height, 2)
  }
})

it('отличает повтор от смены единственного пикселя, порядка пикселей или разрешения', () => {
  const hash = new FrameFingerprint()
  const pixels = new Uint32Array(640 * 480).fill(0xff345678)
  const changed = () => hash.changed(640, 480, pixels)
  expect(changed()).toBe(true)
  expect(hash.changed(640, 480, pixels.slice())).toBe(false)
  for (const i of [0, 166_037, pixels.length - 1]) {
    for (const mask of [1, 0x100, 0x10000]) {
      pixels[i] ^= mask
      expect(changed()).toBe(true)
      expect(changed()).toBe(false)
    }
  }
  const last = pixels.length - 1
  pixels[last]++
  expect(changed()).toBe(true)
  const swap = pixels[0]
  pixels[0] = pixels[last]
  pixels[last] = swap
  expect(changed()).toBe(true)
  expect(hash.changed(480, 640, pixels)).toBe(true)
  expect(hash.changed(480, 640, pixels)).toBe(false)
})

it('не ставит кадры в очередь и ограничивает распознавание 15 кадрами в секунду', () => {
  const gate = new FrameGate()
  expect(gate.accept(0, 0)).toBe(true)
  expect(gate.accept(1, 120)).toBe(false)
  expect(gate.finish(122)).toBe(0)
  expect(gate.accept(1, 150)).toBe(false)
  expect(gate.accept(2, 200)).toBe(true)
  expect(gate.finish(212)).toBe(200)
  expect(gate.accept(3, 240)).toBe(false)
  expect(gate.accept(4, 267)).toBe(true)
})

it('сбрасывает запоздалый результат после двух смен режима и не оживляет зависший кадр', () => {
  const gate = new FrameGate()
  expect(gate.accept(0, 10)).toBe(true)
  gate.reset()
  gate.reset()
  expect(gate.finish(50)).toBeNull()
  expect(gate.accept(0, 120)).toBe(false)
  expect(gate.accept(1, 200)).toBe(true)
  expect(gate.finish(500)).toBeNull()
  expect(gate.accept(1, 530)).toBe(false)
  expect(gate.accept(2, 570)).toBe(true)
  expect(gate.finish(571)).toBe(570)
})

it('отмеряет 300 мс от снимка, включая расчёт, даже если остановился цикл отрисовки', () => {
  vi.useFakeTimers()
  const clear = vi.fn()
  const ttl = new Freshness(clear)
  vi.advanceTimersByTime(95)
  expect(ttl.update(0)).toBe(true)
  vi.advanceTimersByTime(204)
  expect(clear).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(clear).toHaveBeenCalledTimes(1)
  expect(ttl.update(0)).toBe(false)
  expect(clear).toHaveBeenCalledTimes(2)
})

it('заменяет таймер свежим результатом и отменяет его при остановке', () => {
  vi.useFakeTimers()
  const clear = vi.fn()
  const ttl = new Freshness(clear)
  ttl.update(0)
  vi.advanceTimersByTime(180)
  ttl.update(180)
  vi.advanceTimersByTime(200)
  ttl.cancel()
  vi.advanceTimersByTime(1000)
  expect(clear).not.toHaveBeenCalled()
})
