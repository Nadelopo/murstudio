import { describe, expect, it } from 'vitest'
import { fromPng, fromVector, readCharacter, type SvgCharacter } from '../../../src/art/model'
import { layerNames, readVector, type VectorNode } from '../../../src/art/vector'
import { assign, namedRole, prepareFace } from '../../../src/svg-face/prepare'
import { faceReport } from '../../../src/svg-face/report'
import { clickTarget, suggestEyes, suggestMouth } from '../../../src/svg-face/suggestions'
import { needsExtendedPose, roleBounds } from '../../../src/svg-face/bindings'
import { ArtStore } from '../../../server/artStore'

function group(name: string, children: VectorNode[], attrs: Record<string, string> = {}): VectorNode {
  return { tag: 'g', ...(name && { name }), attrs, children }
}

function circle(x: number, y: number, r = 9): VectorNode {
  return { tag: 'circle', attrs: { cx: String(x), cy: String(y), r: String(r) } }
}

const line: VectorNode = { tag: 'line', attrs: { x1: '40', y1: '71', x2: '60', y2: '71', stroke: '#111' } }
const left = group('LeftEye', [circle(32, 45), group('pupil-left', [circle(32, 45, 5)])])
const right = group('eye-R', [circle(68, 45)])
const mouth = group('mouth', [line])
const lid = group('lid-left', [line], { opacity: '0' })

function layer(...children: VectorNode[]) {
  return readVector({ kind: 'svg', x: -5, y: 10, width: 110, height: 100, children })
}

function ready() {
  return fromVector(layer(group('head', [left, right, mouth, lid]), group('ears', [circle(2, 10)])), 'Проба')
}

