import { effectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { demoFrame } from '../../src/core/demo'
import { measureFace, type FacePose } from '../../src/core/face'
import { encodeWebP, supportsWebP } from '../../web/client/codec'
import { useFaceShare } from '../../web/client/useFaceShare'
import { parseRequest } from '../../web/server/request'
import { packFragments } from '../../web/shared/fragments'
import { MotionReceiver, MotionSender } from '../../web/shared/motion'

vi.mock(import('../../web/client/codec'), () => ({ supportsWebP: vi.fn(), encodeWebP: vi.fn() }))
vi.mock(import('../../web/shared/fragments'), () => ({ packFragments: vi.fn() }))
vi.mock('../../src/scene/fragments', () => ({
  FaceTiles: class {
    draw() {}
    clear() {}
  },
}))

const session = 'h'.repeat(22)
const pose: FacePose = {
  x: 0, y: 0, roll: 0, blinkLeft: 1, blinkRight: 0, smileLeft: 0.4, smileRight: 0.6, jaw: 0.2,
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

function share() {
  const port = { openFragments: vi.fn(), writable: () => true, sendFragments: vi.fn() }
  const scope = effectScope()
  const face = scope.run(() => useFaceShare(() => port, vi.fn()))!
  onTestFinished(() => scope.stop())
  face.generation.value = 7
  face.begin()

  return { face, port }
}

async function encoding() {
  vi.stubGlobal('document', { hidden: false })
  vi.mocked(supportsWebP).mockResolvedValue(true)
  // Формат контейнера проверяем отдельно. Здесь достаточно различать номера отправленных кадров.
  vi.mocked(packFragments).mockImplementation(stamp => new Uint8Array([stamp.seq]).buffer)
  const callbacks: ((value: Blob | null) => void)[] = []
  vi.mocked(encodeWebP).mockImplementation(() => new Promise<Blob | null>(resolve => {
    callbacks.push(resolve)
  }))

  const { face, port } = share()
  const measurement = measureFace(demoFrame(0).sample)!
  const bitmap = {} as ImageBitmap
  face.capability(7, true)
  await Promise.resolve()
  face.channel(true)
  face.draw(measurement, bitmap, true)
  face.show()

  function draw(seq: number) {
    vi.advanceTimersByTime(10)
    face.draw(measurement, bitmap, true, { session, generation: 7, seq, capturedAt: performance.now() })
  }

  async function finish(index: number) {
    callbacks[index](new Blob(['frame'], { type: 'image/webp' }))
    await vi.advanceTimersByTimeAsync(0)
  }

  return { face, port, draw, finish }
}

function pair(skew = 0) {
  const uplink: string[] = []
  const downlink: string[] = []
  const phoneNow = () => performance.now() + skew
  const send = vi.fn((raw: string) => !!uplink.push(raw))
  const sender = new MotionSender(session, send, phoneNow)
  const paint = vi.fn()
  const clear = vi.fn()
  const viewer = new MotionReceiver(session, raw => !!downlink.push(raw), paint, clear)
  const deliver = () => viewer.receive(uplink.shift()!)
  const sync = () => {
    const ping = sender.receive(downlink.shift()!)
    deliver()

    return ping
  }

  return { viewer, sender, send, paint, clear, phoneNow, sync, deliver, uplink, downlink }
}

describe('Согласование вырезов', () => {
  it.each([
    { local: true, remote: true },
    { local: true, remote: false },
    { local: false, remote: true },
    { local: false, remote: false },
  ])('WebP на телефоне $local, в OBS $remote', async ({ local, remote }) => {
    vi.mocked(supportsWebP).mockResolvedValue(local)
    const { face, port } = share()
    const { viewer, sync } = pair()
    await Promise.resolve()
    face.capability(6, true)
    expect(port.openFragments).not.toHaveBeenCalled()

    viewer.configure(7, remote)
    viewer.start()
    const ping = sync()
    expect(ping).toMatchObject({ generation: 7, webp: remote })
    face.capability(ping!.generation!, ping!.webp!)
    expect(port.openFragments).toHaveBeenCalledTimes(local && remote ? 1 : 0)
    expect(face.ready.value).toBe(false)
    face.channel(true)
    expect(face.ready.value).toBe(local && remote)
    expect(face.unsupported.value).toBe(!(local && remote))
    expect(face.sharing.value).toBe(false)
    expect(port.sendFragments).not.toHaveBeenCalled()

    face.disconnect()
    viewer.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('учитывает возвращение OBS до завершения локальной пробы WebP', async () => {
    vi.mocked(supportsWebP).mockResolvedValue(true)
    const { face, port } = share()
    face.capability(7, false)
    face.capability(7, true)
    expect(port.openFragments).not.toHaveBeenCalled()
    await Promise.resolve()

    expect(port.openFragments).toHaveBeenCalledOnce()
    face.channel(true)
    expect(face.unsupported.value).toBe(false)
    expect(face.ready.value).toBe(true)
    expect(face.sharing.value).toBe(false)
  })

  it('занятый канал оставляет примерку локальной до нового явного согласия', async () => {
    const { face, port, draw, finish } = await encoding()
    face.hide()
    port.writable = () => false
    face.show()
    expect(face.blocked.value).toBe(true)
    expect(face.sharing.value).toBe(false)

    port.writable = () => true
    draw(1)
    expect(encodeWebP).not.toHaveBeenCalled()
    face.show()
    expect(face.blocked.value).toBe(false)
    draw(2)
    await finish(0)
    expect(port.sendFragments).toHaveBeenCalledExactlyOnceWith(new Uint8Array([2]).buffer)
    face.hide()
    port.writable = () => false
    face.show()
    face.clear()
    expect(face.blocked.value).toBe(false)
    expect(face.sharing.value).toBe(false)
  })

  it('после скрытия и повторного согласия отправляет новый кадр, даже если первое кодирование зависло', async () => {
    const { face, port, draw, finish } = await encoding()
    draw(1)
    draw(2)
    expect(encodeWebP).toHaveBeenCalledOnce()
    face.hide()
    draw(3)
    expect(encodeWebP).toHaveBeenCalledOnce()

    face.show()
    draw(4)
    draw(5)
    expect(encodeWebP).toHaveBeenCalledTimes(2)
    await finish(1)
    expect(port.sendFragments).toHaveBeenCalledExactlyOnceWith(new Uint8Array([4]).buffer)

    draw(6)
    await finish(0)
    draw(7)
    expect(encodeWebP).toHaveBeenCalledTimes(3)
    expect(face.sharing.value).toBe(true)
    expect(port.sendFragments).toHaveBeenCalledOnce()
    await finish(2)
    expect(port.sendFragments).toHaveBeenCalledTimes(2)
    expect(port.sendFragments).toHaveBeenLastCalledWith(new Uint8Array([6]).buffer)
  })

  it('не накапливает более двух зависших кодирований при повторном скрытии', async () => {
    const { face, port, draw, finish } = await encoding()
    for (const seq of [1, 2, 3, 4]) {
      draw(seq)
      face.hide()
      face.show()
    }

    expect(encodeWebP).toHaveBeenCalledTimes(2)
    await finish(1)
    await finish(0)
    expect(port.sendFragments).not.toHaveBeenCalled()
  })

  it('пропускает кодирование длиной 300 мс и отправляет следующий свежий кадр', async () => {
    const { port, draw, finish } = await encoding()
    draw(1)
    vi.advanceTimersByTime(300)
    await finish(0)
    expect(port.sendFragments).not.toHaveBeenCalled()

    draw(2)
    await finish(1)
    expect(port.sendFragments).toHaveBeenCalledExactlyOnceWith(new Uint8Array([2]).buffer)
  })

  it('без поддержки в OBS передаёт позу, переход к Мимике убирает расширения протокола', () => {
    const { viewer, sender, sync, deliver, phoneNow, paint, downlink, uplink, clear } = pair()
    viewer.configure(4, false)
    viewer.start()
    expect(sync()).toMatchObject({ generation: 4, webp: false })
    sender.pose(pose, phoneNow(), 4)
    deliver()
    expect(paint).toHaveBeenCalledWith(pose, 300, expect.objectContaining({ generation: 4 }))
    viewer.configure(4, false)
    expect(downlink).toHaveLength(0)
    viewer.configure()
    expect(clear).toHaveBeenCalledOnce()
    expect(sync()).toEqual({ v: 1, session, seq: 2, kind: 'ping', sentAt: 0 })

    vi.advanceTimersByTime(1)
    sender.pose(pose, phoneNow(), 4)
    deliver()
    expect(paint).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(1)
    expect(sender.pose(pose, phoneNow())).toBeUndefined()
    expect(JSON.parse(uplink[0])).toEqual({ v: 1, session, kind: 'pose', seq: 3, capturedAt: 2, pose })
    deliver()
    expect(paint).toHaveBeenLastCalledWith(pose, 302)
  })

  it('при отказе отправить pong или позу не выдаёт разрешающий ping или метку', () => {
    const { viewer, sender, send, phoneNow, downlink, sync } = pair()
    viewer.configure(4, true)
    viewer.start()
    send.mockReturnValueOnce(false)
    expect(sender.receive(downlink.shift()!)).toBeUndefined()
    expect(sender.pose(pose, phoneNow(), 4)).toBeUndefined()
    vi.advanceTimersByTime(125)
    expect(sync()).toMatchObject({ generation: 4, webp: true })
    send.mockReturnValueOnce(false)
    expect(sender.pose(pose, phoneNow(), 4)).toBeUndefined()
  })

  it.each([-300_000, 300_000])('метка не продлевает срок снимка при расхождении часов на %i мс', skew => {
    const { viewer, sender, phoneNow, sync, deliver, paint, clear, uplink } = pair(skew)
    viewer.configure(3, true)
    viewer.start()
    vi.advanceTimersByTime(21)
    sync()
    const capturedAt = phoneNow()
    vi.advanceTimersByTime(70)
    const stamp = sender.pose(pose, capturedAt, 3)
    expect(stamp).toEqual({ session, seq: 1, generation: 3, capturedAt })
    expect(JSON.parse(uplink[0])).toEqual({ ...stamp, v: 1, kind: 'pose', pose })
    vi.advanceTimersByTime(208)
    deliver()
    expect(paint).toHaveBeenCalledExactlyOnceWith(pose, 300, stamp)
    expect(clear).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(clear).toHaveBeenCalledOnce()

    sender.pose(pose, phoneNow(), 3)
    vi.advanceTimersByTime(279)
    deliver()
    expect(paint).toHaveBeenCalledOnce()
  })

  it('смена поколения аннулирует старые pong, позы и снимки до повторной синхронизации', () => {
    const { viewer, sender, phoneNow, paint, clear, downlink, uplink, sync, deliver } = pair()
    viewer.configure(3, true)
    viewer.start()
    sender.receive(downlink.shift()!)
    const oldPong = uplink.shift()!
    sender.pose(pose, phoneNow(), 3)
    const oldFrame = uplink.shift()!
    viewer.configure(4, true)
    expect(clear).toHaveBeenCalledOnce()
    viewer.receive(oldPong)
    vi.advanceTimersByTime(1)
    sender.pose(pose, phoneNow(), 4)
    deliver()
    expect(paint).not.toHaveBeenCalled()
    sync()
    viewer.receive(oldFrame)

    for (const generation of [undefined, 3, 5]) {
      vi.advanceTimersByTime(1)
      sender.pose(pose, phoneNow(), generation)
      deliver()
    }
    expect(paint).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    const stamp = sender.pose(pose, phoneNow(), 4)
    deliver()
    // Из 300 мс уже потрачена миллисекунда на доставку повторного ping.
    expect(paint).toHaveBeenCalledExactlyOnceWith(pose, 304, stamp)

    sender.lost()
    deliver()
    expect(clear).toHaveBeenCalledTimes(2)
    expect(sender.pose(pose, phoneNow(), 4)).toBeUndefined()
    viewer.close()
    viewer.configure(5, true)
    expect(downlink).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('отбрасывает неполный, лишний и подменённый набор полей ping и pose', () => {
    const { sender, viewer, downlink, uplink, sync, paint, phoneNow, deliver } = pair()
    viewer.configure(3, true)
    viewer.start()
    const ping = JSON.parse(downlink[0])
    for (const fields of [
      { webp: undefined }, { webp: 1 }, { generation: undefined }, { approval: true },
      { generation: -1 }, { generation: 0 }, { generation: 1.5 }, { generation: '3' },
      { generation: Number.MAX_SAFE_INTEGER + 1 }, { session: 'b'.repeat(22) },
    ]) {
      expect(sender.receive(JSON.stringify({ ...ping, ...fields }))).toBeUndefined()
    }
    expect(uplink).toEqual([])
    sync()
    expect(sender.receive(JSON.stringify(ping))).toBeUndefined()
    for (const generation of [0, -1, 0.3, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(sender.pose(pose, phoneNow(), generation)).toBeUndefined()
    }
    expect(uplink).toEqual([])
    sender.pose(pose, phoneNow(), 3)
    const frame = JSON.parse(uplink[0])
    for (const fields of [
      { generation: 0 }, { generation: undefined }, { generation: '3' }, { generation: 1.5 },
      { generation: Number.MAX_SAFE_INTEGER + 1 }, { image: 'data:' }, { webp: true },
      { session: 'b'.repeat(22) },
    ]) {
      viewer.receive(JSON.stringify({ ...frame, ...fields }))
    }
    expect(paint).not.toHaveBeenCalled()
    deliver()
    expect(paint).toHaveBeenCalledOnce()
  })
})

describe('Режим телефона в командах сервера', () => {
  const decision = { type: 'decide', role: 'phone', id: session, accept: true, mode: 'cutout' }
  const status = { type: 'status', session, connected: true, camera: 'sharing' }
  const mode = { type: 'phoneMode', mode: 'cutout' }

  it('различает выбор режима и отчёт уже подключённого телефона', () => {
    for (const message of [decision, mode, { ...mode, mode: 'avatar' }, status, { ...status, camera: 'unsupported' }]) {
      expect(parseRequest(JSON.stringify(message))).toEqual(message)
    }
  })

  it('запрещает выбор режима при отказе и попытки включить передачу пикселей с ПК', () => {
    for (const message of [
      { ...decision, accept: false }, { ...decision, role: 'viewer' }, { ...decision, mode: 'voice' },
      { ...decision, id: 'short' }, { ...decision, sharing: true }, { ...mode, consent: true },
      { ...mode, mode: 'voice' }, { ...mode, mode: 'sharing' }, { type: 'phoneMode', webp: true },
      { ...status, connected: false }, { ...status, camera: 'cutout' }, { ...status, pixels: [] },
    ]) {
      expect(parseRequest(JSON.stringify(message))).toBeNull()
    }
  })
})
