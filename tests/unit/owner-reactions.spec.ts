import { afterEach, expect, it, vi } from 'vitest'
import { demoFrame } from '../../src/core/demo'
import { measureFace, type FacePose } from '../../src/core/face'
import { defaults } from '../../src/core/settings'
import { emptyWardrobe, fromVector } from '../../src/art/model'
import { createCamera } from '../../src/media/camera'
import type { CameraOutput } from '../../src/media/camera'
import { createOwner } from '../../src/obs/owner'
import type { Packet } from '../../src/obs/protocol'
import { SceneReactions } from '../../src/reactions/scene'

const painted = vi.hoisted(() => vi.fn())
vi.mock('../../src/media/demo-image', () => ({ createDemoImage: () => ({}) }))
vi.mock('../../src/media/camera', () => ({ createCamera: vi.fn() }))
vi.mock('../../src/scene/character', () => ({ cat: '', dress: vi.fn(), wear: vi.fn() }))
vi.mock('../../src/scene/render', () => ({
  createScene(root: SVGSVGElement) {
    const neutral: FacePose = {
      x: 0, y: 0, roll: 0, blinkLeft: 0, blinkRight: 0, smileLeft: 0, smileRight: 0, jaw: 0,
    }
    let pose = neutral
    const reactions = new SceneReactions(root)
    return {
      reactions,
      cutout: vi.fn(),
      unmask: vi.fn(),
      drawing: () => ({ pose }),
      pose(value: FacePose) { pose = value; painted(value) },
      clear() {
        pose = neutral
        reactions.reset()
      },
    }
  },
}))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('при смене правил между кадрами вырезов фон ждёт свежую позу, сохраняя камеру и калибровку', async () => {
  vi.useFakeTimers()
  let output!: CameraOutput
  let paint!: FrameRequestCallback
  const stop = vi.fn()
  const track = Object.assign(new EventTarget(), { readyState: 'live', label: 'Камера', stop })
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] }
  const packets: Packet[] = []
  const layer = { width: 1200, height: 880 }
  const root = { dataset: { character: 'cat' }, querySelector: () => layer }
  vi.stubGlobal('navigator', { mediaDevices: {
    enumerateDevices: async () => [{ label: track.label, deviceId: 'cam', kind: 'videoinput' }],
    getUserMedia: async () => stream,
  } })
  vi.stubGlobal('document', { createElement: () => ({
    querySelector: () => root, toDataURL: () => 'mask',
    getContext: () => ({ clearRect: vi.fn(), drawImage: vi.fn() }),
  }) })
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: false }),
    async murPublish(packet: Packet) { packets.push(structuredClone(packet)) },
  })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { paint = callback })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.mocked(createCamera).mockImplementation((_stream, callbacks) => {
    output = callbacks
    return { ready: Promise.resolve(), setMode: callbacks.clear, close: vi.fn() }
  })

  async function next() {
    vi.advanceTimersByTime(40)
    paint(performance.now())
    await vi.advanceTimersByTimeAsync(0)
    return packets.at(-1)!
  }

  const owner = createOwner()
  await owner.start({ source: 'camera', mode: 'cutout', label: track.label, settings: defaults() })
  const receive = (at: number) => output.receive(measureFace(demoFrame(at).sample)!, performance.now(), {} as ImageBitmap)
  receive(1240)
  owner.update({ action: 'calibrate' })
  expect((await next()).frame).toMatchObject({ masked: true, mask: 'mask' })
  receive(820)
  await next()

  owner.apply({
    ...emptyWardrobe(), revision: 1,
    presetRules: { cat: [{ on: 'smile', mode: 'continuous', action: 'jump', target: 'hero', height: 40 }] },
  })
  const idle = await next()
  expect(idle.readings).toMatchObject({ found: false, calibrated: true })
  expect(idle.frame).toMatchObject({ artRevision: 1, masked: false })
  expect(idle.frame.mask).toBeUndefined()
  expect(idle.frame.reactions).toBeUndefined()
  receive(820)
  const fresh = await next()
  expect(fresh.frame).toMatchObject({ artRevision: 1, masked: true, mask: 'mask' })
  expect(fresh.frame.reactions?.effects[0]?.y).toBeLessThan(0)
  expect(fresh.readings).toMatchObject({ found: true, calibrated: true })
  output.receive(measureFace(demoFrame(820).sample)!, performance.now())
  const withoutMask = await next()
  expect(withoutMask.frame.masked).toBe(false)
  expect(withoutMask.frame.mask).toBeUndefined()
  expect(withoutMask.frame.reactions?.effects[0]?.y).toBeLessThan(0)
  expect(withoutMask.readings.found).toBe(true)
  expect(Object.keys(withoutMask.frame.drawing.pose)).toHaveLength(8)

  const character = fromVector({
    kind: 'svg', x: 0, y: 0, width: 100, height: 100,
    children: [{ tag: 'g', name: 'brow-left', attrs: {}, children: [
      { tag: 'rect', attrs: { x: '20', y: '25', width: '15', height: '4' } },
    ] }],
  }, 'Бровь')
  owner.apply({ revision: 2, active: true, character })
  receive(3020)
  const drawing = (await next()).frame.drawing
  expect(Object.keys(drawing.pose)).toHaveLength(12)
  expect(Math.abs(drawing.pose.gazeX!)).toBeGreaterThan(.5)
  owner.apply({ revision: 3, active: false, character })
  receive(3020)
  expect(Object.keys((await next()).frame.drawing.pose)).toHaveLength(8)
  owner.update({ action: 'change', mode: 'cutout', settings: { ...defaults(), character: 'potato' } })
  expect((await next()).frame).toMatchObject({ character: 'potato', masked: false })
  receive(3020)
  const resumed = await next()
  expect(resumed.frame).toMatchObject({ character: 'potato', masked: true })
  expect(resumed.readings.calibrated).toBe(true)

  output.missing!()
  const releasing = await next()
  expect(releasing.readings).toMatchObject({ found: false, calibrated: true })
  expect(releasing.frame).toMatchObject({ captured: resumed.frame.captured, masked: false })
  expect(releasing.frame.mask).toBeUndefined()
  const moving = Math.abs(releasing.frame.drawing.pose.roll)
  expect(moving).toBeGreaterThan(0)
  expect(moving).toBeLessThan(Math.abs(resumed.frame.drawing.pose.roll))
  // Пока отрисовка стоит, повторный пустой результат не продлевает позу.
  output.missing!()
  vi.advanceTimersByTime(300)
  expect(painted).toHaveBeenLastCalledWith(expect.objectContaining({ roll: 0 }))
  expect(vi.getTimerCount()).toBe(0)
  expect((await next()).frame.drawing.pose.roll).toBe(0)
  receive(3020)
  const returning = await next()
  expect(Math.abs(returning.frame.drawing.pose.roll)).toBeGreaterThan(0)
  expect(Math.abs(returning.frame.drawing.pose.roll)).toBeLessThan(moving)

  expect(createCamera).toHaveBeenCalledOnce()
  expect(stop).not.toHaveBeenCalled()
  owner.close()
  expect(stop).toHaveBeenCalledOnce()
})
