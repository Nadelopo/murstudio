import type { FacePose } from '../../src/core/face'
import type { createScene } from '../../src/scene/render'
import type { Stamp } from '../shared/fragments'
import { MotionReceiver } from '../shared/motion'
import { readCameraMessage } from '../shared/phoneControls'
import type { FragmentLayout } from '../../src/scene/cutout'
import type { SourceState } from '../shared/protocol'
import { supportsWebP } from './codec'
import { FragmentReceiver } from './fragmentReceiver'
import { playback } from './playback'

export type MotionFrame = { pose: FacePose; expires: number }
export type TileFrame = MotionFrame & { data: Uint8Array<ArrayBuffer> }
type Preview = {
  layout(): FragmentLayout
  motion(frame?: MotionFrame): void
  tiles(frame?: TileFrame): void
}

export function phonePlayback(scene: ReturnType<typeof createScene>, send: (text: string) => boolean,
  preview?: Preview) {
  let layout: FragmentLayout | undefined
  const display = playback(scene)
  let motion: MotionReceiver | undefined
  let fragments: FragmentReceiver | undefined
  let latest: {
    pose: FacePose
    expires: number
  } | undefined
  let generation: number | undefined
  let session = ''
  let visibleUntil = 0
  let supported = false
  let extended = false

  function clear(reason?: 'idle') {
    const expires = latest && (visibleUntil || latest.expires)
    latest = undefined
    preview?.motion()
    preview?.tiles()
    visibleUntil = 0
    fragments?.reset()
    if (reason === 'idle' && expires) {
      scene.unmask()
      scene.reactions.reset()
      display.idle(scene.drawing().pose, expires)
      return
    }
    display.clear()
  }

  function draw(pose: FacePose, expires: number, stamp?: Stamp) {
    latest = { pose, expires }
    preview?.motion(latest)
    if (stamp) {
      fragments?.pose(stamp, pose, expires)
    }
    // Пока видны пиксели, двигать их может только та же пара позы и снимка.
    if (!visibleUntil) {
      display.pose(pose, expires)
    }
    // Жесты идут строго по числовому каналу. Опоздавший WebP может
    // показывать начало движения, но не должен повторно взводить реакцию.
    scene.reactions.follow(pose)
  }

  function fallback() {
    if (!visibleUntil) return
    preview?.tiles()
    visibleUntil = 0
    if (latest && latest.expires > performance.now()) {
      // Пропал только WebP. Жест всё ещё удерживается на числовом канале.
      scene.unmask()
      display.pose(latest.pose, latest.expires)
    } else {
      display.clear()
    }
  }

  function configure() {
    latest = undefined
    fragments?.close()
    fragments = undefined
    supported = false
    clear()
    motion?.configure(generation)
    if (!generation || !session) return

    const current = new FragmentReceiver(session, generation, (pose, image, expires, data) => {
      if (document.hidden) return

      display.pose(pose, expires, current => {
        visibleUntil = expires
        scene.fragments(current, image, preview?.layout() ?? layout)
        preview?.tiles({ pose, expires, data })
      })
    }, fallback)
    fragments = current
    supportsWebP().then(ok => {
      if (fragments !== current) return

      supported = ok
      motion?.configure(generation, ok && !document.hidden)
    })
  }

  return {
    source(state: SourceState) {
      layout = undefined
      generation = state.source === 'phone' && state.mode === 'cutout' ? state.generation : undefined
      configure()
    },
    ready(id: string) {
      motion?.close()
      layout = undefined
      session = id
      motion = new MotionReceiver(id, send, draw, clear)
      configure()
      motion.start(extended)
    },
    receive(data: string) {
      if (!preview && generation && data.includes('"control"')) {
        const message = readCameraMessage(data, session, generation)
        if (message?.kind === 'layout') layout = message.value
        if (message?.kind === 'hideFace') fragments?.reset()
        return
      }
      if (!document.hidden) {
        motion?.receive(data)
      }
    },
    binary(packet: ArrayBuffer) {
      if (!document.hidden && supported) {
        fragments?.receive(packet)
      }
    },
    fragments(ready: boolean) {
      if (!ready) {
        fragments?.reset()
      }
    },
    visibility() {
      if (generation && supported) {
        motion?.configure(generation, !document.hidden)
      } else {
        motion?.reset()
      }
    },
    reset(requestExtended = extended) {
      extended = requestExtended
      motion?.reset(extended)
    },
    close() {
      session = ''
      motion?.close()
      motion = undefined
      fragments?.close()
      fragments = undefined
      clear()
    },
  }
}
