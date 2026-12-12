import { cat, dress } from '../../src/scene/character'
import { createScene } from '../../src/scene/render'
import '../../src/obs/viewer.css'
import { viewerKeys } from './keys'
import { endpoint } from './peer'

export function showOutput(host: HTMLElement, fragment: string) {
  host.innerHTML = cat
  const root = host.querySelector('svg')!
  root.querySelector('#decoration')?.remove()
  const scene = createScene(root)
  const keys = viewerKeys(fragment)
  if (!keys) return

  let current = ''
  let seq = 0
  let wink = 0
  const receiver = endpoint({ type: 'viewer', ...keys }, {
    change() { /* Статус соединения виден в панели, не в эфире. */ },
    character(id) {
      dress(root, id)
      scene.clear()
    },
    ready(session) {
      current = session
      seq = 0
    },
    receive(data) {
      if (document.hidden) return
      try {
        const event = JSON.parse(data)
        if (!event || Object.keys(event).length !== 4 || event.v !== 1 || event.session !== current ||
            event.kind !== 'wink' || !Number.isSafeInteger(event.seq) || event.seq <= seq) return
        seq = event.seq
        clearTimeout(wink)
        scene.pose({ x: 0, y: 0, roll: 0, blinkLeft: 1, blinkRight: 0, smileLeft: 0, smileRight: 0, jaw: 0 })
        wink = window.setTimeout(scene.clear, 220)
      } catch {
        // Повреждённое сообщение не обновляет изображение.
      }
    },
    clear() {
      current = ''
      clearTimeout(wink)
      scene.clear()
    },
  })
  document.addEventListener('visibilitychange', scene.clear)
  window.addEventListener('pagehide', receiver.close)
  window.addEventListener('pageshow', event => { if (event.persisted) receiver.start() })
  receiver.start()
}
