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
  let visible = false
  let supported = false

  function clear() {
    latest = undefined
    preview?.motion()
    preview?.tiles()
    fragments?.reset()
    visible = false
    display.clear()
  }

  function draw(pose: FacePose, expires: number, stamp?: Stamp) {
    latest = { pose, expires }
    preview?.motion(latest)
    if (stamp) {
      fragments?.pose(stamp, pose, expires)
    }
    // Пока видны пиксели, двигать их может только та же пара позы и снимка.
    if (!visible) {
      display.pose(pose, expires)
      scene.reactions.follow(pose)
    }
  }

  function fallback() {
    preview?.tiles()
    visible = false
    if (latest && latest.expires > performance.now()) {
      // Пропал только WebP. Жест всё ещё удерживается на числовом канале.
      scene.unmask()
      display.pose(latest.pose, latest.expires)
      scene.reactions.follow(latest.pose)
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

      display.suspend()
      visible = true
      scene.fragments(pose, image, preview?.layout() ?? layout)
      preview?.tiles({ pose, expires, data })
      scene.reactions.follow(pose)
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
      layout = undefined
      session = id
      motion = new MotionReceiver(id, send, draw, clear)
      configure()
      motion.start()
    },
    receive(data: string) {
      if (!preview && generation && data.includes('"control"')) {
        const message = readCameraMessage(data, session, generation)
        if (message?.kind === 'layout') layout = message.value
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
    reset() {
      motion?.reset()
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
