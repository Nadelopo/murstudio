import type { VectorLayer, VectorNode } from './vector'
import type { PngLayer } from './model'

const svg = 'http://www.w3.org/2000/svg'

// Сюда попадает только описание из readVector. Группы для реакций вынесены
// наружу, чтобы движение не подменяло исходное преобразование рисунка.
function primitive(node: VectorNode, path: string): SVGElement {
  const element = document.createElementNS(svg, node.tag)
  element.setAttribute('data-svg-path', path)
  for (const [name, value] of Object.entries(node.attrs)) {
    element.setAttribute(name, value)
  }
  if (node.children) {
    element.append(...node.children.map((child, index) => primitive(child, path + '.' + index)))
  }
  if (!node.name) {
    return element
  }
  const layer = document.createElementNS(svg, 'g')
  layer.setAttribute('data-layer', node.name)
  layer.append(element)
  return layer
}

function vector(layer: VectorLayer) {
  const drawing = document.createElementNS(svg, 'svg')
  drawing.setAttribute('viewBox', [layer.x, layer.y, layer.width, layer.height].join(' '))
  drawing.setAttribute('stroke-linecap', 'butt')
  drawing.setAttribute('stroke-linejoin', 'miter')
  drawing.append(...layer.children.map((node, index) => primitive(node, String(index))))
  return drawing
}

export function artElement(layer: PngLayer | VectorLayer) {
  if (layer.kind === 'svg') {
    return vector(layer)
  }
  const image = document.createElementNS(svg, 'image')
  image.setAttribute('href', layer.data)
  return image
}

export function artThumbnail(layer: PngLayer | VectorLayer) {
  if (layer.kind === 'png') {
    return layer.data
  }
  const markup = new XMLSerializer().serializeToString(vector(layer))
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(markup)
}
