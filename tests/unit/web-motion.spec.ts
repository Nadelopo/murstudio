import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FacePose } from '../../src/core/face'
import { MotionReceiver, MotionSender } from '../../web/shared/motion'
import { pingMs } from '../../web/shared/protocol'

const session = 'a'.repeat(22)
const pose: FacePose = {
  x: -0.07, y: 0.07, roll: -0.35, blinkLeft: 0, blinkRight: 1, smileLeft: 0.2, smileRight: 1, jaw: 0.6,
}
const step = (ms: number) => vi.advanceTimersByTime(ms)

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

function pair(skew = 0) {
  const phoneTime = () => performance.now() + skew
  const paint = vi.fn()
  const clear = vi.fn()
  const uplink: string[] = []
  const downlink: string[] = []
  const sender = new MotionSender(session, text => !!uplink.push(text), phoneTime)
  const output = new MotionReceiver(session, text => !!downlink.push(text), paint, clear)
  const deliver = () => output.receive(uplink.shift()!)
  const sync = (outbound = 0, inbound = 0) => {
    step(outbound)
    sender.receive(downlink.shift()!)
    step(inbound)
    deliver()
  }
  output.start()
  return { sender, output, paint, clear, uplink, downlink, sync, deliver, phoneTime }
}

describe('Телефон → OBS. Время снимка', () => {
  it.each([-300_000, 0, 300_000])('берёт верхнюю оценку возраста при смещении часов %i мс', skew => {
    const { sender, paint, clear, sync, deliver, phoneTime } = pair(skew)
    sync(40, 10)
    const capturedAt = phoneTime()
    step(60)
    sender.pose(pose, capturedAt)
    step(30)
    deliver()
    expect(paint).toHaveBeenCalledWith(pose, performance.now() + 170)
    // Учитываются 40 мс хода ping, 60 мс распознавания и 30 мс доставки.
    step(169)
    expect(clear).not.toHaveBeenCalled()
    step(1)
    expect(clear).toHaveBeenCalledOnce()
  })

  it('показывает кадр за 1 мс до срока, но никогда через 300 мс или позже', () => {
    const { sender, sync, paint, clear, deliver, phoneTime } = pair()
    sync()
    sender.pose(pose, phoneTime())
    step(299)
    deliver()
    expect(paint).toHaveBeenCalledOnce()
    step(1)
    expect(clear).toHaveBeenCalledOnce()
    sender.pose(pose, phoneTime())
    step(300)
    deliver()
    expect(paint).toHaveBeenCalledOnce()
  })

  it('поздний pong не синхронизирует часы и не разрешает показ', () => {
    const { paint, sender, sync, deliver, phoneTime } = pair()
    sync(10, 290)
    sender.pose(pose, phoneTime())
    deliver()
    expect(paint).not.toHaveBeenCalled()
  })

  it('при RTT больше периода повтора принимает действующий ответ на предыдущий ping', () => {
    const { sender, sync, deliver, paint, phoneTime } = pair(-300_000)
    sync(90, 60)
    sender.pose(pose, phoneTime())
    deliver()
    expect(paint).toHaveBeenCalledWith(pose, expect.any(Number))
  })

  it('пакеты синхронизации, повторы и перестановка не меняют исходный срок очистки', () => {
    const { sender, output, paint, clear, sync, uplink, phoneTime } = pair()
    sync()
    step(pingMs - 100)
    sender.pose(pose, phoneTime())
    step(30)
    sender.pose({ ...pose, jaw: 0 }, phoneTime())
    const [first, second] = uplink.splice(0)
    output.receive(second)
    step(70)
    sync(4, 8)
    output.receive(first)
    output.receive(second)
    output.receive(JSON.stringify({ ...JSON.parse(second), seq: 3 }))
    output.receive(JSON.stringify({ ...JSON.parse(first), seq: 4 }))
    expect(paint).toHaveBeenCalledOnce()
    expect(paint).toHaveBeenCalledWith({ ...pose, jaw: 0 }, expect.any(Number))
    step(217)
    expect(clear).not.toHaveBeenCalled()
    step(1)
    expect(clear).toHaveBeenCalledOnce()
  })

  it('сброс при возврате вкладки требует свежую синхронизацию и новый снимок', () => {
    const { sender, output, sync, uplink, downlink, deliver, clear, paint, phoneTime } = pair()
    const oldPing = downlink[0]
    sender.receive(oldPing)
    downlink.shift()
    const oldPong = uplink[0]
    deliver()
    sender.pose(pose, phoneTime())
    deliver()
    step(10)
    sender.pose(pose, phoneTime())
    const oldFrame = uplink.shift()!
    const captured = phoneTime()
    step(1)
    output.reset()
    expect(clear).toHaveBeenCalledOnce()
    output.receive(oldPong)
    output.receive(oldFrame)
    expect(paint).toHaveBeenCalledOnce()
    sync()
    output.receive(oldFrame)
    sender.pose(pose, captured + 0.5)
    deliver()
    expect(paint).toHaveBeenCalledOnce()
    step(1)
    sender.pose(pose, phoneTime())
    deliver()
    expect(paint).toHaveBeenCalledTimes(2)
    sender.receive(oldPing)
    expect(uplink).toEqual([])
  })

  it('отбрасывает пакет до reset даже при совпадающем времени и отключает все таймеры при close', () => {
    const { sender, output, sync, uplink, clear, paint, phoneTime, downlink } = pair()
    sync()
    sender.pose(pose, phoneTime())
    const raw = uplink.shift()!
    output.reset()
    sync()
    output.receive(raw)
    expect(paint).not.toHaveBeenCalled()
    sender.wink()
    const blink = uplink.shift()!
    output.receive(blink)
    output.close()
    output.close()
    output.reset()
    expect(vi.getTimerCount()).toBe(0)
    output.start()
    output.receive(blink)
    step(5000)
    expect(downlink).toEqual([])
    expect(clear).toHaveBeenCalledTimes(2)
    expect(paint).toHaveBeenCalledOnce()
  })

  it('lost немедленно убирает позу, даже если время не изменилось', () => {
    const { sender, output, sync, deliver, paint, clear, phoneTime, uplink } = pair(300_000)
    sync()
    sender.pose(pose, phoneTime())
    const old = uplink[0]
    deliver()
    sender.lost()
    deliver()
    expect(clear).toHaveBeenCalledOnce()
    output.receive(old)
    step(301)
    expect(clear).toHaveBeenCalledOnce()
    expect(paint).toHaveBeenCalledOnce()
  })
})

