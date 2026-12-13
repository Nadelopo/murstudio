import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FacePose } from '../../../src/core/face'
import type { SceneFrame } from '../../../src/obs/protocol'
import { createReceiver } from '../../../src/obs/receiver'
import { ReactionEngine, signals } from '../../../src/reactions/engine'
import { phonePlayback } from '../../../web/client/phonePlayback'
import { packFragments } from '../../../web/shared/fragments'
import { MotionSender } from '../../../web/shared/motion'
import { cameraMessage } from '../../../web/shared/phoneControls'

vi.mock('../../../src/scene/character', () => ({ dress: vi.fn(), wear: vi.fn() }))
vi.mock('../../../src/scene/render', () => ({ createScene: vi.fn() }))
vi.mock('../../../web/client/codec', () => ({ supportsWebP: async () => true }))

const pose = {
  x: 0, y: 0, roll: .1, jaw: .3, blinkLeft: 1, blinkRight: 0, smileLeft: 0, smileRight: 0,
  gazeX: .4, gazeY: -.2, browLeft: 0, browRight: 1,
}
const latest = { ...pose, jaw: .8, gazeX: -.75, browLeft: 1 }
const scene = {
  pose: vi.fn(), fragments: vi.fn(), unmask: vi.fn(), clear: vi.fn(), replay: vi.fn(),
  reactions: { follow: vi.fn(), replay: vi.fn(), configure: vi.fn() },
}
const target = scene as unknown as Parameters<typeof phonePlayback>[0]

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { hidden: false })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
})

