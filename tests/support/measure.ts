import { cpus } from 'node:os'
import type { Page } from '@playwright/test'
import type { SceneFrame } from '../../src/obs/protocol'
import type { Measured, Stamp, TimedPacket } from './sampling'

type Measurement = {
  sent: Stamp[]
  arrived: Stamp[]
  renders: number[]
  masks: number[]
  lost: number
}

type Probed = Measured & {
  measure: (start: number, end: number) => void
  samples: Measurement
  connections: RTCPeerConnection[]
}

// Один компьютер, три профиля Chrome. Сравниваем performance.timeOrigin + now()
// для одного seq на стороне отправки и приёмника. Вырезы и ключи не копируются.
export function observeTiming(role: 'panel' | 'phone' | 'obs') {
  const scope = window as Probed
  const clock = () => performance.timeOrigin + performance.now()
  const encode = new TextEncoder()
  let from = Infinity
  let to = Infinity
  const active = (at = clock()) => at >= from && at < to
  let stop = () => {}
  scope.connections = []
  scope.measure = (start, end) => {
    stop()
    from = start
    to = end
    const samples: Measurement = { sent: [], arrived: [], renders: [], masks: [], lost: 0 }
    scope.samples = samples
    if (role !== 'obs') return

    const observer = new MutationObserver(() => {
      const now = clock()
      if (active(now)) {
        samples.renders.push(now)
      }
    })
    observer.observe(document.querySelector('#head')!, { attributeFilter: ['transform'] })
    stop = () => observer.disconnect()
  }

  // Отчёт камеры идёт только в студию. Запоминаем сессию ещё до замера,
  // чтобы совпавший seq из превью не подменил отправку в OBS.
  const previews = new Set<string>()
  function record(data: unknown, sent: boolean) {
    const time = clock()
    const pixels = data instanceof ArrayBuffer
    const value = pixels ? undefined : JSON.parse(String(data))
    if (sent && value?.control?.kind === 'camera') previews.add(value.session)
    if (!active(time)) return
    if (sent && previews.size) {
      const session = pixels ? String.fromCharCode(...new Uint8Array(data, 2, 22)) : value.session
      if (previews.has(session)) return
    }

    const samples = scope.samples
    const bytes = pixels ? data.byteLength : encode.encode(String(data)).length
    if (sent && (value?.kind === 'lost' || value?.kind === 'idle')) {
      samples.lost++
    }
    if (!pixels && value.kind !== 'pose') return

    const view = pixels ? new DataView(data) : null
    const id = view?.getFloat64(32, true) ?? value.seq
    const age = sent ? time - performance.timeOrigin - (view?.getFloat64(40, true) ?? value.capturedAt) : 0
    const worker = sent ? scope.stageProbe.current : 0
    const list = sent ? samples.sent : samples.arrived
    list.push({ time, id, pixels, age, bytes, worker })
  }

  if (role !== 'panel') {
    window.RTCPeerConnection = class extends window.RTCPeerConnection {
      constructor(config?: RTCConfiguration) {
        super(config)
        scope.connections.push(this)
        if (role === 'obs') {
          this.addEventListener('datachannel', ({ channel }) => {
            channel.addEventListener('message', event => record(event.data, false))
          })
        }
      }
    }
  }
  if (role === 'phone') {
    RTCDataChannel.prototype.send = new Proxy(RTCDataChannel.prototype.send, {
      apply(send, channel, args) {
        record(args[0], true)
        return Reflect.apply(send, channel, args)
      },
    })
    return
  }

  const target = EventTarget.prototype
  target.dispatchEvent = new Proxy(target.dispatchEvent, {
    apply(dispatch, self, args) {
      const event = args[0]
      const now = clock()
      if (active(now) && event instanceof MessageEvent && (event.type === 'packet' || event.type === 'frame')) {
        const samples = scope.samples
        const packet: TimedPacket = JSON.parse(event.data)
        const frame: SceneFrame = packet.frame ?? packet
        const id = frame.captured
        const bytes = encode.encode(event.data).length
        const sample = packet.readings?.sample
        if (role === 'obs') {
          samples.arrived.push({ time: now, id, pixels: false, age: 0, worker: 0, bytes })
        } else if (sample && packet.readings.found) {
          samples.sent.push({ time: sample.time, id, pixels: false, age: sample.time - id, worker: sample.worker, bytes })
        }
      }
      return Reflect.apply(dispatch, self, args)
    },
  })
  if (role !== 'obs') return

  // Один WebP-тайл даёт три drawImage. Считаем только первую ячейку.
  const canvas = CanvasRenderingContext2D.prototype
  canvas.drawImage = new Proxy(canvas.drawImage, {
    apply(draw, ctx, args) {
      if (args.length === 9 && args[0] instanceof ImageBitmap && args[0].width === 480 && args[1] === 0 && active()) {
        scope.samples.masks.push(clock())
      }
      return Reflect.apply(draw, ctx, args)
    },
  })
}

