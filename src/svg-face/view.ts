import type { VectorLayer } from '../art/vector'
import type { Layout } from '../art/geometry'
import type { FacePose } from '../core/face'
import { defaultMouthHeight, type SvgFace } from './bindings'
import { transparent } from './geometry'
import { blinkMotion, browMotion, mouthMotion, pupilTravel } from './animate'
import { attribute, generated, move, prepareLayers, visible, type FeatureGroup } from './layers'

type Groups = ReturnType<typeof prepareLayers>['groups']

function stroke(group: FeatureGroup, path: SVGPathElement) {
  const part = group.parts[0]
  const source = part.source.querySelector('[stroke]') ?? part.source
  const color = source.closest('[stroke]')?.getAttribute('stroke')
  const thickness = source.closest('[stroke-width]')?.getAttribute('stroke-width')
  const [a, b, c, d] = part.geometry.matrix
  const length = group.bounds.width
  const width = Number(thickness) * Math.sqrt(Math.abs(a * d - b * c))
  path.setAttribute('stroke', color && !transparent(color) ? color : '#392336')
  path.setAttribute('stroke-opacity', '1')
  path.setAttribute('stroke-width', String(width > 0 ? Math.min(width, length * .18) : length * .068))
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('fill', 'none')
}

function prepareEye(groups: Groups, side: 'left' | 'right') {
  const left = side === 'left'
  const eye = groups[`eye-${side}`]
  const pupil = groups[`pupil-${side}`]
  const lid = groups[`lid-${side}`]
  const brow = groups[`brow-${side}`]
  const travel = pupil && eye ? pupilTravel(eye.bounds, pupil.bounds) : undefined
  const arc = eye && !lid ? generated(eye, `lid-${side}`) : undefined
  if (lid) {
    move(lid, false)
  }
  if (arc && eye) {
    const half = eye.bounds.width * .46
    arc.path.setAttribute('d', 'M' + -half + ' 0 Q0 ' + half * .46 + ' ' + half + ' 0')
    stroke(eye, arc.path)
  }

  return (pose: FacePose, covered: boolean, settings: SvgFace) => {
    if (brow) {
      const amount = left ? pose.browLeft : pose.browRight
      const { offset, angle } = browMotion(amount, settings.browSensitivity, brow.bounds.width, left)
      move(brow, true, offset ? 'translate(0 ' + offset + ') rotate(' + angle + ')' : '')
    }
    const { shut, height } = blinkMotion(left ? pose.blinkLeft : pose.blinkRight)
    if (eye) {
      move(eye, !covered && !shut, height > 0 && height < 1 ? 'scale(1 ' + height + ')' : '')
    }
    if (lid) {
      move(lid, !covered && shut)
    }
    if (arc) {
      visible(arc.node, !covered && shut)
    }
    if (pupil && travel) {
      const { x, y } = travel(pose, settings)
      const show = !shut && !covered
      move(pupil, show, show && (x || y) ? 'translate(' + x + ' ' + y + ')' : '')
    }
  }
}

function prepareMouth(groups: Groups) {
  const { mouth } = groups
  const author = groups['mouth-open']
  if (!mouth) return

  const opening = author ? undefined : generated(mouth, 'mouth-open', true)
  if (author) {
    move(author, false)
  }
  if (opening) {
    opening.path.setAttribute('stroke', 'none')
    opening.path.setAttribute('fill-opacity', '1')
  }
  const smile = mouth.bounds.height < mouth.bounds.width * .03 ? generated(mouth, 'smile') : undefined
  if (smile) {
    stroke(mouth, smile.path)
  }

  return (pose: FacePose, covered: boolean, { mouth: settings }: SvgFace) => {
    const motion = mouthMotion(pose, mouth.bounds, settings)
    const { open, angle, raised, scale, x, y } = motion
    const replaced = covered || !!(author && open)
    const stretch = raised ? 'translate(0 ' + -raised + ') rotate(' + angle + ') scale(' + scale + ' 1)' : ''
    move(mouth, !replaced && !motion.smile, stretch)

    if (smile) {
      visible(smile.node, !replaced && motion.smile)
      if (motion.smile) {
        attribute(smile.path, 'd', motion.top)
      }
    }

    const place = 'translate(' + x + ' ' + y + ')'
    if (author) {
      // Авторский кадр открывается вниз, удерживая верхнюю кромку.
      const top = author.bounds.height / 2
      const sy = open * settings.height / defaultMouthHeight
      const transform = place + ' rotate(' + angle + ') translate(0 ' + -top +
        ') scale(' + scale + ' ' + sy + ') translate(0 ' + top + ')'
      move(author, !covered && !!open, open ? transform : '')
    } else if (opening) {
      visible(opening.node, !covered && !!open)
      if (open) {
        attribute(opening.path, 'd', motion.opening)
        attribute(opening.path, 'fill', settings.color)
        attribute(opening.path, 'transform', place)
      }
    }
  }
}

export function createVectorFace(root: SVGSVGElement, vector: SVGSVGElement, layer: VectorLayer,
  layout: Layout, settings: SvgFace) {
  const { groups, targets } = prepareLayers(vector, layer, layout, settings)
  const left = prepareEye(groups, 'left')
  const right = prepareEye(groups, 'right')
  const mouth = prepareMouth(groups)
  const head = groups.head
  const overlay = root.querySelector('#head')!
  let outer: SVGGElement | undefined
  if (head) {
    // Цели идут в порядке дерева, от предков к потомкам. Повторяем вокруг
    // вставок только те обёртки, которые двигают всю голову целиком.
    for (const target of targets.values()) {
      if (!head.parts.every(part => target.node.contains(part.wrapper))) continue

      const joint = document.createElementNS('http://www.w3.org/2000/svg', 'g')
      overlay.replaceWith(joint)
      joint.append(overlay)
      target.joint = joint
      outer ??= joint
    }
  }

  return {
    vector, targets, split: !!head,
    detach() {
      outer?.replaceWith(overlay)
    },
    configure(next: SvgFace, nextLayout: Layout) {
      settings = next
      layout = nextLayout
    },
    paint(pose: FacePose, live: boolean, movement: string) {
      if (head) {
        move(head, true, movement)
        // Обрезка исходных фигур уже зафиксирована в их локальных осях.
        // Независимое свойство overflow у реакций продолжает работать.
        const overflow = movement ? 'visible' : ''
        if (vector.style.overflow !== overflow) {
          vector.style.overflow = overflow
        }
      }
      left(pose, settings.standard.includes('left') || (live && layout.left.enabled), settings)
      right(pose, settings.standard.includes('right') || (live && layout.right.enabled), settings)
      mouth?.(pose, settings.standard.includes('mouth') || (live && layout.mouth.enabled), settings)
    },
  }
}

export const vectorFaces = new WeakMap<SVGSVGElement, ReturnType<typeof createVectorFace>>()
