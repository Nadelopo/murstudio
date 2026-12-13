import { describe, expect, it } from 'vitest'
import { readVector, type VectorNode } from '../../../src/art/vector'
import { combineBounds, measureVector, type Bounds } from '../../../src/svg-face/geometry'
import { identity, inverse, multiply, parseTransform, rotate, scale, transformPoint, translate } from '../../../src/svg-face/matrix'

function measure(...children: VectorNode[]) {
  const layer = readVector({ kind: 'svg', x: -40, y: -50, width: 200, height: 190, children })
  return measureVector(layer)
}

function check(box: Bounds | null | undefined, x: number, y: number, width: number, height: number, angle = 0) {
  expect(box).toBeTruthy()
  expect(box!.x).toBeCloseTo(x, 7)
  expect(box!.y).toBeCloseTo(y, 7)
  expect(box!.angle).toBeCloseTo(angle, 7)
  expect(box!.width).toBeCloseTo(width, 7)
  expect(box!.height).toBeCloseTo(height, 7)
}

const eye: VectorNode = { tag: 'ellipse', attrs: { cx: '6', cy: '2', rx: '4', ry: '1' } }
const line: VectorNode = { tag: 'line', attrs: { x2: '12', y2: '5' } }

function group(attrs: VectorNode['attrs'], ...children: VectorNode[]): VectorNode {
  return { tag: 'g', attrs, children }
}

function path(d: string, attrs: VectorNode['attrs'] = {}): VectorNode {
  return { tag: 'path', attrs: { d, ...attrs } }
}

describe('Матрицы в системе координат SVG', () => {
  it('применяет список справа налево, учитывает перенос центра поворота и отражение', () => {
    const matrix = parseTransform('translate(5,-11),rotate(90 2 4) scale(-1 .5)')
    expect(transformPoint(matrix, { x: 3, y: 8 })).toEqual({ x: 7, y: -12 })
    const product = multiply(inverse(matrix)!, matrix)
    for (const [index, value] of product.entries()) {
      expect(value).toBeCloseTo(identity[index], 8)
    }

    expect(parseTransform('translate(1) scale(.5)')).toEqual(multiply(translate(1, 0), scale(.5)))
  })

  it('исключает вырожденную ось между поворотами', () => {
    expect(inverse(multiply(rotate(24), multiply(scale(0, 1), rotate(81))))).toBeNull()
    expect(inverse(scale(1e-40))).toBeNull()
  })
})