afterEach(() => {
  vi.clearAllTimers()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function connect() {
  const session = 's'.repeat(22)
  const generation = 9
  const sender = new MotionSender(session, text => {
    player.receive(text)
    return true
  })
  const player = phonePlayback(target, text => {
    sender.receive(text)
    return true
  })
  player.reset(true)
  player.source({ type: 'source', source: 'phone', mode: 'cutout', generation })
  player.ready(session)
  await Promise.resolve()
  vi.advanceTimersByTime(1)
  vi.clearAllMocks()

  function capture(value: FacePose = pose) {
    const stamp = sender.pose(value, performance.now(), generation)!
    // Проверяемый заголовок VP8L 480 × 112. Декодер подменён ниже.
    const bytes = new Uint8Array([
      ...Buffer.from('RIFF'), 18, 0, 0, 0, ...Buffer.from('WEBPVP8L'), 6, 0, 0, 0, 0x2f, 0xdf, 0xc1, 0x1b, 0x10, 0,
    ])
    player.binary(packFragments(stamp, bytes.buffer)!)
  }
  return { player, capture, sender, generation, session }
}

function delayWebP() {
  const image = { width: 480, height: 112, close: vi.fn() }
  let release!: () => void
  const decode = new Promise(resolve => { release = () => resolve(image) })
  vi.stubGlobal('createImageBitmap', () => decode)
  return { image, decode, release }
}

it('после пропуска вырезов возвращает живую позу без сброса эффекта до 300 мс от второго снимка', async () => {
  const { player, capture, sender, generation } = await connect()
  const image = { width: 480, height: 112, close: vi.fn() }
  vi.stubGlobal('createImageBitmap', async () => image)
  capture()
  await Promise.resolve()
  expect(scene.fragments).toHaveBeenCalledExactlyOnceWith(pose, image, undefined)
  vi.advanceTimersByTime(100)
  sender.pose(latest, performance.now(), generation)
  expect(scene.reactions.follow).toHaveBeenLastCalledWith(latest)
  vi.advanceTimersByTime(199)
  expect(scene.unmask).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(scene.unmask).toHaveBeenCalledOnce()
  expect(scene.pose).toHaveBeenLastCalledWith(latest)
  expect(scene.reactions.follow).toHaveBeenLastCalledWith(latest)
  vi.advanceTimersByTime(99)
  expect(scene.clear).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(scene.clear).toHaveBeenCalledOnce()
  player.close()
  expect(vi.getTimerCount()).toBe(0)
})

it('опоздавший нейтральный WebP не запускает повторную реакцию на удерживаемое подмигивание', async () => {
  const { player, capture, sender, generation } = await connect()
  const engine = new ReactionEngine([
    { on: 'wink', target: 'ears', action: 'rotate', degrees: 14, durationMs: 80, cooldownMs: 100 },
  ])
  const tick = (value: FacePose) => engine.step(signals(value), performance.now())
  scene.reactions.follow.mockImplementation(tick)
  const { image, decode, release } = delayWebP()
  const open = { ...pose, blinkLeft: 0 }
  capture(open)
  vi.advanceTimersByTime(70)
  sender.pose(latest, performance.now(), generation)
  vi.advanceTimersByTime(40)
  expect(tick(latest)).toMatchObject([{ target: 'ears', degrees: 14 }])

  vi.advanceTimersByTime(40)
  release()
  await decode
  expect(scene.fragments).toHaveBeenCalledExactlyOnceWith(open, image, undefined)
  vi.advanceTimersByTime(150)
  expect(scene.unmask).toHaveBeenCalledOnce()
  expect(scene.pose).toHaveBeenLastCalledWith(latest)
  vi.advanceTimersByTime(40)
  expect(tick(latest)).toEqual([])
  expect(scene.reactions.follow.mock.calls).toEqual([[open], [latest]])
  player.close()
})

it('скрытие лица снимает маску и отменяет запоздалый WebP, сохраняя позу и реакцию', async () => {
  const { player, capture, session, generation } = await connect()
  vi.stubGlobal('createImageBitmap', async () => ({ width: 480, height: 112, close: vi.fn() }))
  capture()
  await Promise.resolve()
  expect(scene.fragments).toHaveBeenCalledOnce()
  const { image, decode, release } = delayWebP()
  vi.advanceTimersByTime(65)
  capture(latest)
  player.receive(cameraMessage(session, generation + 1, { kind: 'hideFace' })!)
  expect(scene.unmask).not.toHaveBeenCalled()
  player.receive(cameraMessage(session, generation, { kind: 'hideFace' })!)
  expect(scene.unmask).toHaveBeenCalledOnce()
  expect(scene.pose).toHaveBeenLastCalledWith(latest)
  release()
  await decode
  expect(image.close).toHaveBeenCalledOnce()
  expect(scene.fragments).toHaveBeenCalledOnce()
  expect(scene.clear).not.toHaveBeenCalled()
  expect(scene.reactions.follow.mock.calls).toEqual([[pose], [latest]])
  player.close()
})

it.each(['герой', 'отзыв'])('отменяет показ начатого декодирования при сбросе — %s', async reason => {
  const { player, sender, capture, generation } = await connect()
  const { image, decode, release } = delayWebP()
  capture()
  if (reason === 'герой') {
    player.reset(false)
  } else {
    sender.lost()
  }
  expect(scene.clear).toHaveBeenCalled()
  release()
  await decode
  expect(image.close).toHaveBeenCalledOnce()
  expect(scene.fragments).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  sender.pose(latest, performance.now(), generation)
  const shown = scene.pose.mock.lastCall![0]
  expect(shown.jaw).toBe(latest.jaw)
  expect(shown.gazeX).toBe(reason === 'герой' ? undefined : latest.gazeX)
  player.close()
  expect(vi.getTimerCount()).toBe(0)
})

function delayMask() {
  let load!: () => void
  vi.stubGlobal('Image', class {
    onload!: () => void
    set src(_value: string) {
      load = this.onload
    }
  })
  const receiver = createReceiver({} as SVGSVGElement, target)
  return { receiver, load: () => load() }
}

it('фоновый OBS воспроизводит фазу реакции и свежую позу, игнорирует прошлую ревизию', () => {
  const { receiver, load } = delayMask()
  const frame: SceneFrame = {
    mode: 'cutout', character: 'cat', masked: true, captured: Date.now(),
    drawing: { pose, shake: 0, time: 0 }, mask: 'data:image/webp;base64,masked',
  }
  receiver.receive(frame)
  load()
  vi.clearAllMocks()
  vi.advanceTimersByTime(120)
  const drawing = { ...frame.drawing, pose: latest }
  const effects = [{ target: 'ears', x: 0, y: 0, degrees: 6, scale: 1, opacity: 1 }]
  receiver.receive({ ...frame, captured: Date.now(), drawing, reactions: { speech: 0, shout: 0, effects } })
  vi.advanceTimersByTime(179)
  expect(scene.replay).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(scene.replay).toHaveBeenCalledExactlyOnceWith(drawing, undefined)
  expect(scene.reactions.replay).toHaveBeenCalledExactlyOnceWith(effects)
  expect(scene.clear).not.toHaveBeenCalled()

  receiver.wardrobe({ revision: 1, active: false, character: null })
  load()
  receiver.receive({ ...frame, captured: Date.now() })
  expect(scene.replay).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('поздняя маска ПК не накрывает другой встроенный образ с той же ревизией', () => {
  const { receiver, load } = delayMask()
  receiver.receive({
    character: 'cat', captured: Date.now(), mode: 'cutout', masked: true, mask: 'data:image/webp;base64,masked',
    drawing: { pose, shake: 0, time: 0 },
  })
  receiver.select('panda')
  vi.clearAllMocks()
  load()
  expect(scene.replay).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
