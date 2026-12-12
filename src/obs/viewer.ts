import { cat } from '../scene/character'
import { createReceiver } from './receiver'
import { PrivateStream } from './stream'
import { showOutput, type LocalOutput } from '../../web/client/output'
import type { SourceState } from '../../web/shared/protocol'
import type { SceneFrame } from './protocol'
import type { createScene } from '../scene/render'
import './viewer.css'
import { emptyWardrobe } from '../art/model'

function local(root: SVGSVGElement, scene: ReturnType<typeof createScene>, resetPhone: () => void): LocalOutput {
  const receiver = createReceiver(root, scene)
  let state: SourceState | undefined
  let events: PrivateStream | undefined
  let hasArt = false
  let hasPreset = false
  let revision = 0
  root.style.display = 'none'

  function visibility() {
    root.style.display = hasArt && hasPreset && state && state.source !== 'stopped' ? '' : 'none'
  }

  function clear() {
    if (state?.source !== 'phone') {
      receiver.clear()
    }
  }

  return {
    character(id) {
      receiver.select(id)
      hasPreset = true
      visibility()
    },
    access(token) {
      revision++
      hasArt = false
      hasPreset = false
      events?.close()
      receiver.clear()
      receiver.wardrobe(emptyWardrobe())
      state = undefined
      root.style.display = 'none'
      if (!token) return

      events = new PrivateStream('/_mur/view', token)
      events.addEventListener('wardrobe', async event => {
        const ticket = ++revision
        resetPhone()
        hasArt = false
        visibility()
        receiver.wardrobe(JSON.parse((event as MessageEvent).data))
        const image = root.querySelector<SVGImageElement>('image[data-art]')
        if (image) {
          try {
            const bitmap = new Image()
            bitmap.src = image.href.baseVal
            await bitmap.decode()
          } catch {
            return
          }
        }
        if (ticket === revision) {
          hasArt = true
          visibility()
        }
      })
      events.addEventListener('frame', event => {
        const frame: SceneFrame = JSON.parse((event as MessageEvent).data)
        if (!state || state.source === 'phone' || state.source === 'idle' || state.source === 'stopped' ||
          frame.generation !== state.generation || frame.mode !== state.mode) return

        receiver.receive(frame)
      })
      events.addEventListener('clear', clear)
      events.onerror = clear
    },
    source(next) {
      receiver.clear()
      state = next
      visibility()
    },
  }
}

export function showViewer(host: HTMLElement, fragment: string | null) {
  host.className = 'output'
  if (fragment !== null) {
    showOutput(host, fragment, local)
    return
  }

  host.innerHTML = cat
  const root = host.querySelector('svg')!
  root.querySelector('#decoration')?.remove()
  const receiver = createReceiver(root)
  let events: EventSource | undefined

  function hide() {
    root.style.display = 'none'
    receiver.clear()
  }

  function close() {
    events?.close()
    events = undefined
    hide()
  }

  function open() {
    if (events) return

    events = new EventSource('/_mur/view')
    events.addEventListener('frame', event => {
      receiver.receive(JSON.parse(event.data))
      root.style.display = ''
    })
    events.addEventListener('clear', hide)
    events.onerror = hide
  }

  hide()
  open()
  window.addEventListener('pagehide', close)
  window.addEventListener('pageshow', open)
}
