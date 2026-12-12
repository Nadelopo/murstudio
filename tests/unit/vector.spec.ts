import { describe, expect, it, vi } from 'vitest'
import { loadSvg } from '../../src/art/loadSvg'
import { layerNames, maxDepth, maxNodes, maxSvgBytes, readVector } from '../../src/art/vector'

const circle = { tag: 'circle', attrs: { r: '4', fill: '#fff' } }
const layer = { kind: 'svg', x: -12, y: 1, width: 100.5, height: 240, children: [circle] }

function documentWith(...children: unknown[]) {
  return readVector({ ...layer, children })
}

function group(child: unknown, name?: string) {
  return { tag: 'g', attrs: {}, children: [child], ...(name === undefined ? {} : { name }) }
}

describe('Формат проверенных слоёв SVG', () => {
  it('сохраняет порядок фигур и имена групп, отвязывает описание от исходного объекта', () => {
    const ear = { tag: 'ellipse', attrs: { cx: '16', cy: '.5', rx: '4', ry: '1' } }
    const drawing = documentWith(group(group(ear, 'left-ear'), 'ears'), group(circle, 'face_2'))
    expect(layerNames(drawing)).toEqual(['ears', 'left-ear', 'face_2'])
    expect(readVector(JSON.parse(JSON.stringify(drawing)))).toEqual(drawing)
    ear.attrs.rx = '88'
    expect(drawing.children[0].children?.[0].children?.[0].attrs.rx).toBe('4')
  })

  it('читает геометрию, заливку, прозрачность, преобразования и обводку', () => {
    const children = [
      { tag: 'rect', attrs: { x: '-1', y: '1e-2', height: '16', width: '12', fill: '#f0d7' } },
      { tag: 'line', attrs: { x1: '0', y1: '-1', x2: '11', y2: '4', stroke: 'rgb(221, 175, 1)' } },
      { tag: 'polyline', attrs: { points: '-2 9 .5,1', 'stroke-width': '.5', 'stroke-linecap': 'round' } },
      { tag: 'polygon', attrs: { points: '0,0 1,2 9,5', 'stroke-linejoin': 'bevel', fill: '#ffaabbdd' } },
      { tag: 'path', attrs: { d: 'M0 0h8V2h-8z', 'fill-rule': 'evenodd', 'fill-opacity': '0.5' } },
      { tag: 'g', name: 'halo', children: [circle], attrs: {
        transform: 'translate(9 -1),rotate(36, 1,2) scale(-1 .5)',
        opacity: '1', 'stroke-opacity': '.001', stroke: 'none',
      } },
    ]
    expect(documentWith(...children).children).toEqual(children)
  })

  it.each(['hero', '1side', 'правый', 'x'.repeat(41), 'bad name', '', 'x:y', '__proto__'])(
    'не принимает неподходящее имя %j', name => {
      expect(() => documentWith(group(circle, name))).toThrow('id')
    },
  )

  it('исключает повтор id во вложенной группе и имена обычных фигур', () => {
    expect(() => documentWith(group(group(circle, 'ears'), 'ears'))).toThrow('id')
    expect(() => documentWith({ ...circle, name: 'ears' })).toThrow()
    expect(() => documentWith({ ...circle, children: [] })).toThrow()
  })

  it.each([
    { width: 0 }, { height: 4097 }, { height: 1e-50 }, { x: -16385 }, { y: Infinity },
    { width: '9' }, { width: Number.NaN }, { kind: 'foreignObject' }, { extra: 'data' }, { children: [] },
  ])('отклоняет неподходящее описание документа %j', change => {
    expect(() => readVector({ ...layer, ...change })).toThrow()
  })

  it('отказывает в неизвестных тегах и полях без переноса их в результат', () => {
    for (const tag of ['image', 'foreignObject', 'use', 'script', 'style', 'animate', 'a', 'constructor', '__proto__']) {
      expect(() => documentWith({ tag, attrs: {} })).toThrow()
    }

    expect(() => documentWith({ ...circle, onclick: '' })).toThrow()
    expect(() => documentWith({ tag: 'rect', attrs: { width: '1' } })).toThrow()
    expect(() => documentWith({ tag: 'circle', attrs: { r: '1', d: 'M1 3' } })).toThrow()
  })

  it.each([
    ['id', 'ours'], ['onload', 'x()'], ['xmlns', 'svg'], ['href', '#shape'], ['xlink:href', '#here'],
    ['style', 'fill:red'], ['fill', 'url(#clip)'], ['fill', 'URL(data:image/png;base64,QQ==)'],
    ['stroke', String.raw`u\72l(#ref)`], ['stroke', 'red;filter:blur(8px)'], ['stroke', 'var(--red)'],
    ['stroke', 'rgb(0,0,256)'], ['opacity', '1.1'], ['stroke-width', '-1'], ['stroke-linecap', 'circle'],
    ['r', 'Infinity'], ['r', '1e500'], ['r', '0x22'], ['r', '-2'], ['r', '2%'], ['r', 'calc(3 + 2)'],
    ['transform', 'translate(10 2 3)'], ['transform', 'rotate(1,2)'], ['transform', 'rotate(1),'],
    ['transform', 'scale(100) scale(2)'], ['transform', 'scale(2)'.repeat(9)], ['transform', 'skewY(1)'],
    ['transform', 'rotate(0) url(foo)'], ['__proto__', 'x'], ['constructor', 'x'],
  ])('отсекает атрибут %s со значением %j', (key, value) => {
    expect(() => documentWith({ tag: 'circle', attrs: { r: '1', [key]: value } })).toThrow()
  })

  it('учитывает ограничения по числу объектов и глубине всей сцены', () => {
    expect(documentWith(...Array(maxNodes).fill(circle)).children).toHaveLength(maxNodes)
    expect(() => documentWith(...Array(maxNodes + 1).fill(circle))).toThrow('512')
    let node: unknown = circle
    for (let i = 1; i < maxDepth; i++) {
      node = group(node)
    }
    expect(documentWith(node).children).toHaveLength(1)
    expect(() => documentWith(group(node))).toThrow('12')
    expect(() => documentWith({ ...group(circle), attrs: { transform: 'scale(16)' },
      children: [{ ...circle, attrs: { ...circle.attrs, transform: 'scale(16)' } }] })).toThrow()
  })
})

