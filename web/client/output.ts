import { cat, dress } from '../../src/scene/character'
import { createScene } from '../../src/scene/render'
import '../../src/obs/viewer.css'
import { viewerKeys } from './keys'
import { endpoint } from './peer'
import { phonePlayback } from './phonePlayback'
import type { SourceState } from '../shared/protocol'
import type { CharacterId } from '../../src/core/characters'

export type LocalOutput = {
  access(token: string): void
  source(state: SourceState): void
  character(id: CharacterId): void
}

export function showOutput(host: HTMLElement, fragment: string,
  local?: (root: SVGSVGElement, scene: ReturnType<typeof createScene>, reset: (extended: boolean) => void) => LocalOutput) {
  host.innerHTML = cat
  const root = host.querySelector('svg')!
  root.querySelector('#decoration')?.remove()
  const scene = createScene(root)
  const keys = viewerKeys(fragment)
  if (!keys) {
    root.style.display = 'none'
    return
  }

  const phone = phonePlayback(scene, data => receiver.send(data))
  const control = local?.(root, scene, phone.reset)
  const receiver = endpoint({ type: 'viewer', ...keys }, {
    access: control?.access,
    source(state) {
      phone.source(state)
      control?.source(state)
    },
    change() { /* Статус соединения виден в панели, не в эфире. */ },
    character(id) {
      const current = root.dataset.character
      if (control) {
        control.character(id)
      } else if (current !== id) {
        dress(root, id)
      }
      if (current !== root.dataset.character) {
        phone.reset(false)
      }
    },
    ready: phone.ready,
    receive: phone.receive,
    binary: phone.binary,
    fragments: phone.fragments,
    clear: phone.close,
  })
  document.addEventListener('visibilitychange', phone.visibility)
  window.addEventListener('pagehide', receiver.close)
  window.addEventListener('pageshow', event => { if (event.persisted) receiver.start() })
  receiver.start()
}
