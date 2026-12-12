import { describe, expect, it, vi } from 'vitest'
import { CaptureSession, type Mode } from '../../src/core/session'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept
    reject = decline
  })

  return { promise, resolve, reject }
}

class FakeTrack extends EventTarget {
  readyState: MediaStreamTrackState = 'live'
  constructor(readonly kind: 'audio' | 'video') {
    super()
  }
  stop = vi.fn(() => {
    this.readyState = 'ended'
  })
  disconnect() {
    this.readyState = 'ended'
    this.dispatchEvent(new Event('ended'))
  }
}

function device(mode: Mode, count = 1) {
  const tracks = Array.from({ length: count }, () => new FakeTrack(mode === 'voice' ? 'audio' : 'video'))
  const stream = {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter(track => track.kind === 'audio'),
    getVideoTracks: () => tracks.filter(track => track.kind === 'video'),
  } as unknown as MediaStream

  return { stream, tracks }
}

type Options = ConstructorParameters<typeof CaptureSession>[0]

function setup(mode: Mode) {
  const { stream, tracks: [track] } = device(mode)
  const request = vi.fn<Options['request']>().mockResolvedValue(stream)
  const close = vi.fn()
  const open = vi.fn<Options['open']>().mockImplementation(() => ({ ready: Promise.resolve(), close }))
  const change = vi.fn<Options['change']>()
  const session = new CaptureSession({ request, open, change })
  if (mode !== 'voice') {
    session.switchMode(mode)
  }

  return { session, request, open, change, close, track, stream }
}

const transitions: [Mode, Mode][] = [
  ['voice', 'avatar'], ['voice', 'cutout'],
  ['avatar', 'voice'], ['avatar', 'cutout'],
  ['cutout', 'voice'], ['cutout', 'avatar'],
]

