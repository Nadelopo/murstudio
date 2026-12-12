import { afterEach, expect, it, vi } from 'vitest'
import { demoFrame } from '../../src/core/demo'
import { measureFace, type FacePose } from '../../src/core/face'
import { defaults } from '../../src/core/settings'
import { emptyWardrobe } from '../../src/art/model'
import { createCamera } from '../../src/media/camera'
import type { CameraOutput } from '../../src/media/camera'
import { createOwner } from '../../src/obs/owner'
import type { Packet } from '../../src/obs/protocol'
import { SceneReactions } from '../../src/reactions/scene'

vi.mock('../../src/media/demo-image', () => ({ createDemoImage: () => ({}) }))
vi.mock('../../src/media/camera', () => ({ createCamera: vi.fn() }))
vi.mock('../../src/scene/character', () => ({ cat: '', dress: vi.fn() }))
vi.mock('../../src/scene/render', () => ({
  createScene(root: SVGSVGElement) {
    let pose: FacePose | undefined
    const reactions = new SceneReactions(root)
    return {
      reactions,
      cutout: vi.fn(),
      drawing: () => ({ pose }),
      pose(value: FacePose) { pose = value },
      clear() {
        pose = undefined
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
  expect(createCamera).toHaveBeenCalledOnce()
  expect(stop).not.toHaveBeenCalled()
  owner.close()
  expect(stop).toHaveBeenCalledOnce()
})