describe('Подготовка SVG', () => {
  it('подключает только целые допустимые имена и сохраняет регистр целей реакций', () => {
    for (const name of ['left_eye', 'eye-L', 'EyeLeft', 'LeftEye', 'eye-left']) {
      expect(namedRole(name)).toBe('eye-left')
    }
    for (const name of ['ears', 'eyes', 'eyelash', 'left_eye2', 'glasses', 'toString', 'constructor']) {
      expect(namedRole(name)).toBeUndefined()
    }
    const hero = ready()
    expect(layerNames(hero.layers[0])).toEqual(['head', 'LeftEye', 'pupil-left', 'eye-R', 'mouth', 'lid-left', 'ears'])
    expect(hero.svgFace.bindings).toEqual({
      head: [[0]], 'eye-left': [[0, 0]], 'pupil-left': [[0, 0, 1]], 'eye-right': [[0, 1]],
      mouth: [[0, 2]], 'lid-left': [[0, 3]],
    })
    expect(hero.face.left).toMatchObject({ x: 37 / 110, y: .35, enabled: true })
    expect(hero.face.mouth).toMatchObject({ width: 20 / 110, height: .13, y: .61 })
    expect(faceReport(hero)).toMatchObject({ status: 'ready', issues: [], prompt: '' })
    expect(needsExtendedPose({ revision: 1, active: true, character: hero })).toBe(true)
    expect(needsExtendedPose({ revision: 1, active: false, character: hero })).toBe(false)
  })

  it('не мутирует проверенное дерево, не выбирает первого и не переносит его в задание', () => {
    const source = layer(left, right, group('eye-left', [circle(25, 45)]), mouth, group('OMIT_LAYER', [circle(5, 65)]))
    const original = JSON.stringify(source)
    const hero = fromVector(source, 'OMIT_FILE')
    expect(JSON.stringify(source)).toBe(original)
    expect(hero.layers[0]).not.toBe(source)
    expect(hero.svgFace.bindings['eye-left']).toBeUndefined()
    expect(hero.svgFace.bindings['eye-right']).toEqual([[1]])
    const report = faceReport(hero)
    expect(report.issues).toContainEqual(expect.objectContaining({ code: 'duplicate', role: 'eye-left' }))
    expect(report.prompt).toMatch(/^Подготовьте/)
    expect(report.prompt).toContain('eye-right')
    expect(report.prompt).toContain('mouth')
    expect(report.prompt).not.toMatch(/OMIT|LeftEye|\[0, 0\]/)
    expect(report.prompt).toMatch(/512 КиБ.*512 узлов.*12 уровней.*4096 сегментов/)
    const fixed = assign(hero, 'eye-left', [[0]])
    expect(fixed.ok && faceReport(fixed.character).issues.some(issue => issue.role === 'eye-left')).toBe(false)
    expect(fixed.ok && faceReport(fixed.character).prompt).not.toContain('конфликт имён')
    expect(fixed.ok && fixed.character.svgFace.bindings['pupil-left']).toEqual([[0, 1]])
    expect(fixed.ok && faceReport(fixed.character).prompt).toBe('')
  })

  it('отключает пустые и сплюснутые глаза и зрачок в чужом глазу, но сохраняет рот', () => {
    const hero = fromVector(layer(group('eye-left', []), group('eye-right', [circle(50, 36)], { transform: 'scale(0)' }), mouth), 'A')
    expect(hero.svgFace.bindings).toEqual({ mouth: [[2]] })
    expect(faceReport(hero).issues.map(issue => issue.code)).toEqual(['empty', 'empty'])
    const other = fromVector(layer(group('eye-left', [circle(32, 45), group('pupil-right', [circle(32, 45, 3)])]), right, mouth), 'Б')
    expect(faceReport(other).issues.map(issue => issue.code)).toEqual(['pupil'])
    expect(other.svgFace.bindings['eye-left']).toEqual([[0]])
  })

  it('взаимный конфликт ролей не зависит от порядка обхода', () => {
    const hero = fromVector(layer(group('eye-left', [circle(32, 45), mouth]), right), 'A')
    expect(hero.svgFace.bindings).toEqual({ 'eye-right': [[1]] })
    expect(faceReport(hero).issues.map(issue => issue.code)).toEqual(['overlap', 'overlap'])
    expect(assign(hero, 'mouth', [[1]])).toMatchObject({ ok: false, reason: 'overlap' })
  })

  it('чужой зрачок за пределами головы не отключает всю голову', () => {
    const hero = fromVector(layer(group('head', [left, right, mouth]), group('pupil-right', [circle(45, 54, 2)])), 'A')
    expect(hero.svgFace.bindings.head).toEqual([[0]])
    expect(faceReport(hero).issues.map(item => item.code)).toEqual(['pupil'])
  })

  it('при движении всего рисунка сохраняет бровь за пределами неподходящей головы', () => {
    const hero = fromVector(layer(group('head', [left, right]), mouth, group('brow-left', [line])), 'A')
    expect(hero.svgFace.bindings.head).toBeUndefined()
    expect(hero.svgFace.bindings['brow-left']).toEqual([[2]])
    expect(faceReport(hero).issues.map(item => item.code)).toEqual(['head'])
  })

  it('предлагает поместить бровь в голову и не предлагает вложить всё лицо в бровь', () => {
    const hero = fromVector(layer(group('head', [left, right, mouth]), group('brow-left', [circle(25, 30)])), 'A')
    const report = faceReport(hero)
    expect(report.issues).toMatchObject([{ role: 'brow-left', code: 'head' }])
    expect(report.prompt).toContain('внутрь группы головы')
    expect(report.prompt).not.toContain('Вложите в неё')
  })

  it('подменяет ранее привязанный глаз стандартным без ложной диагностики зрачка и века', () => {
    for (const choice of ['standard', 'still'] as const) {
      const result = assign(ready(), 'eye-left', choice)
      if (!result.ok) {
        throw new Error(result.reason)
      }
      const { character } = result
      expect(faceReport(character).prompt).toBe('')
      expect(character.svgFace.bindings['eye-left']).toEqual(choice === 'standard' ? [[0, 0]] : undefined)
      expect(readCharacter(character)).toEqual(character)
      expect(needsExtendedPose({ revision: 1, active: true, character })).toBe(false)
    }
  })

  it('оставляет симметрию гипотезой, по клику выделяет компактную группу целиком', () => {
    const drawing = layer(
      group('', [circle(32, 45), circle(31, 45, 2)]),
      group('', [circle(68, 45), circle(67, 45, 2)]),
      line,
    )
    const hero = fromVector(drawing, 'Очки')
    expect(hero.svgFace.bindings).toEqual({})
    expect(hero.face.left.enabled).toBe(false)
    expect(faceReport(hero).issues).toHaveLength(3)
    const [pair] = suggestEyes(drawing)
    expect(pair.left.path).toEqual([0])
    expect(pair.right.path).toEqual([1])
    expect(suggestMouth(drawing, {})).toBeUndefined()
    const confirmed = { 'eye-left': [pair.left.path], 'eye-right': [pair.right.path] }
    expect(suggestMouth(drawing, confirmed)?.path).toEqual([2])
    expect(suggestMouth(drawing, { ...confirmed, 'brow-left': [[2]] })).toBeUndefined()
    expect(clickTarget(drawing, 'eye-left', '0.1')?.path).toEqual([0])
    expect(clickTarget(drawing, 'pupil-left', '0.1')?.path).toEqual([0, 1])
    expect(clickTarget(drawing, 'mouth', '2')?.path).toEqual([2])
    expect(prepareFace(drawing, hero.face).svgFace.bindings).toEqual({})
  })

  it('подсказки не захватывают части уже назначенного рта и другую сторону головы', () => {
    const drawing = layer(group('mouth', [circle(32, 45), circle(68, 45)]), circle(50, 24), circle(68, 80))
    expect(suggestEyes(drawing, { mouth: [[0]] })).toHaveLength(0)
    expect(suggestMouth(drawing, { 'eye-left': [[0, 0]], 'eye-right': [[0, 1]] })).toBeUndefined()
  })

  it('двигает два несоседних объекта как одно целое без перестановки и допускает явный выбор стандартной черты', () => {
    const drawing = layer(circle(25, 45), circle(70, 42), circle(29, 45, 3), line)
    let hero = fromVector(drawing, 'A')
    for (const change of [
      (value: SvgCharacter) => assign(value, 'eye-left', [[0], [2]]),
      (value: SvgCharacter) => assign(value, 'eye-right', 'standard'),
      (value: SvgCharacter) => assign(value, 'mouth', 'still'),
    ]) {
      const result = change(hero)
      if (!result.ok) {
        throw new Error(result.reason)
      }
      hero = result.character
    }
    expect(hero.layers[0]).toEqual(drawing)
    expect(hero.svgFace.standard).toEqual(['right'])
    expect(hero.face.right.enabled).toBe(true)
    expect(hero.face.mouth.enabled).toBe(false)
    expect(faceReport(hero).prompt).toBe('')
    expect(roleBounds(drawing, 'eye-left', [[0], [2]])?.x).toBe(25)
    expect(readCharacter(hero)).toEqual(hero)
  })
})

