import { expect, it, vi } from 'vitest'
import { emptyMetrics, PerformanceMeter } from '../../src/core/metrics'

it('считает такты по прошедшему времени и показывает фактические данные камеры, включая зависание', () => {
  const update = vi.fn()
  const meter = new PerformanceMeter(update)
  meter.reset(100)
  expect(update).toHaveBeenLastCalledWith(emptyMetrics())
  for (let i = 1; i <= 15; i++) meter.tick(100 + i * 1000 / 30)
  expect(update).toHaveBeenLastCalledWith({ fps: 30, width: 0, height: 0, latency: null })
  meter.sample(1280, 720, 19.8)
  expect(update).toHaveBeenLastCalledWith({ fps: 30, width: 1280, height: 720, latency: 20 })
  meter.sample(1280, 720, null)
  for (let i = 1; i <= 6; i++) meter.tick(600 + i * 100)
  expect(update).toHaveBeenLastCalledWith({ fps: 10, width: 1280, height: 720, latency: null })
  meter.reset(1200)
  expect(update).toHaveBeenLastCalledWith(emptyMetrics())
})
