import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isFacePose } from '../../../src/obs/protocol'
import { MotionReceiver, MotionSender } from '../../../web/shared/motion'
import { pingMs } from '../../../web/shared/protocol'

const session = 'v'.repeat(22)
const base = {
  x: -.07, y: .07, roll: -.35, blinkLeft: 1, blinkRight: 0, smileLeft: .2, smileRight: .3, jaw: .4,
}
const extended = { ...base, browLeft: 1, browRight: -1, gazeX: -.75, gazeY: .25 }

function pair(requestExtended: boolean, cutout = false) {
  const uplink: string[] = []
  const downlink: string[] = []
  const send = vi.fn((raw: string) => !!uplink.push(raw))
  const sender = new MotionSender(session, send)
  const paint = vi.fn()
  const clear = vi.fn()
  const viewer = new MotionReceiver(session, raw => !!downlink.push(raw), paint, clear)
  if (cutout) {
    viewer.configure(37, true)
  }
  viewer.start(requestExtended)

  function sync(legacy = false) {
    for (const raw of downlink.splice(0)) {
      // Точный контракт старого телефона: неизвестные версии игнорируются.
      if (legacy && JSON.parse(raw).v !== 1) continue
      sender.receive(raw)
    }

    expect(uplink).toHaveLength(1)
    const raw = uplink.shift()!
    viewer.receive(raw)
    return JSON.parse(raw)
  }

  return { sender, viewer, send, paint, clear, uplink, downlink, sync }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('Формат позы между телефоном и отдельным получателем', () => {
  it.each([
    { requested: true, legacy: false, v: 2 },
    { requested: true, legacy: true, v: 1 },
    { requested: false, legacy: false, v: 1 },
  ])('запрос v2 $requested, старый телефон $legacy, используется v$v', ({ requested, legacy, v }) => {
    const { sender, viewer, uplink, downlink, sync, paint, clear } = pair(requested, true)
    const pose = v === 2 ? extended : base
    const input = { ...extended, points: [1, 2], pixels: 'private', toJSON: () => 'private' }
    sender.pose(input, 0, 37)
    expect(uplink).toEqual([])
    expect(downlink.map(raw => JSON.parse(raw).v)).toEqual(requested ? [2, 1] : [1])
    expect(sync(legacy)).toEqual({ v, session, seq: 1, kind: 'pong', sentAt: 0, through: 0 })

    const stamp = sender.pose(input, 0, 37)
    expect(stamp).toEqual({ session, generation: 37, seq: 1, capturedAt: 0 })
    const frame = uplink.shift()!
    expect(JSON.parse(frame)).toEqual({ v, ...stamp, kind: 'pose', pose })
    expect(isFacePose(pose)).toBe(true)
    vi.advanceTimersByTime(95)
    viewer.receive(frame)
    expect(paint).toHaveBeenCalledExactlyOnceWith(pose, 300, stamp)
    vi.advanceTimersByTime(204)
    expect(clear).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(clear).toHaveBeenCalledOnce()

    vi.advanceTimersByTime(pingMs - 300)
    expect(downlink.map(raw => JSON.parse(raw).v)).toEqual([v])
    viewer.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('при отказе отправить подтверждение v2 сохраняет обычную позу', () => {
    const { send, sender, sync, uplink } = pair(true)
    send.mockReturnValueOnce(false)
    expect(sync().v).toBe(1)
    sender.pose(extended, 0)
    expect(JSON.parse(uplink[0])).toEqual({ v: 1, session, kind: 'pose', seq: 1, capturedAt: 0, pose: base })
  })

  it('не принимает неподтверждённое расширение и не меняет формат в обход согласования', () => {
    const { viewer, sync, paint } = pair(false)
    const frame = JSON.stringify({ v: 2, session, kind: 'pose', seq: 1, capturedAt: 0, pose: extended })
    viewer.receive(JSON.stringify({ v: 2, session, kind: 'pong', seq: 1, sentAt: 0, through: 0 }))
    viewer.receive(frame)
    expect(paint).not.toHaveBeenCalled()
    sync()
    viewer.receive(frame)
    expect(paint).not.toHaveBeenCalled()
  })

  it('отклоняет чужие версии, частичные наборы и некорректные значения без потребления номера', () => {
    const { sender, viewer, uplink, paint, sync } = pair(true)
    sync()
    const frame = { v: 2, session, kind: 'pose', seq: 1, capturedAt: 0, pose: extended }
    for (const key of ['browLeft', 'browRight', 'gazeX', 'gazeY']) {
      for (const bad of [NaN, Infinity, -1.01, 1.01, false, '0', null]) {
        const pose = { ...extended, [key]: bad }
        sender.pose(pose, 0)
        viewer.receive(JSON.stringify({ ...frame, pose }))
        expect(isFacePose(pose)).toBe(false)
      }
      viewer.receive(JSON.stringify({ ...frame, pose: { ...extended, [key]: undefined } }))
    }
    for (const bad of [
      { v: 1 }, { v: 3 }, { pose: base }, { pose: { ...extended, other: 1 } }, { v: 1, pose: base },
      { capturedAt: 1 }, { generation: 3 }, { image: '' }, { session: 'b'.repeat(22) },
    ]) {
      viewer.receive(JSON.stringify({ ...frame, ...bad }))
    }
    expect(uplink).toEqual([])
    expect(paint).not.toHaveBeenCalled()
    sender.pose(extended, 0)
    expect(JSON.parse(uplink[0])).toEqual(frame)
    viewer.receive(uplink[0])
    expect(paint).toHaveBeenCalledExactlyOnceWith(extended, 300)
  })

  it('после смены героя отбрасывает запоздалый кадр, без сигнала передаёт нейтраль', () => {
    const { sender, viewer, uplink, paint, sync } = pair(true)
    sync()
    sender.pose(extended, 0)
    const late = uplink.shift()!
    viewer.reset(false)
    viewer.receive(late)
    expect(sync().v).toBe(1)
    viewer.receive(late)
    expect(paint).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    sender.pose(extended, 1)
    viewer.receive(uplink.shift()!)
    expect(paint).toHaveBeenCalledExactlyOnceWith(base, 301)

    viewer.reset(true)
    expect(sync().v).toBe(2)
    vi.advanceTimersByTime(1)
    sender.pose(base, 2)
    viewer.receive(uplink.shift()!)
    expect(paint).toHaveBeenLastCalledWith({ ...base, browLeft: 0, browRight: 0, gazeX: 0, gazeY: 0 }, 302)
  })
})