describe('Ограниченный разбор контуров', () => {
  function path(d: string) {
    return { tag: 'path', attrs: { d } }
  }

  it.each([
    'M10-2l.5.5Z', 'm 10 5 1 1 2 -1 h3V4z', 'M10, 0c-1 -2 -1 0 2 1S1 1 1 4',
    'M0 0 Q1 1 1 2 t-1 -.5 A15 10 90 1 0 2 -3z', 'm1 1a1,2 3 0110 5', 'M1e-3 -1e+2L50 12',
  ])('разбирает допустимую запись %s', d => {
    expect(documentWith(path(d)).children[0].attrs.d).toBe(d)
  })

  it.each([
    'l10 2', 'M1,', 'M1,,2', 'M1 2,', 'M1 2 2', 'M1 2z0', 'M99999 0', 'M1e+400 0', 'M,1 2',
    'M0 0 L', 'M0 0 C0 1 2 3 4', 'M0 0A-1 1 0 1 0 3 4', 'M0 0A1 1 0 2 0 3 4',
    'M0 0A1 1 0 0 2 3 4', 'M0 0Q0 0 1 1 url(#foo)', 'M0 0 X10 5', 'M1px 5',
    'M0 0 ſ1 1 2 3', 'M0 0\u00a0L1 2',
  ])('отклоняет некорректный контур %s', d => {
    expect(() => documentWith(path(d))).toThrow()
  })

  it('не допускает обхода лимита через повторения, другие контуры и списки точек', () => {
    const many = path('M0 0' + ' 1 1'.repeat(4095))
    expect(documentWith(many).children).toHaveLength(1)
    expect(() => documentWith(many, path('M1 2'))).toThrow('4096')
    expect(() => documentWith(many, { tag: 'polyline', attrs: { points: '1,2 2,3' } })).toThrow('4096')
    expect(() => documentWith(path('M' + ' '.repeat(65536) + '1 2'))).toThrow()
    expect(() => documentWith({ tag: 'polygon', attrs: { points: '1,2 2,3 4,' } })).toThrow()
    expect(() => documentWith({ tag: 'polygon', attrs: { points: '1,2 2,3 4' } })).toThrow()
  })
})

describe('Отказ до XML-парсера', () => {
  it('проверяет вес до первого чтения', async () => {
    const read = vi.fn()
    await expect(loadSvg({ size: maxSvgBytes + 1, arrayBuffer: read } as unknown as File)).rejects.toThrow('512')
    expect(read).not.toHaveBeenCalled()
  })

  it.each([
    '<!DOCTYPE svg><svg/>', '<?xml version="1.0"?>\n<!DOCTYPE svg [<!ENTITY x "x">]><svg/>',
    '<?xml-stylesheet type="text/css" href="theme.css"?><svg/>', '<svg><?test abc?></svg>',
  ])('блокирует инструкции и DTD в файле %s', async source => {
    await expect(loadSvg(new File([source], 'x.svg'))).rejects.toThrow('запрещены')
  })

  it('отклоняет неправильную кодировку', async () => {
    await expect(loadSvg(new File([new Uint8Array([0xff, 0xff])], 'x.svg'))).rejects.toThrow('UTF-8')
  })
})
