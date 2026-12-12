import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FragmentReceiver } from '../../web/client/fragmentReceiver'
import { packFragments, type Stamp } from '../../web/shared/fragments'

const session = 'a'.repeat(22)
const pose = { x: 0, y: 0, roll: 0, blinkLeft: 1, blinkRight: 0, smileLeft: 0, smileRight: 0, jaw: 0.6 }
const stamp = (seq: number) => ({ session, generation: 1, seq, capturedAt: -300_000 + seq * 1.5 })

// Контейнер VP8L 480 × 112 с альфа-каналом, пиксели подставляет тестовый декодер.
const webp = new Uint8Array([
  ...Buffer.from('RIFF'), 18, 0, 0, 0, ...Buffer.from('WEBPVP8L'), 6, 0, 0, 0, 0x2f, 0xdf, 0xc1, 0x1b, 0x10, 0,
])

function packet(value: Stamp) {
  return packFragments(value, webp.buffer)!
}

function bitmap(width = 480, height = 112): ImageBitmap {
  return { width, height, close: vi.fn() }
}

function setup() {
  const draw = vi.fn()
  const clear = vi.fn()
  const decode = vi.fn(async () => bitmap())
  const receiver = new FragmentReceiver(session, 1, draw, clear, () => performance.now(), decode)
  const pair = (seq: number, expires = performance.now() + 300) => {
    receiver.pose(stamp(seq), pose, expires)
    receiver.receive(packet(stamp(seq)))
  }
  const delay = () => {
    let finish!: (image: ImageBitmap) => void
    const pending = new Promise<ImageBitmap>(resolve => { finish = resolve })
    decode.mockReturnValueOnce(pending)
    return async () => {
      const image = bitmap()
      finish(image)
      await pending
      return image
    }
  }

  return { draw, clear, decode, receiver, pair, delay }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('Фрагменты лица в OBS', () => {
  it('сопоставляет оба порядка доставки, не смешивает позы и закрывает изображение после draw', async () => {
    const { draw, receiver, decode } = setup()
    const image = bitmap()
    decode.mockResolvedValueOnce(image)
    receiver.receive(packet(stamp(1)))
    expect(decode).not.toHaveBeenCalled()
    receiver.pose(stamp(1), pose, 300)
    receiver.pose(stamp(2), { ...pose, jaw: 0 }, 300)
    receiver.pose(stamp(3), pose, 300)
    await Promise.resolve()
    expect(decode).toHaveBeenCalledWith(webp)
    expect(draw).toHaveBeenCalledWith(pose, image, 300, webp)
    expect(draw).toHaveBeenCalledBefore(vi.mocked(image.close))
    expect(image.close).toHaveBeenCalledOnce()

    receiver.receive(packet(stamp(2)))
    receiver.receive(packet(stamp(2)))
    receiver.receive(packet(stamp(1)))
    await Promise.resolve()
    expect(draw).toHaveBeenCalledTimes(2)
    expect(draw).toHaveBeenLastCalledWith({ ...pose, jaw: 0 }, expect.anything(), 300, webp)
  })

  it('отклоняет чужие сеанс, поколение, номер и время до обращения к декодеру', () => {
    const { receiver, decode } = setup()
    receiver.receive(new ArrayBuffer(8))
    receiver.receive(packet({ ...stamp(1), capturedAt: 0 }))
    receiver.pose(stamp(1), pose, 300)
    receiver.receive(packet({ ...stamp(1), capturedAt: 1 }))
    receiver.receive(packet({ ...stamp(1), session: 'b'.repeat(22) }))
    receiver.receive(packet({ ...stamp(1), generation: 2 }))
    receiver.receive(packet(stamp(2)))
    receiver.pose({ ...stamp(2), session: 'b'.repeat(22) }, pose, 300)
    receiver.pose({ ...stamp(2), generation: 2 }, pose, 300)
    expect(decode).not.toHaveBeenCalled()
    receiver.receive(packet(stamp(1)))
    expect(decode).toHaveBeenCalledOnce()
  })

  it('не продлевает показ при новых позах и позднем ответе декодера', async () => {
    const { draw, clear, pair, receiver, delay } = setup()
    pair(1, 175)
    await Promise.resolve()
    vi.advanceTimersByTime(75)
    receiver.pose(stamp(2), pose, 375)
    const finish = delay()
    pair(3, 375)
    vi.advanceTimersByTime(99)
    expect(clear).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(clear).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(200)
    expect((await finish()).close).toHaveBeenCalledOnce()
    expect(draw).toHaveBeenCalledOnce()
    expect(clear).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('новый результат обходит зависание, старые декодирования не возвращают лицо', async () => {
    const { draw, clear, pair, delay } = setup()
    const first = delay()
    pair(1, 100)
    vi.advanceTimersByTime(50)
    pair(2)
    await Promise.resolve()
    expect(draw).toHaveBeenCalledOnce()
    expect((await first()).close).toHaveBeenCalledOnce()
    expect(draw).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(299)
    expect(clear).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(clear).toHaveBeenCalledOnce()
  })

  it('не теряет все кадры, если декодирование дольше интервала между позами', async () => {
    const { draw, pair, delay } = setup()
    const first = delay()
    const second = delay()
    pair(1)
    vi.advanceTimersByTime(67)
    pair(2)
    vi.advanceTimersByTime(33)
    const image = await first()
    expect(draw).toHaveBeenCalledWith(pose, image, 300, webp)
    vi.advanceTimersByTime(67)
    const next = await second()
    expect(draw).toHaveBeenLastCalledWith(pose, next, 367, webp)
  })

  it('сбрасывает очереди и текущую вставку сразу, после close больше ничего не принимает', async () => {
    const { draw, clear, receiver, pair, delay, decode } = setup()
    pair(1)
    await Promise.resolve()
    const finish = delay()
    pair(2)
    receiver.receive(packet(stamp(3)))
    receiver.reset()
    receiver.reset()
    expect(clear).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    expect((await finish()).close).toHaveBeenCalledOnce()
    pair(2)
    receiver.pose(stamp(3), pose, 300)
    expect(decode).toHaveBeenCalledTimes(2)
    pair(4)
    await Promise.resolve()
    expect(draw).toHaveBeenCalledTimes(2)
    const last = delay()
    pair(5)
    receiver.close()
    receiver.close()
    receiver.reset()
    expect((await last()).close).toHaveBeenCalledOnce()
    pair(6)
    expect(decode).toHaveBeenCalledTimes(4)
    expect(draw).toHaveBeenCalledTimes(2)
    expect(clear).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ограничивает ожидание и не накапливает зависшие вызовы декодера даже после сброса', async () => {
    const { draw, decode, pair, receiver, delay } = setup()
    for (let seq = 1; seq <= 100; seq++) {
      receiver.receive(packet(stamp(seq)))
    }
    expect(vi.getTimerCount()).toBe(5)
    receiver.pose(stamp(1), pose, 300)
    expect(decode).not.toHaveBeenCalled()
    vi.advanceTimersByTime(300)
    expect(vi.getTimerCount()).toBe(0)
    receiver.pose(stamp(100), pose, 600)
    expect(decode).not.toHaveBeenCalled()
    const first = delay()
    const second = delay()
    for (let seq = 101; seq <= 200; seq++) {
      pair(seq)
    }
    expect(decode).toHaveBeenCalledTimes(2)
    for (let seq = 201; seq <= 230; seq++) {
      vi.advanceTimersByTime(301)
      receiver.reset()
      pair(seq)
    }
    expect(decode).toHaveBeenCalledTimes(2)
    expect(draw).not.toHaveBeenCalled()
    expect((await first()).close).toHaveBeenCalledOnce()
    pair(231)
    await Promise.resolve()
    expect((await second()).close).toHaveBeenCalledOnce()
    expect(decode).toHaveBeenCalledTimes(3)
    expect(draw).toHaveBeenCalledOnce()
  })

  it('пропускает просроченные, повреждённые и неверно декодированные кадры', async () => {
    const { draw, decode, pair } = setup()
    pair(1, 0)
    pair(2, 301)
    expect(decode).not.toHaveBeenCalled()
    decode.mockRejectedValueOnce(new Error('WebP'))
    pair(3)
    await Promise.resolve()
    const wrong = bitmap(160)
    decode.mockResolvedValueOnce(wrong)
    pair(4)
    await Promise.resolve()
    expect(wrong.close).toHaveBeenCalledOnce()
    expect(draw).not.toHaveBeenCalled()
    pair(5)
    await Promise.resolve()
    expect(draw).toHaveBeenCalledOnce()
  })

  it('при ошибке холста закрывает изображение и сразу убирает вставку', async () => {
    const { draw, clear, pair, delay } = setup()
    draw.mockImplementationOnce(() => { throw new Error('canvas') })
    const finish = delay()
    pair(1)
    expect((await finish()).close).toHaveBeenCalledOnce()
    expect(clear).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
})
