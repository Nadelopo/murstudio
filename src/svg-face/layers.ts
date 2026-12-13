import type { VectorLayer } from '../art/vector'
import type { Layout } from '../art/geometry'
import { geometryFor, roleBounds, type Role, type SvgFace } from './bindings'
import { axes } from './animate'
import type { Bounds, Geometry } from './geometry'
import { inverse, multiply, transformPoint, type Matrix } from './matrix'

const svg = 'http://www.w3.org/2000/svg'
let nextId = 0

export function attribute(node: SVGElement, name: string, value: string | null) {
  if (node.getAttribute(name) === value) return

  if (value === null) {
    node.removeAttribute(name)
  } else {
    node.setAttribute(name, value)
  }
}

function matrix(values: Matrix) {
  return 'matrix(' + values.join(' ') + ')'
}

export type ReactionTarget = {
  node: SVGGElement
  joint?: SVGGElement
  x: number
  y: number
  into: string
  back: string
}

type Part = {
  source: SVGElement
  geometry: Geometry
  wrapper: SVGGElement
  into: string
  back: string
  clip?: SVGGElement
}

export type FeatureGroup = {
  parts: Part[]
  bounds: Bounds
  crop(): string
}

// Исходный слой, обёртка мимики и внешняя реакция имеют свои transform
// и opacity. Границы и оси берём из дерева даже в отсоединённом документе.
export function prepareLayers(vector: SVGSVGElement, layer: VectorLayer, layout: Layout, face: SvgFace) {
  const geometry = geometryFor(layer)
  const { x, y, scale } = layout.box
  const scene: Matrix = [scale, 0, 0, scale, x - layer.x * scale, y - layer.y * scale]
  const targets = new Map<string, ReactionTarget>()
  const elements = new Map<string, SVGElement>()
  const crops = new Map<string, string>()
  const defs = document.createElementNS(svg, 'defs')
  defs.setAttribute('data-crop', '')
  vector.prepend(defs)

  function crop(toLocal: Matrix) {
    const transform = matrix(toLocal)
    let id = crops.get(transform)
    if (!id) {
      const rect = document.createElementNS(svg, 'rect')
      for (const key of ['x', 'y', 'width', 'height'] as const) {
        rect.setAttribute(key, String(layer[key]))
      }
      rect.setAttribute('transform', transform)
      id = clipPath(defs, rect)
      crops.set(transform, id)
    }
    return 'url(#' + id + ')'
  }

  for (const source of vector.querySelectorAll<SVGElement>('[data-svg-path]')) {
    const key = source.dataset.svgPath!
    elements.set(key, source)
    const { node, parent, matrix: local, reactionCenter } = geometry.get(key)!
    if (node.name && reactionCenter) {
      const toStage = multiply(scene, parent)
      const fromStage = inverse(toStage)
      if (fromStage) {
        targets.set(node.name, {
          node: source.parentNode as SVGGElement,
          ...transformPoint(scene, reactionCenter), into: matrix(fromStage) + ' ', back: ' ' + matrix(toStage),
        })
      }
    }

    // Двигаем уже обрезанную фигуру. Иначе при повороте головы или ушей
    // проявится всё, что художник оставил за краями исходного viewBox.
    if (node.tag === 'g') continue
    const toLocal = inverse(local)
    if (!toLocal) {
      source.setAttribute('display', 'none')
      continue
    }

    source.setAttribute('clip-path', crop(toLocal))
  }

  const groups: Partial<Record<Role, FeatureGroup>> = {}
  for (const role of Object.keys(face.bindings) as Role[]) {
    const paths = face.bindings[role]!
    const bounds = roleBounds(layer, role, paths)
    if (!bounds) continue

    // Голова движется в координатах сцены вместе с живыми вставками.
    // Остальные черты двигаются вокруг центра своей логической группы.
    const frame = role === 'head' ? inverse(scene)! : axes(bounds)
    const parts = paths.map(path => {
      const key = path.join('.')
      const source = elements.get(key)!
      const item = geometry.get(key)!
      const wrapper = document.createElementNS(svg, 'g')
      wrapper.setAttribute('data-face-role', role)
      source.replaceWith(wrapper)
      wrapper.append(source)
      const toParent = multiply(inverse(item.parent)!, frame)
      return {
        source, geometry: item, wrapper,
        into: matrix(toParent) + ' ', back: ' ' + matrix(multiply(inverse(frame)!, item.parent)),
      }
    })
    groups[role] = { bounds, parts, crop: () => crop(inverse(frame)!) }
  }

  for (const side of ['left', 'right'] as const) {
    const eye = groups[`eye-${side}`]
    const pupil = groups[`pupil-${side}`]
    if (eye && pupil) {
      clipPupil(defs, eye, pupil, geometry, elements)
    }
  }

  return { vector, groups, targets }
}

