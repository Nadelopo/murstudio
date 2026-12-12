import { afterEach, describe, expect, it, vi } from 'vitest'
import { constraintsFor, defaultDevices, resolutions, uniqueInput } from '../../src/core/devices'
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

describe('Однозначный выбор устройства по имени', () => {
  const mic = { kind: 'audioinput', deviceId: 'mic', label: 'USB', groupId: 'g1' } as const
  const cam = { ...mic, kind: 'videoinput', deviceId: 'cam' } as const
  const output = { ...mic, kind: 'audiooutput', deviceId: 'speaker' } as const
  const alias = { ...mic, deviceId: 'default', label: 'По умолчанию — USB' }

  it('выбирает точное имя входа нужного типа, даже если так же названы выход и камера', () => {
    const entries = [output, cam, mic] as const
    expect(uniqueInput(entries, 'camera', 'USB')).toBe(cam)
    expect(uniqueInput(entries, 'microphone', 'USB')).toBe(mic)
    expect(uniqueInput(entries, 'microphone', 'usb')).toBeUndefined()
    expect(uniqueInput([cam, output], 'microphone', 'USB')).toBeUndefined()
  })

  it('не выбирает безымянные входы и устройства со скрытым ID', () => {
    expect(uniqueInput([{ ...mic, label: '' }], 'microphone', '')).toBeUndefined()
    expect(uniqueInput([{ ...cam, label: '  ' }], 'camera', '  ')).toBeUndefined()
    expect(uniqueInput([{ ...mic, deviceId: '' }], 'microphone', mic.label)).toBeUndefined()
  })

  it('не выбирает один из двух одноимённых физических входов', () => {
    const twin = { ...mic, deviceId: 'mic2', groupId: 'g2' }
    expect(uniqueInput([mic, twin], 'microphone', mic.label)).toBeUndefined()
    expect(uniqueInput([alias, mic, twin], 'microphone', alias.label)).toBeUndefined()
    expect(uniqueInput([cam, { ...cam, deviceId: 'cam2' }], 'camera', cam.label)).toBeUndefined()
  })

  it.each(['default', 'communications'])('сопоставляет псевдоним %s по группе без разбора языка', deviceId => {
    const local = { ...alias, deviceId }
    expect(uniqueInput([local, output, cam, mic], 'microphone', local.label)).toBe(mic)
    expect(uniqueInput([local, output, cam], 'microphone', local.label)).toBe(local)
    expect(uniqueInput([{ ...cam, deviceId }], 'camera', cam.label)).toBeUndefined()
  })

  it('пустые группы не связывают разные устройства', () => {
    const local = { ...alias, groupId: '' }
    const unrelated = { ...mic, groupId: '', label: 'Другой' }
    expect(uniqueInput([local, unrelated], 'microphone', local.label)).toBe(local)
  })

  it('предпочитает физический вход псевдониму с тем же именем и группой', () => {
    const local = { ...alias, label: mic.label }
    expect(uniqueInput([local, mic], 'microphone', mic.label)).toBe(mic)
    expect(uniqueInput([mic, { ...local, groupId: 'other' }], 'microphone', mic.label)).toBeUndefined()
  })

  it('отклоняет одинаковые псевдонимы и группу с несколькими физическими входами', () => {
    const otherAlias = { ...alias, deviceId: 'communications' }
    const line = { ...mic, deviceId: 'line', label: 'Линейный вход' }
    expect(uniqueInput([alias, otherAlias], 'microphone', alias.label)).toBeUndefined()
    expect(uniqueInput([alias, mic, line], 'microphone', alias.label)).toBeUndefined()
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