describe('Проверка при сохранении привязок', () => {
  it('переоткрывает v1 без распознавания авторских черт и не разрешает v2 для PNG', () => {
    const { svgFace, ...rest } = ready()
    const old = { ...rest, version: 1 }
    expect(readCharacter(old)).toEqual(old)
    expect(() => readCharacter({ ...old, svgFace })).toThrow()
    const png = fromPng({ width: 10, height: 10, data: 'data:image/png;base64,AAAA' }, 'A')
    expect(() => readCharacter({ ...png, version: 2, svgFace })).toThrow()
  })

  it.each<Record<string, unknown>>([
    { pupilRange: 1.01 }, { gazeSensitivity: -1 }, { browSensitivity: NaN }, { extra: 'javascript' },
    { standard: ['left'], still: ['eye-left'] }, { standard: ['left', 'left'] }, { still: ['head'] }, { still: ['constructor'] },
    { bindings: { 'eye-left': [[1], [1]] } }, { bindings: { 'eye-left': [[]] } },
    { bindings: { 'eye-left': [[1.1]] } }, { bindings: { 'eye-left': [[0, 99]] } },
    { bindings: { 'eye-left': [['0']] } }, { bindings: { 'eye-left': [[-1]] } },
    { bindings: { 'eye-left': [[0, 0]], 'eye-right': [[0, 0, 1]] } },
    { bindings: { 'eye-left': [[0, 0]], 'pupil-right': [[0, 0, 1]] } },
    { bindings: { 'eye-left': [[0, 0], [0, 0, 0]] } }, { bindings: { 'mouth-open': [[0, 3]] } },
    { bindings: { head: [[0]], mouth: [[1]] } }, { bindings: { 'eye-left': [[0, 3]] } },
    { bindings: { toString: [[0]] } }, { bindings: { mouth: [] } },
  ])('отклоняет недопустимое описание %j', patch => {
    const hero = ready()
    expect(() => readCharacter({ ...hero, svgFace: { ...hero.svgFace, ...patch } })).toThrow()
  })

  it('ограничивает настройки рта и разрешает хранить только обычный цвет', () => {
    const hero = ready()
    for (const patch of [{ offsetY: -.51 }, { offsetX: Infinity }, { height: 1.001 }, { color: 'url(#bad)' }]) {
      expect(() => readCharacter({ ...hero, svgFace: { ...hero.svgFace, mouth: { ...hero.svgFace.mouth, ...patch } } })).toThrow()
    }
  })

  it('сохраняет пути при переименовании и изменении правил, отклоняет старую ревизию и повреждённую привязку', () => {
    const store = new ArtStore()
    const hero = ready()
    const id = 'a'.repeat(22)
    store.commit(id, 0, hero, true)
    const next = store.commit(id, 1, {
      ...hero, name: 'Новое имя', rules: [{ on: 'wink', action: 'rotate', target: 'ears', degrees: 8 }],
    }, true)
    expect(next.character).toMatchObject({ revision: 2, svgFace: hero.svgFace })
    expect(() => store.commit(id, 1, hero, true)).toThrow('изменился')
    hero.svgFace.bindings['eye-right'] = [[0, 0]]
    expect(() => store.commit(id, 2, hero, true)).toThrow()
    expect(store.get(id)).toBe(next)
  })
})
