import { isCharacter, type CharacterId } from '../core/characters'
import type { FacePose } from '../core/face'
import type { Wardrobe } from '../art/model'
import { layouts } from '../art/geometry'
import type { ReactionFrame } from '../obs/protocol'
import { vectorFaces } from '../svg-face/view'
import type { ReactionTarget } from '../svg-face/layers'
import { ReactionEngine, signals, type Effect, type Signals } from './engine'
import type { ReactionRule } from './rules'

function matrix(value: DOMMatrix) {
  return 'matrix(' + [value.a, value.b, value.c, value.d, value.e, value.f].join(' ') + ')'
}

const stages = new WeakMap<SVGSVGElement, SceneReactions>()
let clipIndex = 0

// Двигаем уже обрезанную часть слоя. При выходе за границу рисунка
// не должны появиться свои и чужие фигуры, скрытые за исходным viewBox.
function clipLayers(vector: SVGSVGElement) {
  const screen = vector.getScreenCTM()
  if (!screen || vector.querySelector('defs[data-crop]')) return

  const namespace = 'http://www.w3.org/2000/svg'
  const defs = document.createElementNS(namespace, 'defs')
  defs.setAttribute('data-crop', '')
  const { x, y, width, height } = vector.viewBox.baseVal
  const clips = new Map<string, string>()
  const refs = new Map<Element, string>()

  function collect(parent: Element) {
    for (const child of parent.children) {
      if (child.querySelector('[data-layer]')) {
        collect(child)
        continue
      }

      const local = (child as SVGGraphicsElement).getScreenCTM()
      if (!local) continue

      const crop = DOMMatrix.fromMatrix(local).inverse().multiply(screen!)
      if (![crop.a, crop.b, crop.c, crop.d, crop.e, crop.f].every(Number.isFinite)) continue

      const transform = matrix(crop)
      let id = clips.get(transform)
      if (!id) {
        const clip = document.createElementNS(namespace, 'clipPath')
        id = 'art-crop-' + ++clipIndex
        clip.id = id
        const rect = document.createElementNS(namespace, 'rect')
        for (const [key, value] of Object.entries({ x, y, width, height, transform })) {
          rect.setAttribute(key, String(value))
        }
        clip.append(rect)
        defs.append(clip)
        clips.set(transform, id)
      }
      refs.set(child, id)
    }
  }

  collect(vector)
  vector.prepend(defs)
  for (const [node, id] of refs) {
    node.setAttribute('clip-path', 'url(#' + id + ')')
  }
}

export function costume(root: SVGSVGElement, id: CharacterId | 'custom', rules?: ReactionRule[]) {
  stages.get(root)?.change(id, rules)
}

// Перемещаем только свои внешние группы. У исходного SVG остаются
// собственные transform и opacity. Имена из JSON не попадают в селекторы.
export class SceneReactions {
  private presets: Wardrobe['presetRules']
  private engine?: ReactionEngine
  private targets = new Map<string, ReactionTarget>()
  private vector?: SVGSVGElement
  private changed = new Set<SVGGElement>()
  private frame?: number
  private pose?: FacePose

  constructor(private readonly root: SVGSVGElement) {
    stages.set(root, this)
  }

  configure(presets?: Wardrobe['presetRules']) {
    this.presets = presets
    const id = this.root.dataset.character
    if (isCharacter(id)) {
      this.change(id)
    }
  }

  change(id: CharacterId | 'custom', custom?: ReactionRule[]) {
    this.reset()
    this.vector?.removeAttribute('overflow')
    this.vector = undefined
    this.targets.clear()
    const rules = id === 'custom' ? custom : this.presets?.[id]
    this.engine = rules?.length ? new ReactionEngine(rules) : undefined
  }

