import { cat } from '../scene/character'
import { createReceiver } from './receiver'
import './viewer.css'

export function showViewer(host: HTMLElement) {
  host.className = 'output'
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
