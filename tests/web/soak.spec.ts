import { cpus } from 'node:os'
import type { CameraWindow } from '../browser/synthetic-camera'
import { inspectCamera } from '../browser/synthetic-camera'
import { test, expect, btn } from './fixture'
import { cameraPair, enable } from './media'

function sampleCpu() {
  let total = 0
  let idle = 0
  for (const core of cpus()) {
    total += Object.values(core.times).reduce((a, b) => a + b, 0)
    idle += core.times.idle
  }
  return { total, idle }
}

test('непрерывный канал и локальный трекер при закрытой панели', async ({ open }) => {
  const seconds = Number(process.env.MUR_SOAK_SECONDS)
  if (!Number.isSafeInteger(seconds) || seconds < 20 || seconds > 3600) throw new Error('Допустимо от 20 до 3600 секунд')
  test.setTimeout((seconds + 90) * 1000)
  const { panel, phone, obs } = await cameraPair(open)
  await panel.close()
  await enable(phone)
  const first = await inspectCamera(phone)
  const baseline = sampleCpu()

  const [delivery, rendered] = await Promise.all([
    phone.evaluate(async duration => {
      const probe = (window as CameraWindow).probe
      const started = performance.now()
      const delays: number[] = []
      const bytes = new TextEncoder()
      let traffic = 0
      let longest = 0
      let renderGap = 0
      let previous = started
      let silences = 0
      let last = started
      let lost = 0
      const proto = RTCDataChannel.prototype
      const original = proto.send
      proto.send = new Proxy(original, {
        apply(send, channel, args) {
          const message = JSON.parse(args[0])
          traffic += bytes.encode(args[0]).byteLength
          if (message.kind === 'pose') {
            const now = performance.now()
            delays.push(now - message.capturedAt)
            if (now - last >= 300) silences++
            longest = Math.max(longest, now - last)
            last = now
          } else if (message.kind === 'lost' || message.kind === 'idle') lost++
          return Reflect.apply(send, channel, args)
        },
      })
      while (performance.now() - started < duration * 1000) {
        const now = performance.now()
        renderGap = Math.max(renderGap, now - previous)
        previous = now
        const elapsed = now - started
        probe.angle = Math.sin(elapsed / 520) * 0.16
        probe.tile = [0, 4, 2, 5][Math.floor(elapsed / 1300) % 4]
        await new Promise(requestAnimationFrame)
      }
      proto.send = original
      const elapsed = (performance.now() - started) / 1000
      const pc = window.networkTest.connections.at(-1)!
      const stats = await pc.getStats()
      let sent = 0
      let received = 0
      stats.forEach(info => {
        if (info.type === 'data-channel') {
          sent += info.bytesSent ?? 0
          received += info.bytesReceived ?? 0
        }
      })
      delays.sort((a, b) => a - b)
      return {
        elapsed, poses: delays.length, longest, lost, silences, renderGap,
        ms50: delays[Math.floor(delays.length * 0.50)], ms95: delays[Math.floor(delays.length * 0.95)],
        traffic, sent, received, sessions: window.networkTest.connections.length,
      }
    }, seconds),
    obs.evaluate(async duration => {
      const started = performance.now()
      let draws = 0
      let previous = started
      let drawGap = 0
      const head = document.querySelector('#head')!
      const observer = new MutationObserver(() => {
        const now = performance.now()
        drawGap = Math.max(drawGap, now - previous)
        previous = now
        draws++
      })
      observer.observe(head, { attributeFilter: ['transform'] })
      await new Promise(resolve => setTimeout(resolve, duration * 1000))
      observer.disconnect()
      return { elapsed: (performance.now() - started) / 1000, draws, drawGap }
    }, seconds),
  ])
  const after = sampleCpu()
  const finish = await inspectCamera(phone)
  const cpu = 100 * (1 - (after.idle - baseline.idle) / (after.total - baseline.total))
  const metrics = {
    ...delivery, drawCount: rendered.draws, drawGap: rendered.drawGap,
    processed: (finish.processed - first.processed) / delivery.elapsed,
    motionRate: delivery.poses / delivery.elapsed, drawRate: rendered.draws / rendered.elapsed,
    systemCpuPercent: cpu,
  }
  console.info('Метрики стенда', JSON.stringify(metrics))
  await expect(phone.getByRole('status')).toHaveText('Подключено')
  await btn(phone, 'Стоп').click()
  expect(delivery.sessions).toBe(1)
  expect(delivery.ms95).toBeLessThan(300)
  expect(delivery.traffic).toBeGreaterThan(0)
  expect(delivery.received).toBeGreaterThan(0)
  expect(metrics.motionRate).toBeGreaterThan(1)
  expect(rendered.draws).toBeGreaterThan(delivery.poses / 2)
  expect(finish.requests.length).toBe(1)
  expect(finish.workers).toBe(1)
  expect(finish.returnedImages).toBe(0)
  expect((await inspectCamera(phone)).state).toBe('ended')
})
