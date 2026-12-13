import { effectScope, watch } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { demoFrame } from '../../src/core/demo'
import { measureFace } from '../../src/core/face'
import { createCamera } from '../../src/media/camera'
import { usePhoneCamera } from '../../web/client/usePhoneCamera'

vi.mock(import('../../src/media/camera'), async importOriginal => ({
  ...await importOriginal(),
  createCamera: vi.fn(),
}))
const open = vi.mocked(createCamera)
const face = measureFace(demoFrame(0).sample)!

function fakeStream(deviceId = 'front') {
  const track = Object.assign(new EventTarget(), {
    readyState: 'live',
    getSettings: () => ({ deviceId }),
    stop: vi.fn(),
  })
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [track],
  } as unknown as MediaStream
  return { stream, track }
}

function pending<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function setup() {
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const orientation = new EventTarget()
  const browser = Object.assign(new EventTarget(), { screen: { orientation } })
  const source = fakeStream()
  const request = vi.fn<MediaDevices['getUserMedia']>().mockResolvedValue(source.stream)
  const enumerate = vi.fn().mockResolvedValue([
    { kind: 'videoinput', deviceId: 'front', label: 'Передняя' },
    { kind: 'videoinput', deviceId: 'back', label: '' },
    { kind: 'videoinput', deviceId: '', label: 'Скрыта' },
    { kind: 'audioinput', deviceId: 'microphone', label: 'Микрофон' },
  ])
  const mediaDevices = Object.assign(new EventTarget(), { getUserMedia: request, enumerateDevices: enumerate })
  vi.stubGlobal('navigator', { mediaDevices })
  vi.stubGlobal('document', page)
  vi.stubGlobal('window', browser)
  const output = { pose: vi.fn(), lost: vi.fn(), allowed: vi.fn(() => true), cutout: vi.fn(() => false) }
  const driver = { ready: Promise.resolve(), setMode: vi.fn(), close: vi.fn() }
  open.mockReturnValue(driver)
  const scope = effectScope()
  const camera = scope.run(() => usePhoneCamera(output))!
  const callbacks = () => open.mock.calls[0][1]

  return { ...source, camera, scope, request, enumerate, page, browser, orientation, output, driver, callbacks }
}

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

