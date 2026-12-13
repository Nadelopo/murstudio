import { expect, it } from 'vitest'
import { customLayout, layouts } from '../../../src/art/geometry'
import { fromVector } from '../../../src/art/model'
import { readVector } from '../../../src/art/vector'
import { SceneReactions } from '../../../src/reactions/scene'
import { geometryFor } from '../../../src/svg-face/bindings'
import { move, type FeatureGroup } from '../../../src/svg-face/layers'
import { vectorFaces } from '../../../src/svg-face/view'

function element<T extends SVGElement>() {
  const values = new Map<string, string>()
  return {
    hasAttribute: (name: string) => values.has(name),
    getAttribute: (name: string) => values.get(name) ?? null,
    setAttribute: (name: string, value: string) => values.set(name, value),
    removeAttribute: (name: string) => values.delete(name),
  } as unknown as T
}

const layer = readVector({
  kind: 'svg', x: -40, y: -40, width: 80, height: 80,
  children: [{
    tag: 'g', name: 'lid-left', attrs: { opacity: '0.00', transform: 'rotate(15)' },
    children: [{ tag: 'path', attrs: { d: 'M-10 0Q0 5 10 0', stroke: '#123' } }],
  }],
})

it('авторская альтернатива возвращает исходную прозрачность, не трогает transform и модель', () => {
  const geometry = geometryFor(layer).get('0')!
  const source = element<SVGGElement>()
  const wrapper = element<SVGGElement>()
  source.setAttribute('opacity', '0.00')
  source.setAttribute('transform', 'rotate(15)')
  const group: FeatureGroup = {
    bounds: geometry.alternate!,
    parts: [{ source, wrapper, geometry, into: 'rotate(-15) ', back: ' rotate(15)' }],
    crop: () => '',
  }

  move(group, true, 'scale(1 .5)')
  expect(source.getAttribute('opacity')).toBe('1')
  expect(wrapper.getAttribute('transform')).toBe('rotate(-15) scale(1 .5) rotate(15)')
  expect(wrapper.getAttribute('visibility')).toBe('visible')
  expect(geometry.node.attrs.opacity).toBe('0.00')
  move(group, false)
  expect(source.getAttribute('opacity')).toBe('0.00')
  expect(source.getAttribute('transform')).toBe('rotate(15)')
  expect(wrapper.getAttribute('transform')).toBeNull()
  expect(wrapper.getAttribute('display')).toBe('none')
})

it('реакция на голову согласована со вставками и сбрасывается без измерения документа', () => {
  const node = element<SVGGElement>()
  const joint = element<SVGGElement>()
  const hero = element<SVGGElement>()
  const vector = element<SVGSVGElement>()
  const root = {
    style: {}, isConnected: true, querySelector: (key: string) => key === '#reaction-hero' ? hero : null,
  } as unknown as SVGSVGElement
  const layout = customLayout(fromVector(layer, 'Тест'))
  layouts.set(root, layout)
  const target = { node, joint, x: 25, y: 60, into: 'scale(.5) ', back: ' scale(2)' }
  vectorFaces.set(root, {
    targets: new Map([['head', target]]),
    vector, split: true, paint() {}, configure() {}, detach() {},
  })
  const reactions = new SceneReactions(root)
  reactions.replay([{ target: 'head', x: 10, y: 20, degrees: 4, scale: 1, opacity: .8 }])
  const transform = 'translate(10 20) translate(25 60) rotate(4) scale(1) translate(-25 -60)'
  expect(node.getAttribute('transform')).toBe('scale(.5) ' + transform + ' scale(2)')
  expect(joint.getAttribute('transform')).toBe(transform)
  expect(joint.getAttribute('opacity')).toBe('0.8')
  expect(vector.getAttribute('overflow')).toBe('visible')
  reactions.reset()
  for (const group of [joint, node]) {
    expect(group.getAttribute('transform')).toBeNull()
    expect(group.getAttribute('opacity')).toBeNull()
  }
  expect(vector.getAttribute('overflow')).toBeNull()
})
