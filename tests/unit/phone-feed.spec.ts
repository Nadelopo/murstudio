import { effectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { demoFrame } from '../../src/core/demo'
import { measureFace } from '../../src/core/face'
import { encodeWebP, supportsWebP } from '../../web/client/codec'
import { usePhoneFeed } from '../../web/client/usePhoneFeed'
import { unpackFragments } from '../../web/shared/fragments'

const tiles = vi.hoisted(() => ({ draw: vi.fn(), clear: vi.fn(), canvas: {} }))
vi.mock('../../src/scene/fragments', () => ({ FaceTiles: class { constructor() { return tiles } } }))
vi.mock(import('../../web/client/codec'), () => ({ encodeWebP: vi.fn(), supportsWebP: vi.fn() }))

const face = measureFace(demoFrame(0).sample)!
const pose = { x: 0, y: 0, roll: 0, blinkLeft: 1, blinkRight: 0, smileLeft: 0, smileRight: 0, jaw: 0.6 }
const bitmap = {} as ImageBitmap
// Тот же VP8L 480 × 112 с альфа-каналом, что в проверке приёмника.
const bytes = new Uint8Array([
  ...Buffer.from('RIFF'), 18, 0, 0, 0, ...Buffer.from('WEBPVP8L'), 6, 0, 0, 0, 0x2f, 0xdf, 0xc1, 0x1b, 0x10, 0,
])
const studio = 'a'.repeat(22)
const obs = 'b'.repeat(22)

function port() {
  return {
    send: vi.fn((_text: string) => true),
    openFragments: vi.fn(),
    writable: vi.fn(() => true),
    sendFragments: vi.fn((_packet: ArrayBuffer) => {}),
  }
}

function ping(session: string, generation: number, webp = true, seq = 1) {
  return JSON.stringify({ v: 1, session, kind: 'ping', sentAt: performance.now(), seq, generation, webp })
}

async function setup(allowed = true, supports = true, remote = true) {
  const panel = port()
  const viewer = port()
  const callbacks: ((value: Blob | null) => void)[] = []
  vi.mocked(encodeWebP).mockImplementation(() => new Promise(resolve => callbacks.push(resolve)))
  vi.mocked(supportsWebP).mockResolvedValue(supports)
  const scope = effectScope()
  const feed = scope.run(() => usePhoneFeed(() => panel, () => viewer))!
  onTestFinished(() => scope.stop())
  for (const [target, session] of [[feed.studio, studio], [feed.obs, obs]] as const) {
    target.start(session)
    target.configure(4, allowed)
    target.ping(ping(session, 4, remote))
  }
  await Promise.resolve()
  feed.studio.channel(true)
  feed.obs.channel(true)

  function draw() {
    vi.advanceTimersByTime(10)
    feed.frame(pose, performance.now(), true, face, bitmap)
  }
  async function finish(index: number, type = 'image/webp') {
    callbacks[index](new Blob([bytes], { type }))
    await vi.advanceTimersByTimeAsync(0)
  }
  return { feed, panel, viewer, draw, finish, scope }
}

beforeEach(() => {
  // onTestFinished освобождает предыдущую камеру после afterEach.
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.stubGlobal('document', { hidden: false })
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Одно измерение на два независимых канала', () => {
  it('получатели разных версий видят разрешённые числа и вырезы именно своего кадра', async () => {
    const { feed, panel, viewer, finish } = await setup()
    const request = JSON.parse(ping(studio, 4, true, 2))
    expect(feed.studio.ping(JSON.stringify({ ...request, v: 2 }))).toBe(true)
    expect(feed.studio.ping(JSON.stringify(request))).toBe(false)
    vi.advanceTimersByTime(10)
    const extended = { ...pose, browLeft: 1, browRight: -.2, gazeX: .5, gazeY: -.4 }
    feed.frame(extended, performance.now(), true, face, bitmap)
    await finish(0)
    for (const [port, v, expected] of [[panel, 2, extended], [viewer, 1, pose]] as const) {
      const frame = unpackFragments(port.sendFragments.mock.calls[0][0])!
      expect(JSON.parse(port.send.mock.lastCall![0])).toEqual({ ...frame.stamp, v, kind: 'pose', pose: expected })
    }
    expect(encodeWebP).toHaveBeenCalledOnce()
  })

  it.each([
    { local: true, remote: true },
    { local: true, remote: false },
    { local: false, remote: true },
    { local: false, remote: false },
  ])('WebP на телефоне $local, у получателей $remote', async ({ local, remote }) => {
    const { feed, panel, viewer, scope } = await setup(true, local, remote)
    for (const [target, output] of [[feed.studio, panel], [feed.obs, viewer]] as const) {
      expect(output.openFragments).toHaveBeenCalledTimes(local && remote ? 1 : 0)
      expect(target.ready.value).toBe(local && remote)
      expect(target.unsupported.value).toBe(!(local && remote))
      expect(output.sendFragments).not.toHaveBeenCalled()
    }
    scope.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('учитывает возвращение OBS до завершения пробы WebP и не доверяет старому поколению', async () => {
    const { feed, viewer } = await setup()
    viewer.openFragments.mockClear()
    feed.obs.configure(5, true)
    feed.obs.ping(ping(obs, 4, true, 2))
    feed.obs.channel(true)
    expect(feed.obs.ready.value).toBe(false)
    feed.obs.ping(ping(obs, 5, false, 3))
    feed.obs.ping(ping(obs, 5, true, 4))
    expect(viewer.openFragments).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(viewer.openFragments).toHaveBeenCalledOnce()
    feed.obs.channel(true)
    expect(feed.obs.ready.value).toBe(true)
    expect(feed.obs.unsupported.value).toBe(false)
    expect(viewer.sendFragments).not.toHaveBeenCalled()
  })

  it('пропускает кадры при двух занятых каналах, не ставит кадр в очередь на потом', async () => {
    const { panel, viewer, draw, finish } = await setup()
    panel.writable.mockReturnValue(false)
    viewer.writable.mockReturnValue(false)
    draw()
    expect(encodeWebP).not.toHaveBeenCalled()
    viewer.writable.mockReturnValue(true)
    draw()
    await finish(0)
    expect(panel.sendFragments).not.toHaveBeenCalled()
    expect(viewer.sendFragments).toHaveBeenCalledOnce()
    expect(unpackFragments(viewer.sendFragments.mock.calls[0][0])?.stamp.seq).toBe(2)
  })

  it('после нового согласия отправляет свежий кадр раньше зависшего, старый не возвращается', async () => {
    const { feed, panel, viewer, draw, finish } = await setup()
    draw()
    draw()
    expect(encodeWebP).toHaveBeenCalledOnce()
    feed.hideFace()
    for (const output of [panel, viewer]) {
      expect(JSON.parse(output.send.mock.lastCall![0])).toMatchObject({ generation: 4, control: { kind: 'hideFace' } })
      expect(output.send.mock.calls.some(([text]) => JSON.parse(text).kind === 'lost')).toBe(false)
    }
    draw()
    expect(encodeWebP).toHaveBeenCalledOnce()
    feed.studio.configure(4, true)
    feed.obs.configure(4, true)
    await Promise.resolve()
    feed.studio.channel(true)
    feed.obs.channel(true)
    draw()
    await finish(1)
    await finish(0)
    for (const output of [panel, viewer]) {
      expect(output.sendFragments).toHaveBeenCalledOnce()
      expect(unpackFragments(output.sendFragments.mock.calls[0][0])?.stamp.capturedAt).toBe(40)
    }
  })

  it('при занятом канале досылает отзыв до следующей позы только этому получателю', async () => {
    const { feed, panel, viewer, draw } = await setup()
    viewer.send.mockReturnValueOnce(false)
    feed.hideFace()
    panel.send.mockClear()
    viewer.send.mockClear()
    draw()
    const kinds = (output: typeof panel) => output.send.mock.calls.map(([text]) => {
      const message = JSON.parse(text)
      return message.control?.kind ?? message.kind
    })
    expect(kinds(panel)).toEqual(['pose'])
    expect(kinds(viewer)).toEqual(['hideFace', 'pose'])
  })

  it('смена режима останавливает доставку в оба канала даже при позднем кодировании', async () => {
    const { feed, panel, viewer, draw, finish } = await setup()
    draw()
    feed.studio.configure(undefined, true)
    feed.obs.configure(undefined, true)
    await finish(0)
    draw()
    for (const output of [panel, viewer]) {
      expect(output.sendFragments).not.toHaveBeenCalled()
      expect(JSON.parse(output.send.mock.lastCall![0])).not.toHaveProperty('generation')
    }
    expect(encodeWebP).toHaveBeenCalledOnce()
  })

  it('отбрасывает просроченный WebP, разрешает следующий свежий кадр', async () => {
    const { panel, draw, finish } = await setup()
    draw()
    vi.advanceTimersByTime(300)
    await finish(0)
    expect(panel.sendFragments).not.toHaveBeenCalled()
    draw()
    await finish(1)
    expect(unpackFragments(panel.sendFragments.mock.calls[0][0])?.stamp.seq).toBe(2)
  })

  it('вырезает и кодирует один раз, проставляет отдельные метки получателям', async () => {
    const { feed, panel, viewer, draw, finish } = await setup()
    feed.obs.wink()
    draw()
    expect(tiles.draw).toHaveBeenCalledExactlyOnceWith(bitmap, face.crops, true)
    expect(encodeWebP).toHaveBeenCalledExactlyOnceWith(tiles.canvas)
    expect(tiles.clear).toHaveBeenCalledOnce()
    await finish(0)
    for (const [target, session, seq] of [[panel, studio, 1], [viewer, obs, 2]] as const) {
      expect(target.sendFragments).toHaveBeenCalledOnce()
      const frame = unpackFragments(target.sendFragments.mock.calls[0][0])
      expect(frame?.stamp).toEqual({ session, generation: 4, seq, capturedAt: 10 })
      expect(frame?.data).toEqual(bytes)
      expect(JSON.parse(target.send.mock.lastCall![0])).toEqual({ ...frame?.stamp, v: 1, kind: 'pose', pose })
    }
  })

  it.each([[false, true], [true, false]])('при согласии %s и поддержке WebP %s оставляет числовую мимику', async (allow, support) => {
    const { panel, viewer, draw } = await setup(allow, support)
    draw()
    expect(encodeWebP).not.toHaveBeenCalled()
    expect(tiles.draw).not.toHaveBeenCalled()
    for (const target of [panel, viewer]) {
      expect(target.openFragments).not.toHaveBeenCalled()
      expect(target.sendFragments).not.toHaveBeenCalled()
      expect(JSON.parse(target.send.mock.lastCall![0])).toMatchObject({ kind: 'pose', pose })
    }
  })

  it('отключение панели во время кодирования не влияет на OBS и не открывает доступ новой панели', async () => {
    const { feed, panel, viewer, draw, finish } = await setup()
    draw()
    feed.studio.close()
    const replacement = 'c'.repeat(22)
    feed.studio.start(replacement)
    feed.studio.configure(4, true)
    expect(feed.studio.ping(ping(studio, 4))).toBe(false)
    feed.studio.ping(ping(replacement, 4))
    await Promise.resolve()
    feed.studio.channel(true)
    await finish(0)
    expect(panel.sendFragments).not.toHaveBeenCalled()
    expect(viewer.sendFragments).toHaveBeenCalledOnce()
    draw()
    await finish(1)
    expect(unpackFragments(panel.sendFragments.mock.calls[0][0])?.stamp.session).toBe(replacement)
    expect(viewer.sendFragments).toHaveBeenCalledTimes(2)
  })

  it('занятый канал и отказ OBS от WebP не запрещают свежие вырезы для студии', async () => {
    const { feed, panel, viewer, draw, finish } = await setup()
    viewer.writable.mockReturnValue(false)
    draw()
    await finish(0)
    viewer.writable.mockReturnValue(true)
    draw()
    feed.obs.ping(ping(obs, 4, false, 2))
    await finish(1)
    expect(viewer.sendFragments).not.toHaveBeenCalled()
    expect(panel.sendFragments).toHaveBeenCalledTimes(2)
    expect(feed.studio.unsupported.value).toBe(false)
    expect(feed.obs.unsupported.value).toBe(true)
  })

  it('сброс и остановка не возвращают старые кадры, одновременно зависают не более двух кодирований', async () => {
    const { feed, panel, viewer, draw, finish, scope } = await setup()
    for (let i = 0; i < 6; i++) {
      draw()
      feed.lost()
    }
    expect(encodeWebP).toHaveBeenCalledTimes(2)
    await finish(1)
    draw()
    scope.stop()
    await finish(2)
    await finish(0)
    expect(panel.sendFragments).not.toHaveBeenCalled()
    expect(viewer.sendFragments).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('отбрасывает просроченный и скрытый кадр, снимает предупреждение о кодеке после первого свежего WebP', async () => {
    const { feed, panel, viewer, draw, finish } = await setup()
    draw()
    vi.advanceTimersByTime(300)
    await finish(0)
    draw()
    vi.stubGlobal('document', { hidden: true })
    await finish(1)
    draw()
    expect(encodeWebP).toHaveBeenCalledTimes(2)
    vi.stubGlobal('document', { hidden: false })
    draw()
    await finish(2, 'image/png')
    expect(feed.encodingError.value).toBe(true)
    expect(panel.sendFragments).not.toHaveBeenCalled()
    expect(viewer.sendFragments).not.toHaveBeenCalled()
    draw()
    await finish(3)
    expect(feed.encodingError.value).toBe(false)
    expect(panel.sendFragments).toHaveBeenCalledOnce()
    expect(viewer.sendFragments).toHaveBeenCalledOnce()
  })
})
