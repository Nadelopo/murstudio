import cat from './cat.svg?raw'
import potato from './potato.png'
import { characterById, type CharacterId } from '../core/characters'

export { cat }
const layers = import.meta.glob<string>('./skins/*.svg', { eager: true, import: 'default', query: '?raw' })
const palettes: Record<CharacterId, [string, string, string]> = {
  cat: ['#964619', '#dc802d', '#ffca70'],
  potato: ['#79341a', '#c66723', '#ffdb8d'],
  frog: ['#116452', '#29b491', '#92f4bd'],
  shark: ['#24457b', '#338ada', '#79edff'],
  panda: ['#7f3347', '#cf4d5e', '#ffae95'],
  ghost: ['#6230a2', '#b669f4', '#e4b7ff'],
}

function parse(raw: string) {
  return new DOMParser().parseFromString(raw, 'image/svg+xml').documentElement
}

const templates = new Map<CharacterId, Element>()
function template(id: CharacterId) {
  let source = templates.get(id)
  if (!source) {
    source = parse(id === 'cat' ? cat : layers['./skins/' + id + '.svg'])
    if (id === 'potato') source.querySelector('image')!.setAttribute('href', potato)
    templates.set(id, source)
  }

  return source
}

// Меняются только неподвижные слои. Узлы анимации, Canvas и сессия сохраняются.
export function dress(root: SVGSVGElement, id: CharacterId) {
  if (root.dataset.character === id) return

  const source = template(id)
  function replace(target: string, from = target) {
    const current = root.querySelector('#' + target)!
    const layer = source.querySelector('#' + from)!
    current.replaceChildren(...Array.from(layer.childNodes, node => document.importNode(node, true)))
    if (target === 'front') {
      current.querySelector('#philtrum')?.setAttribute('display',
        root.querySelector('#inserts')?.getAttribute('visibility') === 'visible' ? 'none' : 'inline')
    }
  }

  root.querySelector('defs[data-costume]')?.remove()
  const defs = source.querySelector('defs')
  if (id !== 'cat' && defs) {
    const extra = document.importNode(defs, true)
    extra.setAttribute('data-costume', id)
    root.prepend(extra)
  }

  replace('body')
  replace('base')
  replace('front', id === 'cat' ? 'front' : 'overlay')
  const plain = id === 'potato'
  root.querySelector('#brows')!.setAttribute('display', plain ? 'none' : 'inline')
  root.querySelector('#decoration')?.setAttribute('display', plain ? 'none' : 'inline')
  for (const side of ['left', 'right']) {
    root.querySelector('#eye-' + side + ' use')!.setAttribute('href', plain ? '#potato-eye' : '#bright-eye')
    root.querySelector('#lid-' + side)!.setAttribute('href', plain ? '#potato-closed' : '#shut-eye')
  }
  // Вытянутый контур уже остальных голов. Оба слоя лица должны оставаться
  // на кожуре даже при предельных размерах и смещениях масок.
  for (const layer of root.querySelectorAll('#features, #inserts')) {
    if (plain) layer.setAttribute('transform', 'translate(105 95) scale(.78 .82)')
    else layer.removeAttribute('transform')
  }
  root.querySelector('#mouth')!.setAttribute('transform', plain ? 'translate(580 571)' : 'translate(584 547)')
  root.querySelector('#lip-edge')!.setAttribute('d', plain ? 'M-55 0Q0 24 55 0' : 'M-54 4C-58 24-19 20 0 0C18 20 55 24 54 4')
  const [mid, light, tint] = palettes[id]
  const iris = root.querySelectorAll('#iris stop')
  iris[2].setAttribute('stop-color', mid)
  iris[3].setAttribute('stop-color', light)
  const amber = root.querySelectorAll('#amber stop')
  amber[0].setAttribute('stop-color', id === 'cat' ? '#a44d21' : mid)
  amber[1].setAttribute('stop-color', id === 'cat' ? '#ffc567' : tint)
  root.querySelector('#bright-eye ellipse[cy="43"]')!.setAttribute('fill', tint)
  const lid = root.querySelector('#shut-eye path')!
  lid.setAttribute('stroke', id === 'panda' ? '#fff7ed' : 'none')
  lid.setAttribute('stroke-width', '4')
  root.querySelector('#cat-title')!.textContent = id === 'cat'
    ? source.querySelector('title')!.textContent
    : characterById(id).name
  root.dataset.character = id
}

const previews = new Map<CharacterId, string>()
export function portrait(id: CharacterId) {
  if (id === 'potato') return potato

  if (!previews.has(id)) {
    const copy = document.importNode(template('cat'), true) as SVGSVGElement
    dress(copy, id)
    copy.querySelector('#decoration')!.remove()
    copy.querySelector('#inserts')!.remove()
    copy.setAttribute('viewBox', '180 141 762 695')
    previews.set(id, 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(copy)))
  }

  return previews.get(id)!
}
