import { mkdtempSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createArt } from '../../server/art'
import { ArtStore } from '../../server/artStore'
import { emptyWardrobe, fromPng } from '../../src/art/model'
import type { ReactionRule } from '../../src/reactions/rules'

const scope = 'B'.repeat(22)
const other = 'b'.repeat(22)
const jump = { on: 'shout', target: 'hero', action: 'jump', height: 24 } satisfies ReactionRule
const turn = { on: 'wink', target: 'hero', action: 'rotate', degrees: -10 } satisfies ReactionRule
const data = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPQZ3CqAAABvQDqH56hYwAAAABJRU5ErkJggg=='

function setup() {
  const art = createArt(true)
  const select = vi.fn()
  const apply = (body: unknown) => art.apply(scope, body, select)
  const rules = (expected: number, preset: string, rules: unknown) => apply({ action: 'rules', expected, preset, rules })

  return { art, select, apply, rules }
}

describe('Правила встроенных героев', () => {
  it('обновляет один набор без смены героя, разделяет сцены и удаляет пустые наборы', () => {
    const { art, select, rules } = setup()
    const draft = { ...jump }
    const saved = rules(0, 'cat', [draft])
    draft.height = 15
    expect(saved).toEqual({ revision: 1, active: false, character: null, presetRules: { cat: [jump] } })
    expect(Object.isFrozen(saved.presetRules!.cat![0])).toBe(true)
    expect(art.get(other)).toEqual(emptyWardrobe())
    expect(rules(1, 'potato', [turn]).presetRules).toEqual({ cat: [jump], potato: [turn] })
    expect(rules(2, 'cat', [turn]).presetRules).toEqual({ cat: [turn], potato: [turn] })
    expect(rules(3, 'potato', []).presetRules).toEqual({ cat: [turn] })
    expect(rules(4, 'cat', [])).toEqual({ revision: 5, active: false, character: null })
    expect(select).not.toHaveBeenCalled()
  })

  it('переживает переключения, редактирование и удаление собственного рисунка', () => {
    const { art, apply, select, rules } = setup()
    const character = fromPng({ width: 1, height: 1, data }, 'Точка')
    character.rules = [turn]
    rules(0, 'frog', [jump])
    const saved = apply({ action: 'save', expected: 1, character })
    expect(saved.presetRules).toEqual({ frog: [jump] })
    expect(() => rules(2, 'cat', [turn])).toThrow()
    expect(art.get(scope)).toEqual(saved)
    const hidden = apply({ action: 'hide', preset: 'frog', expected: 2 })
    expect(hidden.presetRules).toEqual(saved.presetRules)
    const edited = rules(3, 'frog', [turn])
    expect(edited.character).toEqual({ ...character, revision: 4 })
    expect(edited.active).toBe(false)
    const active = apply({ action: 'activate', expected: 4 })
    expect(active.presetRules).toEqual({ frog: [turn] })
    const deleted = apply({ action: 'delete', expected: 5 })
    expect(deleted).toEqual({ active: false, revision: 6, character: null, presetRules: { frog: [turn] } })
    expect(select).toHaveBeenCalledExactlyOnceWith('frog')
    art.remove(scope)
    expect(art.get(scope)).toEqual(emptyWardrobe())
  })

  it('отклоняет старую версию, чужие имена, лишние поля и слои SVG без потери настроек', () => {
    const { art, apply, rules, select } = setup()
    const saved = rules(0, 'cat', [jump])
    expect(() => rules(0, 'cat', [turn])).toThrow()
    expect(() => rules(1, '__proto__', [jump])).toThrow()
    expect(() => rules(1, 'custom', [jump])).toThrow()
    expect(() => rules(1, 'cat', jump)).toThrow()
    expect(() => rules(1, 'cat', [{ ...turn, target: 'ears' }])).toThrow('ears')
    expect(() => rules(1, 'cat', [{ ...turn, script: 'x' }])).toThrow()
    expect(() => apply({ action: 'rules', expected: 1, preset: 'cat', rules: [], active: true })).toThrow()
    expect(art.get(scope)).toEqual(saved)
    expect(select).not.toHaveBeenCalled()
  })

  it('читает прежний формат и проверяет каждое правило при записи и после перезапуска', () => {
    const folder = mkdtempSync(join(tmpdir(), 'mur-preset-'))
    try {
      const store = new ArtStore(folder)
      const old = store.commit(scope, 0, null, false)
      const path = join(folder, readdirSync(folder)[0])
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ active: false, revision: 1, character: null })
      const reopened = new ArtStore(folder)
      expect(reopened.get(scope)).toEqual(old)
      const saved = reopened.commit(scope, 1, null, false, { shark: [jump] })
      expect(new ArtStore(folder).get(scope)).toEqual({ ...old, revision: 2, presetRules: { shark: [jump] } })
      expect(() => store.commit(scope, 1, null, false, { cat: [turn] })).toThrow()
      expect(() => store.commit(scope, 2, null, false, { cat: [{ ...turn, target: 'ears' }] })).toThrow()
      expect(new ArtStore(folder).get(scope)).toEqual(saved)

      for (const presetRules of [null, [], 42, { shark: null }, { hero: [jump] }, { constructor: [] },
        { shark: [{ ...jump, height: 500 }] }, { shark: [{ ...turn, target: 'ears' }] }]) {
        writeFileSync(path, JSON.stringify({ ...saved, presetRules }))
        expect(() => new ArtStore(folder).get(scope)).toThrow('Не удалось прочитать рисунок')
      }
    } finally {
      for (const name of readdirSync(folder)) {
        unlinkSync(join(folder, name))
      }
      rmdirSync(folder)
    }
  })
})