describe('Геометрия на сервере и в браузере', () => {
  it('не вычитает смещение viewBox, сохраняет путь и матрицы оригинала', () => {
    const outer = 'translate(-11 7) rotate(30)'
    const inner = 'scale(2 3)'
    const tree = measure(group({ transform: outer }, group({ transform: inner }, eye)))
    expect([...tree.keys()]).toEqual(['0', '0.0', '0.0.0'])
    expect(tree.get('0.0')).toMatchObject({
      path: [0, 0], parent: parseTransform(outer), matrix: parseTransform(outer + inner),
    })
    for (const item of tree.values()) {
      check(item.bounds, -14 + 6 * Math.sqrt(3), 13 + 3 * Math.sqrt(3), 16, 6, 30)
    }
  })

  it('учитывает неравномерный масштаб перед поворотом эллипса', () => {
    // В осях наклонённой рамки векторы окружности проецируются в
    // (sqrt(2.5), 0) и (-1.5/sqrt(2.5), 2/sqrt(2.5)).
    const tree = measure({ tag: 'circle', attrs: { transform: 'scale(2 1) rotate(45)', r: '1' } })
    check(tree.get('0')?.bounds, 0, 0, 2 * Math.sqrt(3.4), 4 / Math.sqrt(2.5), Math.atan(.5) * 180 / Math.PI)
  })

  it('не считает невидимую геометрию подходящей чертой', () => {
    const tree = measure(
      group({}), group({ transform: 'scale(0 1)' }, eye),
      group({ fill: 'none' }, eye), group({ 'fill-opacity': '0' }, eye),
      group({ fill: '#FFFF0000' }, eye), group({ fill: '#fff0' }, eye),
      group({ fill: 'transparent' }, eye), line,
      group({ stroke: 'red', 'stroke-width': '0' }, line),
      group({ stroke: 'red', 'stroke-opacity': '0' }, line),
      { tag: 'rect', attrs: { width: '0', height: '9', stroke: 'pink' } },
      { tag: 'circle', attrs: { r: '0', stroke: 'red' } },
      { tag: 'polyline', attrs: { points: '0,0 1,2 2,4' } },
      path('M1 1L4 7 M2 3L6 2'), path('M5 5', { stroke: 'black' }),
      path('M1 1C2 2 5 5 3 3'), group({ transform: 'translate(180 0)' }, eye),
    )
    for (const item of tree.values()) {
      expect(item.bounds, item.path.join('.')).toBeNull()
      expect(item.alternate).toBeNull()
    }
  })

  it('снимает только собственную прозрачность у альтернативного века', () => {
    const tree = measure(group({ opacity: '0' }, group({}, eye), group({ opacity: '0' }, line)))
    check(tree.get('0')?.alternate, 6, 2, 8, 2)
    expect(tree.get('0')?.bounds).toBeNull()
    expect(tree.get('0.0')?.alternate).toBeNull()
    expect(tree.get('0.0.0')?.bounds).toBeNull()
    expect(tree.get('0.1')?.alternate).toBeNull()
  })

  it('сохраняет центр реакции языка внутри скрытого рта без отдельной привязки к лицу', () => {
    const tongue = { ...group({}, { tag: 'circle', attrs: { cx: '50', cy: '72', r: '8' } }), name: 'tongue' }
    const tree = measure({ ...group({ opacity: '0', transform: 'translate(3 5)' }, tongue), name: 'mouth-open' })

    expect(tree.get('0.0')).toMatchObject({
      reactionCenter: { x: 53, y: 77 },
      bounds: null,
      alternate: null,
    })
  })

  it('измеряет глаз-точку по диаметру наследуемого круглого штриха', () => {
    const paint = { stroke: 'black', 'stroke-width': '12', 'stroke-linecap': 'round' }
    const tree = measure(
      { ...group(paint, path('M30 40h0')), name: 'eye-left' },
      group(paint, group({ transform: 'translate(15 20) rotate(30) scale(2 .5)' }, path('M0 0v0'))),
      group(paint, path('M30 40')),
      group(paint, path('M30 40h0', { 'stroke-linecap': 'butt' })),
      group(paint, path('M30 40h0', { 'stroke-opacity': '0' })),
      group(paint, path('M30 40h0', { 'stroke-width': '0' })),
      group(paint, path('M30 40h0', { stroke: 'none' })),
      group(paint, path('M30 40c0 0 0 0 0 0', { 'stroke-linecap': 'square' })),
      group(paint, { tag: 'line', attrs: { x1: '30', y1: '40', x2: '30', y2: '40' } }),
    )
    check(tree.get('0')?.bounds, 30, 40, 12, 12)
    check(tree.get('1')?.bounds, 15, 20, 24, 6, 30)
    for (const index of ['2', '3', '4', '5', '6']) {
      expect(tree.get(index)?.bounds, index).toBeNull()
    }
    check(tree.get('7')?.bounds, 30, 40, 12, 12)
    check(tree.get('8')?.bounds, 30, 40, 12, 12)
  })

  it('проверяет видимость каждого подконтура в координатах viewBox до объединения', () => {
    const layer = readVector({
      kind: 'svg', x: 0, y: 0, width: 100, height: 100,
      children: [group({ stroke: 'black', 'stroke-width': '4' },
        path('M-20 50h10 M110 50h10'),
        path('M-20 50h10 M40 50h20 M600 50h10'),
        path('M-20 50h10 M40 50h20 M600 50h10', { transform: 'rotate(90 50 50)' }),
        path('M-3 50h0 M101 50h0', { 'stroke-linecap': 'round' }),
        path('M-20 50h10 M110 50h10 M-10 10h120'),
        path('M-20 50h19'),
        path('M-20 50h19', { 'stroke-linecap': 'round' }),
      )],
    })
    const tree = measureVector(layer)
    expect(tree.get('0.0')?.bounds).toBeNull()
    check(tree.get('0.1')?.bounds, 50, 50, 20, 0)
    check(tree.get('0.2')?.bounds, 50, 50, 20, 0, 90)
    check(tree.get('0.3')?.bounds, 101, 50, 4, 4)
    check(tree.get('0.4')?.bounds, 50, 10, 120, 0)
    expect(tree.get('0.5')?.bounds).toBeNull()
    check(tree.get('0.6')?.bounds, -10.5, 50, 19, 0)
  })

  it('после Z начинает следующий подконтур в начальной точке предыдущего', () => {
    const tree = measure(
      path('M10 10h10zv10'),
      path('M10 10h10zv10h-5z'),
      path('M10 10h10zv10', { stroke: 'black' }),
      path('M10 10h10zm1 2v10h-5z'),
    )
    expect(tree.get('0')?.bounds).toBeNull()
    check(tree.get('1')?.bounds, 7.5, 15, 5, 10)
    check(tree.get('2')?.bounds, 15, 15, 10, 10)
    check(tree.get('3')?.bounds, 8.5, 17, 5, 10)
  })

  it('наследует покраску и сохраняет нулевую высоту видимой линии при наклоне', () => {
    const tree = measure(group({ stroke: 'black', fill: 'none' }, line, path('M3 9h20')),
      group({ fill: 'none' }, group({ fill: 'red' }, eye)),
      group({ transform: 'translate(-51 0)', stroke: 'pink', 'stroke-width': '4' }, eye))
    check(tree.get('0.0')?.bounds, 6, 2.5, 13, 0, Math.atan2(5, 12) * 180 / Math.PI)
    check(tree.get('0.1')?.bounds, 13, 9, 20, 0)
    check(tree.get('1')?.bounds, 6, 2, 8, 2)
    check(tree.get('2')?.bounds, -45, 2, 8, 2)
  })

  it('объединяет фигуры с общим углом в координатах рисунка', () => {
    const tree = measure(group({ transform: 'rotate(90)' }, eye,
      { tag: 'rect', attrs: { x: '10', y: '1', width: '4', height: '2' } }))
    const first = tree.get('0.0')!.bounds!
    const second = tree.get('0.1')!.bounds!
    check(combineBounds([first, second]), -2, 8, 12, 2, 90)
    check(tree.get('0')?.bounds, -2, 8, 12, 2, 90)
    expect(combineBounds([])).toBeNull()
  })

  it('при разных углах не раздувает рамку группы и не видит круг за краем viewBox', () => {
    const disc: VectorNode = { tag: 'circle', attrs: { r: '10', transform: 'rotate(45)' } }
    const tree = measure(
      group({}, disc, { tag: 'circle', attrs: { r: '2' } }),
      group({ transform: 'translate(-51 0)' }, disc),
    )
    check(tree.get('0')?.bounds, 0, 0, 20, 20)
    expect(tree.get('1.0')?.bounds).toBeNull()
  })

  it('читает относительные команды, неявное продолжение moveto и сжатые числа', () => {
    const tree = measure(path('m5 5 5-5v10H5z m.5.5 0 2 1 1z'), path('M0 0H20V10H0Z'))
    check(tree.get('0')?.bounds, 7.5, 5, 5, 10)
    check(tree.get('1')?.bounds, 10, 5, 20, 10)
  })

  it('измеряет дуги и кривые по экстремумам вместо контрольных точек', () => {
    const tree = measure(
      path('M0 0Q10 20 20 0t20 0'),
      path('M0 0c0 20 20 20 20 0s20-20 20 0'),
      path('M0 0a10 5 0 0120 0'),
      path('M0 0A2 1 0 0 0 20 0'),
      path('M10 0A5 10 90 1 1 0-5'),
      path('M0 0A0 5 0 0110 0', { stroke: '#abc' }),
    )
    check(tree.get('0')?.bounds, 20, 0, 40, 20)
    check(tree.get('1')?.bounds, 20, 0, 40, 30)
    check(tree.get('2')?.bounds, 10, -2.5, 20, 5)
    check(tree.get('3')?.bounds, 10, 2.5, 20, 5)
    check(tree.get('4')?.bounds, 0, 0, 20, 10)
    check(tree.get('5')?.bounds, 5, 0, 10, 0)
  })

  it('проверяет обе проекции наклонной дуги после вложенных преобразований', () => {
    const transform = 'translate(50 42) scale(1.3 .8) rotate(37)'
    const angle = 29
    const point = (t: number) => transformPoint(rotate(angle), { x: 14 * Math.cos(t), y: 7 * Math.sin(t) })
    const start = point(.3)
    const end = point(4.7)
    const d = ['M', start.x, start.y, 'A', 14, 7, angle, 1, 1, end.x, end.y].join(' ')
    const box = measure(group({ transform }, path(d))).get('0')!.bounds!
    const matrix = multiply(rotate(-box.angle), parseTransform(transform))
    const center = transformPoint(rotate(-box.angle), box)
    let left = Infinity
    let right = -Infinity
    let top = Infinity
    let bottom = -Infinity
    for (let i = 0; i <= 4096; i++) {
      const { x, y } = transformPoint(matrix, point(.3 + 4.4 * i / 4096))
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }

    expect(center.x - box.width / 2).toBeCloseTo(left, 4)
    expect(center.x + box.width / 2).toBeCloseTo(right, 4)
    expect(center.y - box.height / 2).toBeCloseTo(top, 4)
    expect(center.y + box.height / 2).toBeCloseTo(bottom, 4)
  })

  it('обрабатывает предельное число сегментов и не меняет дерево', () => {
    const contour = path('M0 0' + 'C0 2 2 2 2 0'.repeat(4095))
    const layer = readVector({ kind: 'svg', x: -1, y: -1, width: 4, height: 4, children: [contour] })
    const before = JSON.stringify(layer)
    check(measureVector(layer).get('0')?.bounds, 1, .75, 2, 1.5)
    expect(JSON.stringify(layer)).toBe(before)
  })
})
