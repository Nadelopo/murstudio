import { cat, dress } from '../../src/scene/character'
import { createScene } from '../../src/scene/render'
import '../../src/obs/viewer.css'
import { MotionReceiver } from '../shared/motion'
import { viewerKeys } from './keys'
import { endpoint } from './peer'
import { playback } from './playback'

export function showOutput(host: HTMLElement, fragment: string) {
  host.innerHTML = cat
  const root = host.querySelector('svg')!
  root.querySelector('#decoration')?.remove()
  const scene = createScene(root)
  const display = playback(scene)
  const keys = viewerKeys(fragment)
  if (!keys) return

  let motion: MotionReceiver | undefined
  const receiver = endpoint({ type: 'viewer', ...keys }, {
    change() { /* Статус соединения виден в панели, не в эфире. */ },
    character(id) {
      if (root.dataset.character === id) return
      dress(root, id)
      display.clear()
    },
    ready(session) {
      motion = new MotionReceiver(session, data => receiver.send(data), display.pose, display.clear)
      motion.start()
    },
    receive(data) {
      if (!document.hidden) motion?.receive(data)
    },
    clear() {
      motion?.close()
      motion = undefined
      display.clear()
    },
  })
  document.addEventListener('visibilitychange', () => motion?.reset())
  window.addEventListener('pagehide', receiver.close)
  window.addEventListener('pageshow', event => { if (event.persisted) receiver.start() })
  receiver.start()
}