function clipPath(defs: SVGDefsElement, shape: SVGElement) {
  const clip = document.createElementNS(svg, 'clipPath')
  clip.id = 'face-clip-' + ++nextId
  clip.append(shape)
  defs.append(clip)
  return clip.id
}

function inside(path: string, group: FeatureGroup) {
  return group.parts.some(part => path.startsWith(part.source.dataset.svgPath! + '.'))
}

// Для сложного глаза ориентируемся на самый крупный видимый контур
// вне зрачка. Замкнутая обводка тоже задаёт действительную границу.
function clipPupil(defs: SVGDefsElement, eye: FeatureGroup, pupil: FeatureGroup,
  geometry: Map<string, Geometry>, elements: Map<string, SVGElement>) {
  const { bounds } = eye
  let area = bounds.width * bounds.height * .45
  let outline: Geometry | undefined
  for (const [path, part] of geometry) {
    if (!part.bounds || part.node.tag === 'g' || !inside(path, eye) || inside(path, pupil)) continue
    if (pupil.parts.some(item => item.source === elements.get(path))) continue

    const size = part.bounds.width * part.bounds.height
    const fill = elements.get(path)!.closest('[fill]')?.getAttribute('fill')?.toLowerCase()
    const { tag, attrs } = part.node
    const closed = tag === 'path' ? /z$/i.test(attrs.d) : tag !== 'polyline' && tag !== 'line'
    if (size > area && (closed || fill !== 'none')) {
      area = size
      outline = part
    }
  }

  // Копируем только разрешённую геометрию, без идентификаторов и эффектов.
  const contour = document.createElementNS(svg, outline?.node.tag ?? 'ellipse')
  if (outline) {
    for (const [key, value] of Object.entries(outline.node.attrs)) {
      if (!['transform', 'fill', 'stroke', 'opacity'].includes(key)) {
        contour.setAttribute(key, value)
      }
    }
    const source = elements.get(outline.path.join('.'))!
    contour.setAttribute('clip-rule', source.closest('[fill-rule]')?.getAttribute('fill-rule') ?? 'nonzero')
  } else {
    contour.setAttribute('rx', String(bounds.width / 2))
    contour.setAttribute('ry', String(bounds.height / 2))
  }
  contour.id = 'face-outline-' + ++nextId
  defs.append(contour)

  for (const part of pupil.parts) {
    const use = document.createElementNS(svg, 'use')
    use.setAttribute('href', '#' + contour.id)
    use.setAttribute('transform', matrix(multiply(inverse(part.geometry.parent)!, outline?.matrix ?? axes(bounds))))
    const clip = document.createElementNS(svg, 'g')
    part.wrapper.replaceWith(clip)
    clip.append(part.wrapper)
    clip.dataset.clip = 'url(#' + clipPath(defs, use) + ')'
    part.clip = clip
    // Взгляд измеряется в осях глаза, даже если блик повёрнут иначе.
    const into = multiply(inverse(part.geometry.parent)!, axes(bounds))
    part.into = matrix(into) + ' '
    part.back = ' ' + matrix(multiply(inverse(axes(bounds))!, part.geometry.parent))
  }
}

export function visible(node: SVGElement, show: boolean) {
  attribute(node, 'visibility', show ? 'visible' : 'hidden')
  attribute(node, 'display', show ? null : 'none')
}

export function move(group: FeatureGroup, show: boolean, transform = '') {
  for (const { wrapper, source, geometry, into, back, clip } of group.parts) {
    visible(wrapper, show)
    attribute(wrapper, 'transform', transform ? into + transform + back : null)
    if (Number(geometry.node.attrs.opacity) === 0) {
      attribute(source, 'opacity', show ? '1' : geometry.node.attrs.opacity)
    }
    if (clip) {
      attribute(clip, 'clip-path', transform ? clip.dataset.clip! : null)
    }
  }
}

export function generated(group: FeatureGroup, role: Role | 'smile', before = false) {
  const part = group.parts[group.parts.length - 1]
  const node = document.createElementNS(svg, 'g')
  const path = document.createElementNS(svg, 'path')
  node.setAttribute('data-generated', '')
  node.setAttribute('data-face-role', role)
  node.setAttribute('pointer-events', 'none')
  node.setAttribute('transform', part.into)
  node.setAttribute('clip-path', group.crop())
  node.append(path)
  visible(node, false)
  if (before) {
    part.wrapper.before(node)
  } else {
    part.wrapper.after(node)
  }
  return { node, path }
}
