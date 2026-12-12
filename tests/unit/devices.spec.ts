import { afterEach, describe, expect, it, vi } from 'vitest'
import { constraintsFor, defaultDevices, resolutions } from '../../src/core/devices'
import { createDeviceList } from '../../src/media/devices'

describe('Ограничения захвата', () => {
  it('по умолчанию использует только один вид входа, без явного ID', () => {
    expect(constraintsFor('voice', defaultDevices())).toEqual({ audio: true, video: false })
    expect(constraintsFor('avatar', defaultDevices())).toEqual({
      audio: false,
      video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
    })
  })

  it('в Voice запрашивает только точный ID микрофона', () => {
    const devices = { camera: 'video-1', microphone: 'audio-1', resolution: '1280x720' }
    expect(constraintsFor('voice', devices)).toEqual({
      audio: { deviceId: { exact: 'audio-1' } }, video: false,
    })
  })

  it.each([[320, 240], [640, 480], [1280, 720], [1920, 1080]])(
    'в обоих видеорежимах ID обязателен, размер %i×%i желателен',
    (width, height) => {
      const resolution = width + 'x' + height
      expect(resolutions).toContain(resolution)
      const devices = { camera: 'video-2', microphone: 'audio-3', resolution }
      for (const mode of ['avatar', 'cutout'] as const) {
        expect(constraintsFor(mode, devices)).toEqual({
          audio: false,
          video: {
            deviceId: { exact: 'video-2' },
            width: { ideal: width },
            height: { ideal: height },
            frameRate: { ideal: 30 },
          },
        })
      }
    },
  )

  it('не передаёт неизвестный размер в запрос доступа', () => {
    expect(constraintsFor('cutout', { ...defaultDevices(), resolution: 'bad' }))
      .toEqual(constraintsFor('cutout', defaultDevices()))
  })
})

const camera = { kind: 'videoinput', deviceId: 'v1', label: 'Камера' } as MediaDeviceInfo
const microphone = { kind: 'audioinput', deviceId: '', label: '' } as MediaDeviceInfo
const speaker = { kind: 'audiooutput', deviceId: 's1' } as MediaDeviceInfo

function setup() {
  const media = new EventTarget()
  const getUserMedia = vi.fn()
  const enumerateDevices = vi.fn<MediaDevices['enumerateDevices']>()
    .mockResolvedValue([camera, microphone, speaker])
  const mediaDevices = Object.assign(media, { enumerateDevices, getUserMedia })
  vi.stubGlobal('navigator', { mediaDevices })
  const listener = vi.fn()
  const list = createDeviceList(listener)

  return { media, enumerateDevices, getUserMedia, listener, list }
}

describe('Обновление списка устройств', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('перечисляет входы по запросу и при devicechange без вызова getUserMedia', async () => {
    const { media, enumerateDevices, getUserMedia, listener, list } = setup()
    expect(enumerateDevices).not.toHaveBeenCalled()
    await list.refresh()
    expect(listener).toHaveBeenCalledExactlyOnceWith([camera, microphone], '')

    enumerateDevices.mockResolvedValueOnce([speaker])
    media.dispatchEvent(new Event('devicechange'))
    await vi.waitFor(() => expect(listener).toHaveBeenLastCalledWith([], ''))
    expect(getUserMedia).not.toHaveBeenCalled()
    list.dispose()
  })

  it.each(['ответ', 'ошибка'])('поздний результат (%s) не стирает актуальный список', async kind => {
    const { enumerateDevices, listener, list } = setup()
    let finish!: () => void
    enumerateDevices.mockReturnValueOnce(new Promise((resolve, reject) => {
      finish = () => kind === 'ответ' ? resolve([]) : reject(new Error('late'))
    }))
    const old = list.refresh()
    await list.refresh()
    finish()
    await old
    expect(listener).toHaveBeenCalledExactlyOnceWith([camera, microphone], '')
    list.dispose()
  })

  it('объясняет ошибку без подробностей устройства и снимает её после успешного повтора', async () => {
    const { enumerateDevices, listener, list } = setup()
    enumerateDevices.mockRejectedValueOnce(new Error('private device label'))
    await list.refresh()
    expect(listener).toHaveBeenCalledWith([], expect.stringMatching(/список устройств/))
    expect(listener.mock.calls[0][1]).not.toContain('private')
    await list.refresh()
    expect(listener).toHaveBeenLastCalledWith([camera, microphone], '')
    list.dispose()
  })

  it('возвращает ошибку, если браузер не предоставляет MediaDevices', async () => {
    vi.stubGlobal('navigator', {})
    const listener = vi.fn()
    const list = createDeviceList(listener)
    await list.refresh()
    expect(listener).toHaveBeenCalledWith([], expect.stringMatching(/список устройств/))
    list.dispose()
  })

  it('при закрытии снимает подписку и отменяет ожидающий запрос', async () => {
    const { media, enumerateDevices, listener, list } = setup()
    const remove = vi.spyOn(media, 'removeEventListener')
    const pending = list.refresh()
    list.dispose()
    list.dispose()
    await pending
    media.dispatchEvent(new Event('devicechange'))
    await list.refresh()
    expect(remove).toHaveBeenCalledExactlyOnceWith('devicechange', list.refresh)
    expect(enumerateDevices).toHaveBeenCalledOnce()
    expect(listener).not.toHaveBeenCalled()
  })
})