describe('Первый клик на телефоне', () => {
  it('сохраняет клик при отказе отправить первый ping и первый pong через занятый канал', () => {
    let up = 0
    let down = 0
    let output: MotionReceiver
    const paint = vi.fn()
    const sender = new MotionSender(session, text => {
      if (++up === 1) {
        return false
      }

      output.receive(text)
      return true
    })
    output = new MotionReceiver(session, text => {
      if (++down === 1) {
        return false
      }

      sender.receive(text)
      return true
    }, paint, vi.fn())
    output.start()
    output.start()
    expect(down).toBe(1)
    expect(sender.wink()).toBe(true)
    step(125)
    expect(up).toBe(1)
    expect(paint).not.toHaveBeenCalled()
    step(125)
    expect(up).toBe(3)
    expect(paint).toHaveBeenCalledOnce()
    expect(paint.mock.calls[0][0].blinkLeft).toBe(1)
    output.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('после пропуска ping сохраняет исходный срок подмигивания от нажатия', () => {
    const { sender, paint, clear, deliver, uplink, downlink } = pair()
    expect(downlink).toHaveLength(1)
    downlink.shift()
    expect(sender.wink()).toBe(true)
    expect(uplink).toHaveLength(0)
    step(125)
    expect(downlink).toHaveLength(1)
    sender.receive(downlink.shift()!)
    expect(uplink.map(raw => JSON.parse(raw).kind)).toEqual(['pong', 'wink'])
    deliver()
    expect(paint).not.toHaveBeenCalled()
    deliver()
    expect(paint).toHaveBeenCalledWith({
      x: 0, y: 0, roll: 0, blinkLeft: 1, blinkRight: 0, smileLeft: 0, smileRight: 0, jaw: 0,
    }, performance.now() + 175)
    step(174)
    expect(clear).not.toHaveBeenCalled()
    step(1)
    expect(clear).toHaveBeenCalledOnce()
  })

  it('не сдвигает время клика на момент согласования часов', () => {
    const { sender, paint, downlink, deliver } = pair()
    sender.wink()
    step(250)
    sender.receive(downlink.pop()!)
    deliver()
    step(60)
    deliver()
    expect(paint).not.toHaveBeenCalled()
  })

  it('отбрасывает результат занятого Worker со временем начала до reset в том же кванте', () => {
    const { sender, sync, deliver, phoneTime, output, paint } = pair()
    sync()
    step(10)
    const captured = phoneTime()
    output.reset()
    sync()
    sender.pose(pose, captured)
    deliver()
    expect(paint).not.toHaveBeenCalled()
    step(1)
    sender.pose(pose, phoneTime())
    deliver()
    expect(paint).toHaveBeenCalledOnce()
  })

  it('не оживляет отложенное подмигивание после потери лица или долгого ожидания', () => {
    for (const lost of [true, false]) {
      const { sender, output, sync, uplink } = pair()
      sender.wink()
      if (lost) {
        sender.lost()
        uplink.shift()
      } else {
        step(301)
      }
      sync()
      expect(uplink).toHaveLength(0)
      output.close()
    }
  })
})

describe('Строгий формат числового канала', () => {
  it('не сериализует точки, изображения, произвольные поля или toJSON источника', () => {
    const { sender, sync, phoneTime, uplink } = pair()
    sync()
    const extended = { ...pose, points: [1, 2], bitmap: 'image', toJSON: () => 'secret' }
    sender.pose(extended, phoneTime())
    expect(JSON.parse(uplink[0])).toEqual({ v: 1, session, seq: 1, kind: 'pose', capturedAt: 0, pose })
    sender.pose(extended, phoneTime())
    step(301)
    sender.pose(pose, 1)
    sender.pose(pose, phoneTime() + 1)
    sender.pose({ ...pose, jaw: NaN }, phoneTime())
    sender.pose({ ...pose, jaw: 1.01 }, phoneTime())
    expect(uplink).toHaveLength(1)
  })

  it('отклоняет чужую сессию, невозможные времена, лишние поля и выходы за диапазоны', () => {
    const { sender, output, sync, uplink, phoneTime, paint } = pair()
    sync()
    sender.pose(pose, phoneTime())
    const raw = uplink[0]
    const frame = JSON.parse(raw)
    const other = 'b'.repeat(22)
    for (const value of [
      null, [], {}, { ...frame, session: other }, { ...frame, seq: 0 }, { ...frame, seq: 1.1 },
      { ...frame, seq: Number.MAX_SAFE_INTEGER + 1 }, { ...frame, v: 2 }, { ...frame, kind: 'video' },
      { ...frame, capturedAt: '0' }, { ...frame, capturedAt: 20 }, { ...frame, image: 'data:' },
      { ...frame, kind: 'wink' }, { ...frame, kind: 'lost' }, { ...frame, pose: [] },
      { ...frame, pose: { ...pose, jaw: undefined } }, { ...frame, pose: { ...pose, extra: 0 } },
      { ...frame, pose: { ...pose, jaw: false } }, { ...frame, pose: { ...pose, roll: null } },
    ]) {
      output.receive(JSON.stringify(value))
    }
    for (const key of Object.keys(pose)) {
      for (const value of [-1, 1.01]) {
        output.receive(JSON.stringify({ ...frame, pose: { ...pose, [key]: value } }))
      }
    }
    output.receive(raw.padEnd(1025))
    output.receive('{')
    output.receive(raw.replace('0.6', '1e500'))
    expect(paint).not.toHaveBeenCalled()
    output.receive(raw)
    expect(paint).toHaveBeenCalledWith(pose, expect.any(Number))
  })

  it('не отвечает на повреждённый или повторный ping и не синхронизируется по чужому pong', () => {
    const { sender, output, downlink, uplink, phoneTime, paint } = pair()
    const ping = JSON.parse(downlink[0])
    sender.receive(JSON.stringify({ ...ping, payload: 0 }))
    sender.receive(JSON.stringify({ ...ping, session: 'b'.repeat(22) }))
    sender.receive(JSON.stringify({ ...ping, sentAt: null }))
    expect(uplink).toHaveLength(0)
    sender.receive(downlink[0])
    sender.receive(downlink[0])
    expect(uplink).toHaveLength(1)
    const pong = JSON.parse(uplink[0])
    output.receive(JSON.stringify({ ...pong, seq: 2 }))
    output.receive(JSON.stringify({ ...pong, through: -1 }))
    output.receive(JSON.stringify({ ...pong, session: 'b'.repeat(22) }))
    output.receive(JSON.stringify({ ...pong, other: 1 }))
    sender.pose(pose, phoneTime())
    output.receive(uplink[1])
    expect(paint).not.toHaveBeenCalled()
  })

  it('не отправляет сообщения, если идентификатор сеанса неверен', () => {
    const send = vi.fn()
    const bad = new MotionSender('short', send)
    const viewer = new MotionReceiver('short', send, vi.fn(), vi.fn())
    expect(bad.wink()).toBe(false)
    bad.lost()
    viewer.start()
    step(1000)
    expect(send).not.toHaveBeenCalled()
  })
})