export function startSampling(page: Page, from: number, to: number) {
  return page.evaluate(({ from, to }) => (window as Probed).measure(from, to), { from, to })
}

export async function readSamples(page: Page): Promise<Measurement> {
  const json = await page.evaluate(() => JSON.stringify((window as Probed).samples))
  return JSON.parse(json)
}

export function rtcStats(page: Page) {
  return page.evaluate(() => {
    const peers = (window as Probed).connections
    return {
      sessions: peers.length,
      active: peers.filter(pc => pc.connectionState === 'connected').length,
      tracks: peers.reduce((sum, pc) => sum + pc.getSenders().length, 0),
    }
  })
}

export function sampleCpu() {
  let total = 0
  let idle = 0
  for (const { times } of cpus()) {
    total += Object.values(times).reduce((a, b) => a + b, 0)
    idle += times.idle
  }
  return { total, idle }
}

const round = (n: number) => Math.round(n * 100) / 100

function percentiles(numbers: number[]) {
  if (!numbers.length) return null

  numbers.sort((a, b) => a - b)
  const at = (p: number) => round(numbers[Math.floor(numbers.length * p)])
  return { min: round(numbers[0]), p50: at(.5), p95: at(.95), max: round(numbers.at(-1)!) }
}

function delivery(sent: Stamp[], arrived: Stamp[], pixels: boolean, from: number, to: number) {
  // У ПК повторные кадры сглаживания имеют ту же метку захвата.
  const first = (values: Stamp[]) => {
    const map = new Map<number, Stamp>()
    for (const value of values) {
      if (value.pixels === pixels && !map.has(value.id)) {
        map.set(value.id, value)
      }
    }
    return map
  }
  const sources = first(sent)
  const destinations = first(arrived)
  const transfer: number[] = []
  const age: number[] = []
  const worker: number[] = []
  const arrival: number[] = []
  let bytes = 0
  for (const stamp of sources.values()) {
    const end = destinations.get(stamp.id)
    // Вырезы кодируются асинхронно. В момент отправки последний ответ
    // трекера уже может относиться к другому снимку.
    if (!pixels) {
      worker.push(stamp.worker)
    }
    bytes += stamp.bytes
    if (end) {
      transfer.push(end.time - stamp.time)
      age.push(end.time - stamp.time + stamp.age)
      arrival.push(end.time)
    }
  }
  return {
    sent: sources.size, received: destinations.size, paired: transfer.length, bytes,
    worker: percentiles(worker), delivery: percentiles(transfer), age: percentiles(age),
    gaps: pixels && !sources.size ? null : intervals(arrival.sort((a, b) => a - b), from, to),
  }
}

function intervals(times: number[], from: number, to: number) {
  let max = 0
  let stalls = 0
  let previous = from
  for (const time of [...times, to]) {
    const delta = time - previous
    previous = time
    max = Math.max(delta, max)
    if (delta >= 300) {
      stalls++
    }
  }
  return { max: round(max), stalls }
}

export function summarize(sender: Measurement, obs: Measurement, duration: number,
  start: ReturnType<typeof sampleCpu>, end: ReturnType<typeof sampleCpu>, from: number) {
  const to = from + duration * 1000
  const motion = delivery(sender.sent, obs.arrived, false, from, to)
  const fragments = delivery(sender.sent, obs.arrived, true, from, to)
  return {
    seconds: duration, cpu: round(100 * (1 - (end.idle - start.idle) / (end.total - start.total))),
    // Одинаковая граница замера для SSE и RTC. Включает повторы кадров,
    // исключает служебный обмен, оформление SSE и транспортные заголовки.
    motion, fragments, bytes: obs.arrived.reduce((sum, packet) => sum + packet.bytes, 0), resets: sender.lost,
    trackingFps: round(motion.sent / duration), receivedFps: round(motion.received / duration),
    pairedFps: round(motion.paired / duration),
    draws: obs.renders.length, drawFps: round(obs.renders.length / duration), drawGaps: intervals(obs.renders, from, to),
    masks: obs.masks.length, maskFps: round(obs.masks.length / duration),
    maskGaps: obs.masks.length ? intervals(obs.masks, from, to) : null,
  }
}