describe('CaptureSession', () => {
  it.each(['voice', 'avatar', 'cutout'] as const)('не подменяет пропавший вход в %s', async mode => {
    const { session, request, open } = setup(mode)
    request.mockRejectedValueOnce(new DOMException('Unavailable', 'OverconstrainedError'))
    await session.start({ camera: 'webcam', microphone: 'mic', resolution: '1920x1080' })
    expect(session.view.source).toBe('stopped')
    expect(session.view.error).toMatch(mode === 'voice' ? /микрофон/ : /камер.*разрешени/)
    expect(request).toHaveBeenCalledOnce()
    expect(request.mock.calls[0][0]).toEqual(mode === 'voice'
      ? { audio: { deviceId: { exact: 'mic' } }, video: false }
      : {
          audio: false,
          video: {
            deviceId: { exact: 'webcam' },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            frameRate: { ideal: 30 },
          },
        })
    expect(open).not.toHaveBeenCalled()

    await session.start()
    expect(request).toHaveBeenCalledTimes(2)
    expect(session.view.source).toBe(mode === 'voice' ? 'microphone' : 'camera')
    expect(session.view.error).toBe('')
    session.stop()
  })

  it('начинает с Voice и демо без открытия устройств', () => {
    const { session, request, open } = setup('voice')

    expect(session.view).toEqual({ mode: 'voice', source: 'demo', error: '', revision: 0 })
    expect(request).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })

  it('поздняя выдача доступа к прежней камере не заменяет выбранную камеру', async () => {
    const { session, request, open, track } = setup('avatar')
    const devices = { camera: 'first', microphone: '', resolution: '640x480' }
    const pending = deferred<MediaStream>()
    request.mockReturnValueOnce(pending.promise)
    const first = session.start(devices)
    session.stop()
    devices.camera = 'second'
    await session.start(devices)
    const late = device('avatar')
    pending.resolve(late.stream)
    await first

    expect(request.mock.calls[0][0].video).toMatchObject({ deviceId: { exact: 'first' } })
    expect(request.mock.calls[1][0].video).toMatchObject({ deviceId: { exact: 'second' } })
    expect(open).toHaveBeenCalledOnce()
    expect(late.tracks[0].readyState).toBe('ended')
    expect(track.readyState).toBe('live')
    expect(session.view.source).toBe('camera')
    session.stop()
  })

  it.each(transitions)('демо при переходе %s → %s не запрашивает доступ', (from, to) => {
    const { session, request, open } = setup(from)
    const revision = session.view.revision
    session.switchMode(to)

    expect(session.view).toMatchObject({ mode: to, source: 'demo' })
    expect(session.view.revision).toBeGreaterThan(revision)
    expect(request).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })

  it.each(transitions)('активный захват при переходе %s → %s', async (from, to) => {
    const { session, request, open, close, change, track, stream } = setup(from)
    const starting = session.start()
    expect(session.view.source).toBe('requesting')
    const pending = session.view.revision
    await starting

    expect(session.view.source).toBe(from === 'voice' ? 'microphone' : 'camera')
    expect(session.view.revision).toBeGreaterThan(pending)
    const [constraints] = request.mock.calls[0]
    expect(Boolean(constraints.audio)).toBe(from === 'voice')
    expect(Boolean(constraints.video)).toBe(from !== 'voice')
    expect(open).toHaveBeenCalledWith(from, stream, expect.any(Function))

    const revision = session.view.revision
    const reuse = from !== 'voice' && to !== 'voice'
    session.switchMode(to)
    expect(session.view).toMatchObject({ mode: to, source: reuse ? 'camera' : 'stopped', error: '' })
    expect(session.view.revision).toBeGreaterThan(revision)
    expect(change).toHaveBeenLastCalledWith(session.view, reuse)
    expect(request).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledTimes(1)
    expect(track.readyState).toBe(reuse ? 'live' : 'ended')
    expect(close).toHaveBeenCalledTimes(reuse ? 0 : 1)

    session.demo()
    expect(close).toHaveBeenCalledTimes(1)
    expect(track.readyState).toBe('ended')
    expect(session.view.source).toBe('demo')
  })

  it.each(['voice', 'avatar', 'cutout'] as const)('отказ и повторный запуск в %s', async mode => {
    const { session, request, open, track } = setup(mode)
    request.mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'))
    await session.start()
    expect(session.view.source).toBe('stopped')
    expect(session.view.error).toMatch(/\S/)
    expect(open).not.toHaveBeenCalled()

    await session.start()
    expect(session.view.error).toBe('')
    expect(session.view.source).toBe(mode === 'voice' ? 'microphone' : 'camera')
    session.stop()
    expect(session.view.source).toBe('stopped')
    expect(track.readyState).toBe('ended')
  })

  it.each(['voice', 'avatar'] as const)('обрыв дорожки %s завершает захват', async mode => {
    const { session, track, close } = setup(mode)
    await session.start()
    track.disconnect()

    expect(session.view.source).toBe('stopped')
    expect(session.view.error).toMatch(/\S/)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('повторные клики по запуску не создают второй запрос или драйвер', async () => {
    const { session, request, open } = setup('avatar')
    const pending = session.start()
    await session.start()
    await pending
    await session.start()

    expect(session.view.source).toBe('camera')
    expect(request).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledTimes(1)
  })

  it.each(['ended', 'missing'] as const)('не передаёт драйверу некорректный поток (%s)', async kind => {
    const { session, request, open } = setup('avatar')
    const invalid = device(kind === 'ended' ? 'avatar' : 'voice')
    if (kind === 'ended') {
      invalid.tracks[0].disconnect()
    }
    request.mockResolvedValueOnce(invalid.stream)
    await session.start()

    expect(open).not.toHaveBeenCalled()
    expect(session.view.source).toBe('stopped')
    expect(session.view.error).toMatch(/\S/)
    expect(invalid.tracks[0].readyState).toBe('ended')
  })

  it('закрывает драйвер при синхронном вызове fail внутри open', async () => {
    const { session, track, close, open } = setup('voice')
    open.mockImplementationOnce((_mode, _stream, fail) => {
      const error = new Error('Failure during open')
      fail(error)

      return { ready: Promise.reject(error), close }
    })
    await session.start()

    expect(session.view.source).toBe('stopped')
    expect(session.view.error).toMatch(/\S/)
    expect(track.readyState).toBe('ended')
    expect(close).toHaveBeenCalledTimes(1)
  })

  it.each(['voice', 'cutout'] as const)('при отсутствии устройства в %s демо запускается только по кнопке', async mode => {
    const { session, request, open } = setup(mode)
    request.mockRejectedValueOnce(new DOMException('No device', 'NotFoundError'))
    await session.start()
    expect(session.view.source).toBe('stopped')
    expect(session.view.error).toMatch(/\S/)

    session.demo()
    expect(session.view).toMatchObject({ mode, source: 'demo', error: '' })
    expect(request).toHaveBeenCalledTimes(1)
    expect(open).not.toHaveBeenCalled()
  })

  it.each(['stop', 'demo', 'switch'] as const)('закрывает все дорожки после отмены запроса через %s', async action => {
    const { session, request, open } = setup('avatar')
    const pending = deferred<MediaStream>()
    request.mockReturnValueOnce(pending.promise)
    const start = session.start()
    if (action === 'switch') {
      session.switchMode('cutout')
    } else {
      session[action]()
    }

    expect(session.view.source).toBe(action === 'demo' ? 'demo' : 'stopped')
    const before = { ...session.view }
    const late = device('avatar', 2)
    pending.resolve(late.stream)
    await start

    expect(session.view).toEqual(before)
    expect(open).not.toHaveBeenCalled()
    for (const track of late.tracks) {
      expect(track.readyState).toBe('ended')
    }
  })

  it.each(['resolve', 'reject'] as const)('старый запрос (%s) не влияет на новый захват', async outcome => {
    const { session, request, track, open } = setup('voice')
    const pending = deferred<MediaStream>()
    request.mockReturnValueOnce(pending.promise)
    const first = session.start()
    session.stop()
    await session.start()

    const current = { ...session.view }
    const old = device('voice')
    if (outcome === 'resolve') {
      pending.resolve(old.stream)
    } else {
      pending.reject(new Error('Denied'))
    }
    await first

    expect(session.view).toEqual(current)
    expect(current.source).toBe('microphone')
    expect(open).toHaveBeenCalledTimes(1)
    expect(track.readyState).toBe('live')
    if (outcome === 'resolve') {
      expect(old.tracks[0].readyState).toBe('ended')
    }
  })

  it.each(['resolve', 'reject'] as const)('поздняя инициализация (%s) не меняет новую сессию', async outcome => {
    const { session, request, open, track, close } = setup('avatar')
    const old = device('avatar')
    const init = deferred<void>()
    const oldClose = vi.fn()
    request.mockResolvedValueOnce(old.stream)
    open.mockReturnValueOnce({ ready: init.promise, close: oldClose })
    const first = session.start()
    await Promise.resolve()
    expect(open).toHaveBeenCalledTimes(1)
    expect(session.view.source).toBe('requesting')

    session.switchMode('cutout')
    expect(session.view.source).toBe('stopped')
    expect(old.tracks[0].readyState).toBe('ended')
    expect(oldClose).toHaveBeenCalledTimes(1)
    session.switchMode('avatar')
    await session.start()
    const current = { ...session.view }

    old.tracks[0].disconnect()
    open.mock.calls[0][2](new Error('Late failure'))
    if (outcome === 'resolve') {
      init.resolve()
    } else {
      init.reject(new Error('Late rejection'))
    }
    await first

    expect(session.view).toEqual(current)
    expect(current.source).toBe('camera')
    expect(track.readyState).toBe('live')
    expect(close).not.toHaveBeenCalled()
  })

  it.each(['open', 'ready', 'runtime'] as const)('освобождает камеру при ошибке %s', async stage => {
    const { session, open, track, close } = setup('avatar')
    const error = new Error('Failure')
    if (stage === 'open') {
      open.mockImplementationOnce(() => {
        throw error
      })
    } else if (stage === 'ready') {
      open.mockImplementationOnce(() => ({ ready: Promise.reject(error), close }))
    }
    await session.start()
    if (stage === 'runtime') {
      session.switchMode('cutout')
      session.switchMode('avatar')
      open.mock.calls[0][2](error)
    }

    expect(session.view.source).toBe('stopped')
    expect(session.view.error).toMatch(/\S/)
    expect(track.readyState).toBe('ended')
    expect(close).toHaveBeenCalledTimes(stage === 'open' ? 0 : 1)
  })
})