describe('Камера телефона', () => {
  it('отделяет пропуск лица от остановки камеры во время перехода', async () => {
    const { camera, callbacks, output, scope } = setup()
    await camera.start()
    const input = callbacks()
    input.receive(face, 100)
    camera.calibrate()
    input.missing!()
    input.missing!()
    expect(output.lost).toHaveBeenCalledExactlyOnceWith('idle')
    expect(camera.found.value).toBe(false)
    expect(camera.calibrated.value).toBe(true)
    camera.stop()
    expect(output.lost).toHaveBeenCalledTimes(2)
    expect(output.lost).toHaveBeenLastCalledWith('lost')
    scope.stop()
  })

  it('передаёт снимок именно этого измерения только для примерки вырезов', async () => {
    const { camera, output, driver, callbacks, scope } = setup()
    await camera.start()
    const frame = {} as ImageBitmap
    callbacks().receive(face, 100, frame)
    expect(output.pose).toHaveBeenLastCalledWith(expect.anything(), 100)
    output.cutout.mockReturnValue(true)
    camera.updateMode()
    expect(driver.setMode).toHaveBeenLastCalledWith(true)
    callbacks().receive(face, 200, frame)
    expect(output.pose).toHaveBeenLastCalledWith(expect.anything(), 200, face, frame)
    scope.stop()
  })

  it('не включает устройство до нажатия кнопки на видимой странице с разрешённым сеансом', async () => {
    const { camera, request, enumerate, page, output, driver, stream, track, scope } = setup()
    expect(camera.state.value).toBe('off')
    expect(request).not.toHaveBeenCalled()
    output.allowed.mockReturnValue(false)
    await camera.start()
    output.allowed.mockReturnValue(true)
    page.visibilityState = 'hidden'
    await camera.start()
    expect(request).not.toHaveBeenCalled()
    expect(enumerate).not.toHaveBeenCalled()
    page.visibilityState = 'visible'
    const first = camera.start()
    expect(camera.state.value).toBe('off')
    expect(camera.loading.value).toBe(true)
    await camera.start()
    await first
    expect(request).toHaveBeenCalledExactlyOnceWith({
      audio: false,
      video: {
        facingMode: { ideal: 'user' },
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 30 },
      },
    })
    expect(driver.setMode).toHaveBeenCalledExactlyOnceWith(false)
    expect(camera.stream.value).toBe(stream)
    expect(camera.state.value).toBe('on')
    expect(camera.loading.value).toBe(false)
    expect(camera.selected.value).toBe('front')
    expect(camera.devices.value).toEqual([{ id: 'front', name: 'Передняя' }, { id: 'back', name: 'Камера 2' }])
    scope.stop()
    expect(track.stop).toHaveBeenCalledOnce()
    expect(driver.close).toHaveBeenCalledOnce()
  })

  it('выводит только позу и время измерения, калибрует, отражает и сообщает о потере однократно', async () => {
    const { camera, callbacks, output, scope } = setup()
    await camera.start()
    const input = callbacks()
    input.clear()
    camera.calibrate()
    expect(camera.calibrated.value).toBe(false)
    expect(output.lost).not.toHaveBeenCalled()

    const measured = {
      ...face,
      expression: { blinkLeft: 1, blinkRight: 0, smileLeft: 0, smileRight: 0, jaw: 0.3 },
    }
    input.receive(measured, 125.25)
    expect(camera.found.value).toBe(true)
    const call = output.pose.mock.calls[0]
    expect(call).toHaveLength(2)
    expect(call[1]).toBe(125.25)
    expect(call[0]).toMatchObject({ blinkLeft: 0, blinkRight: 1, jaw: 0.3 })
    expect(Object.keys(call[0]).sort()).toEqual(['blinkLeft', 'blinkRight', 'jaw', 'roll', 'smileLeft', 'smileRight', 'x', 'y'])
    camera.mirror.value = false
    camera.calibrate()
    input.receive(measured, 220)
    expect(camera.calibrated.value).toBe(true)
    expect(output.pose.mock.calls[1][0]).toMatchObject({ jaw: 0, blinkLeft: 1, blinkRight: 0 })
    input.clear()
    input.clear()
    input.frozen?.(true)
    expect(camera.found.value).toBe(false)
    expect(camera.frozen.value).toBe(true)
    expect(output.lost).toHaveBeenCalledOnce()
    output.allowed.mockReturnValue(false)
    input.receive(measured, 310)
    expect(output.pose).toHaveBeenCalledTimes(2)
    scope.stop()
    expect(output.lost).toHaveBeenCalledOnce()
  })

  it('передаёт взгляд и брови без точек лица и снимков и калибрует их на самом телефоне', async () => {
    const { camera, callbacks, output, scope } = setup()
    await camera.start()
    const moving = measureFace(demoFrame(3020).sample)!
    callbacks().receive(moving, 100, {} as ImageBitmap)
    const call = output.pose.mock.calls[0]
    expect(call).toHaveLength(2)
    expect(Object.keys(call[0])).toHaveLength(12)
    expect(Object.values(call[0]).every(Number.isFinite)).toBe(true)
    expect(call[0].gazeX).toBeLessThan(-.5)
    expect(call[0].browLeft).toBeGreaterThan(.5)
    expect(call[0].browRight).toBe(0)
    camera.calibrate()
    callbacks().receive(moving, 200)
    expect(output.pose.mock.calls[1][0]).toMatchObject({ gazeX: 0, gazeY: 0, browLeft: 0, browRight: 0 })
    scope.stop()
  })

  it('при повороте сбрасывает нейтраль и инвалидирует кадр у прежнего драйвера', async () => {
    const { camera, request, callbacks, output, driver, orientation, scope } = setup()
    await camera.start()
    callbacks().receive(face, 100)
    camera.calibrate()
    orientation.dispatchEvent(new Event('change'))
    expect(output.lost).toHaveBeenCalledOnce()
    expect(camera.calibrated.value).toBe(false)
    expect(camera.found.value).toBe(false)
    expect(driver.setMode.mock.calls).toEqual([[false], [false]])
    expect(driver.close).not.toHaveBeenCalled()
    callbacks().receive(face, 240)
    expect(camera.found.value).toBe(true)
    expect(request).toHaveBeenCalledOnce()
    scope.stop()
  })

  it.each(['скрытие', 'pagehide', 'выход'])('отменяет поздний доступ при событии «%s» без автозапуска', async action => {
    const { camera, request, page, browser, scope, stream, track } = setup()
    const access = pending<MediaStream>()
    request.mockReturnValueOnce(access.promise)
    const start = camera.start()
    if (action === 'скрытие') {
      page.visibilityState = 'hidden'
      page.dispatchEvent(new Event('visibilitychange'))
      page.visibilityState = 'visible'
      page.dispatchEvent(new Event('visibilitychange'))
    } else if (action === 'pagehide') {
      browser.dispatchEvent(new Event('pagehide'))
      browser.dispatchEvent(new Event('pageshow'))
    } else {
      scope.stop()
    }
    access.resolve(stream)
    await start
    expect(open).not.toHaveBeenCalled()
    expect(track.stop).toHaveBeenCalledOnce()
    expect(camera.loading.value).toBe(false)
    expect(camera.stream.value).toBeNull()
    expect(request).toHaveBeenCalledOnce()
    scope.stop()
  })

  it('не принимает позднюю готовность трекера после паузы', async () => {
    const { camera, callbacks, driver, output, track, scope } = setup()
    const loading = pending<void>()
    driver.ready = loading.promise
    const start = camera.start()
    await Promise.resolve()
    camera.stop('Пауза')
    expect(track.stop).toHaveBeenCalledOnce()
    expect(driver.close).toHaveBeenCalledOnce()
    loading.resolve()
    await start
    callbacks().receive(face, 100)
    callbacks().fail(new Error())
    expect(output.pose).not.toHaveBeenCalled()
    expect(camera.message.value).toBe('Пауза')
    expect(camera.state.value).toBe('off')
    expect(camera.loading.value).toBe(false)
    scope.stop()
  })

  it('останавливает активную камеру при блокировке и игнорирует кадры старого трекера после возврата', async () => {
    const { camera, callbacks, request, page, output, track, driver, scope } = setup()
    await camera.start()
    callbacks().receive(face, 100)
    page.visibilityState = 'hidden'
    page.dispatchEvent(new Event('visibilitychange'))
    expect(output.lost).toHaveBeenCalledOnce()
    expect(camera.message.value).toMatch(/после скрытия/)
    expect(camera.state.value).toBe('off')
    expect(track.stop).toHaveBeenCalledOnce()
    expect(driver.close).toHaveBeenCalledOnce()
    page.visibilityState = 'visible'
    page.dispatchEvent(new Event('visibilitychange'))
    expect(request).toHaveBeenCalledOnce()
    expect(camera.stream.value).toBeNull()

    const next = fakeStream()
    request.mockResolvedValueOnce(next.stream)
    await camera.start()
    callbacks().receive(face, 200)
    callbacks().fail(new Error())
    expect(output.pose).toHaveBeenCalledOnce()
    expect(camera.stream.value).toBe(next.stream)
    expect(camera.state.value).toBe('on')
    open.mock.calls[1][1].receive(face, 300)
    expect(output.pose).toHaveBeenCalledTimes(2)
    scope.stop()
  })

  it('при выборе работающей камеры запрашивает точный ID, без замены и перезапуска после отказа', async () => {
    const { camera, request, track, driver, scope } = setup()
    await camera.start()
    const wrong = fakeStream()
    request.mockResolvedValueOnce(wrong.stream)
    camera.select('back')
    expect(track.stop).toHaveBeenCalledOnce()
    expect(driver.close).toHaveBeenCalledOnce()
    expect(request.mock.calls[1][0]).toMatchObject({ audio: false, video: { deviceId: { exact: 'back' } } })
    expect(request.mock.calls[1][0]?.video).not.toHaveProperty('facingMode')
    await Promise.resolve()
    expect(wrong.track.stop).toHaveBeenCalledOnce()
    expect(camera.stream.value).toBeNull()
    expect(camera.message.value).toMatch(/недоступна/)
    expect(camera.selected.value).toBe('')
    expect(camera.devices.value).toEqual([])
    camera.select('front')
    expect(request).toHaveBeenCalledTimes(2)
    scope.stop()
  })

  it.each(['ended', 'error', 'stop'])('после %s снова начинает с фронтальной камеры только по кнопке', async cause => {
    const { camera, request, scope } = setup()
    const rear = fakeStream('back')
    await camera.start()
    if (cause === 'error') request.mockRejectedValueOnce(new DOMException('No lens', 'NotFoundError'))
    else request.mockResolvedValueOnce(rear.stream)

    camera.select('back')
    await Promise.resolve()
    await Promise.resolve()
    if (cause === 'ended') rear.track.dispatchEvent(new Event('ended'))
    if (cause === 'stop') camera.stop()
    expect(camera.stream.value).toBeNull()
    expect(camera.selected.value).toBe('')
    expect(camera.devices.value).toEqual([])
    expect(request).toHaveBeenCalledTimes(2)
    await camera.start()
    expect(request.mock.calls[2][0]?.video).toMatchObject({ facingMode: { ideal: 'user' } })
    expect(request.mock.calls[2][0]?.video).not.toHaveProperty('deviceId')
    scope.stop()
  })

  it('отменяет старые индексы при перестановке, добавлении или потере камер', async () => {
    const { camera, request, enumerate, scope } = setup()
    await camera.start()
    const update = async () => {
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'))
      await Promise.resolve()
      return camera.deviceRevision.value
    }
    const capture = camera.captureId.value
    const first = camera.deviceRevision.value
    expect(await update()).toBe(first)
    enumerate.mockResolvedValueOnce([
      { kind: 'videoinput', deviceId: 'back' },
      { kind: 'videoinput', deviceId: 'front' },
    ])
    const swapped = await update()
    expect(swapped).toBeGreaterThan(first)
    expect(camera.devices.value[1].id).toBe('front')
    enumerate.mockRejectedValueOnce(new Error('permissions'))
    const unavailable = await update()
    expect(unavailable).toBeGreaterThan(swapped)
    expect(camera.devices.value).toHaveLength(0)
    expect(await update()).toBeGreaterThan(unavailable)
    expect(camera.captureId.value).toBe(capture)
    expect(request).toHaveBeenCalledOnce()
    scope.stop()
  })

  it('не запрашивает доступ повторно при потере связи во время уведомления об изменении статуса', async () => {
    const { camera, request, scope } = setup()
    request.mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'))
    await camera.start()
    expect(camera.state.value).toBe('error')
    scope.run(() => watch(camera.state, () => camera.stop('Связь потеряна'), { flush: 'sync' }))
    await camera.start()
    expect(request).toHaveBeenCalledOnce()
    expect(camera.state.value).toBe('off')
    expect(camera.message.value).toBe('Связь потеряна')
    scope.stop()
  })

  it.each(['ended', 'fail'])('после отказа можно повторить, при %s камера полностью освобождается', async kind => {
    const { camera, request, track, callbacks, driver, scope } = setup()
    request.mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'))
    await camera.start()
    expect(camera.message.value).toMatch(/запрещён/)
    expect(camera.state.value).toBe('error')
    await camera.start()
    expect(camera.state.value).toBe('on')
    expect(camera.message.value).toBe('')
    if (kind === 'ended') {
      track.dispatchEvent(new Event('ended'))
    } else {
      callbacks().fail(new Error())
    }
    expect(camera.message.value).toMatch(/\S/)
    expect(camera.state.value).toBe('error')
    expect(camera.stream.value).toBeNull()
    expect(driver.close).toHaveBeenCalledOnce()
    expect(track.stop).toHaveBeenCalledOnce()
    scope.stop()
  })
})