  private prepare() {
    const { root } = this
    const layout = layouts.get(root)
    const center = layout?.pivot ?? { x: 548, y: 545 }
    const hero = root.querySelector<SVGGElement>('#reaction-hero')!
    this.targets.set('hero', { node: hero, ...center, into: '', back: '' })
    if (!layout) return

    const face = vectorFaces.get(root)
    if (face) {
      // Геометрия взята в покое. Начало реакции во время моргания
      // или поворота головы не сместит центр и не обрежет зрачок.
      this.vector = face.vector
      for (const [name, target] of face.targets) {
        this.targets.set(name, target)
      }
      return
    }

    const baseScreen = root.querySelector<SVGGElement>('#base')!.getScreenCTM()
    if (!baseScreen) return

    // В некоторых браузерах getScreenCTM возвращает старый SVGMatrix.
    const base = DOMMatrix.fromMatrix(baseScreen).inverse()

    this.vector = root.querySelector<SVGSVGElement>('svg[data-art]') ?? undefined
    if (this.vector?.querySelector('[data-layer]')) {
      clipLayers(this.vector)
    }
    for (const node of root.querySelectorAll<SVGGElement>('[data-layer]')) {
      // Перенос в единицах сцены, включая вложенные scale/rotate и viewBox.
      // Нулевой масштаб родителя не имеет обратного преобразования.
      const screen = node.getScreenCTM()
      if (!screen) continue

      const local = base.multiply(screen)
      const inverse = local.inverse()
      if (![inverse.a, inverse.b, inverse.c, inverse.d, inverse.e, inverse.f].every(Number.isFinite)) continue

      const area = node.getBBox()
      const point = local.transformPoint({ x: area.x + area.width / 2, y: area.y + area.height / 2 })
      this.targets.set(node.dataset.layer!, {
        node, x: point.x, y: point.y,
        into: matrix(inverse) + ' ', back: ' ' + matrix(local),
      })
    }
  }

  replay(effects: readonly Effect[] = []) {
    if (!effects.length && !this.changed.size) return

    // Фоновый движок не вставляет SVG в документ. Его геометрия
    // понадобится лишь в студии и OBS, когда туда придёт рассчитанная фаза.
    if (!this.targets.size && effects.length && this.root.isConnected && this.root.style.display !== 'none') {
      this.prepare()
    }

    const next = new Set<SVGGElement>()
    let movingLayer = false
    for (const effect of effects) {
      const target = this.targets.get(effect.target)
      if (!target) continue

      const { node, x, y, into, back, joint } = target
      const { x: dx, y: dy, scale, degrees, opacity } = effect
      if (dx || dy || scale !== 1 || degrees) {
        movingLayer ||= effect.target !== 'hero'
        const motion = 'translate(' + dx + ' ' + dy + ') translate(' + x + ' ' + y +
          ') rotate(' + degrees + ') scale(' + scale + ') translate(' + -x + ' ' + -y + ')'
        node.setAttribute('transform', into + motion + back)
        joint?.setAttribute('transform', motion)
      } else {
        node.removeAttribute('transform')
        joint?.removeAttribute('transform')
      }
      if (opacity !== 1) {
        node.setAttribute('opacity', String(opacity))
        joint?.setAttribute('opacity', String(opacity))
      } else {
        node.removeAttribute('opacity')
        joint?.removeAttribute('opacity')
      }
      next.add(node)
      if (joint) {
        next.add(joint)
      }
    }
    for (const node of this.changed) {
      if (!next.has(node)) {
        node.removeAttribute('transform')
        node.removeAttribute('opacity')
      }
    }
    if (this.vector) {
      if (movingLayer && !this.vector.hasAttribute('overflow')) {
        this.vector.setAttribute('overflow', 'visible')
      } else if (!movingLayer) {
        this.vector.removeAttribute('overflow')
      }
    }
    this.changed = next
  }

  drive(pose: FacePose, now: number, audio?: Pick<Signals, 'speech' | 'shout'>): ReactionFrame | undefined {
    if (!this.engine) return

    const input = signals(pose, audio)
    const effects = this.engine.step(input, now)
    this.replay(effects)
    return { speech: input.speech, shout: input.shout, effects }
  }

  // У телефона между измерениями нет цикла студии. Поддерживаем фазу
  // только до сброса актуальной позы таймером MotionReceiver.
  follow(pose: FacePose) {
    if (!this.engine) return

    this.pose = pose
    if (this.frame === undefined) {
      this.tick()
    }
  }

  private tick = () => {
    if (!this.pose) return

    this.drive(this.pose, performance.now())
    this.frame = requestAnimationFrame(this.tick)
  }

  reset() {
    if (this.frame !== undefined) {
      cancelAnimationFrame(this.frame)
    }
    this.frame = undefined
    this.pose = undefined
    this.engine?.reset()
    this.replay()
  }
}
