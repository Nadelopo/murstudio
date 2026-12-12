import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ArtStore } from '../../server/artStore'
import { emptyWardrobe, fromPng } from '../../src/art/model'

const first = 'A'.repeat(22)
const second = 'a'.repeat(22)
// Один полупрозрачный пиксель RGBA, без служебных блоков.
const data = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPQZ3CqAAABvQDqH56hYwAAAABJRU5ErkJggg=='

function drawing() {
  return fromPng({ width: 1, height: 1, data }, 'Сирень')
}

function temporary(run: (folder: string, store: ArtStore) => void) {
  const folder = mkdtempSync(join(tmpdir(), 'mur-art-'))
  try {
    run(folder, new ArtStore(folder))
  } finally {
    for (const filename of readdirSync(folder)) {
      unlinkSync(join(folder, filename))
    }
    rmdirSync(folder)
  }
}

describe('Локальные ресурсы персонажей', () => {
  it('изолирует черновик, проверенное состояние и чужие сцены в памяти', () => {
    const store = new ArtStore()
    const input = drawing()
    const saved = store.commit(first, 0, input, true)
    input.face.left.x = 0
    expect(store.get(first).character!.face.left.x).toBe(drawing().face.left.x)
    expect(() => { saved.character!.face.right.angle = 40 }).toThrow()
    expect(store.get(first).character!.face.right.angle).toBe(0)
    expect(store.get(second)).toEqual(emptyWardrobe())
    store.remove(first)
    expect(store.get(first)).toEqual(emptyWardrobe())
  })

  it('восстанавливает включённый и отложенный рисунки после перезапуска, различает регистр ID', () => {
    temporary((folder, store) => {
      const current = store.commit(first, 0, drawing(), true)
      const draft = drawing()
      draft.face.left.angle = -23
      draft.face.mouth.backing = '#663399'
      const other = store.commit(second, 0, draft, false)
      expect(current).toEqual({ revision: 1, active: true, character: { ...drawing(), revision: 1 } })
      expect(readdirSync(folder)).toHaveLength(2)

      const reopened = new ArtStore(folder)
      expect(reopened.get(first)).toEqual(current)
      expect(reopened.get(second)).toEqual(other)
      const next = reopened.commit(first, 1, current.character, false)
      expect(next.character?.revision).toBe(2)
      expect(new ArtStore(folder).get(first)).toEqual(next)
    })
  })

  it('не заменяет новую версию из устаревшей панели, даже если версия была в кэше', () => {
    temporary((folder, store) => {
      store.commit(first, 0, drawing(), true)
      const stale = store.get(first)
      const updated = new ArtStore(folder).commit(first, 1, { ...drawing(), name: 'Фиалка' }, false)
      expect(() => store.commit(first, stale.revision, stale.character, true)).toThrow('уже изменился')
      expect(store.get(first)).toEqual(updated)
    })
  })

  it('держит в кэше четыре последних рисунка, остальные доступны с диска', () => {
    temporary((folder, store) => {
      const ids = ['A', 'a', 'b', 'c', 'd'].map(letter => letter.repeat(22))
      for (const id of ids) {
        store.commit(id, 0, drawing(), true)
      }

      const recent = store.get(first)
      const old = store.get(second)
      store.get(ids[2])
      store.get(ids[3])
      expect(store.get(first)).toBe(recent)
      store.get(ids[4])
      const restored = store.get(second)
      expect(restored).not.toBe(old)
      expect(restored).toEqual(old)
      expect(store.get(first)).toBe(recent)
      expect(readdirSync(folder)).toHaveLength(5)
    })
  })

  it('при отказе сцены возвращает исходный файл с правилами и ревизией, удаляет резерв после повтора', () => {
    temporary((folder, store) => {
      const saved = store.commit(first, 0, drawing(), true, {
        frog: [{ on: 'wink', target: 'hero', action: 'jump', height: 15 }],
      })
      const [name] = readdirSync(folder)
      const path = join(folder, name)
      const original = readFileSync(path)
      expect(() => store.hide(first, saved.revision, () => {
        expect(new ArtStore(folder).get(first).active).toBe(false)
        throw new Error('Сцена недоступна')
      })).toThrow('Сцена недоступна')

      expect(readdirSync(folder)).toEqual([name])
      expect(readFileSync(path)).toEqual(original)
      expect(store.get(first)).toEqual(saved)
      expect(new ArtStore(folder).get(first)).toEqual(saved)
      const hidden = store.hide(first, saved.revision, () => {})
      expect(hidden).toMatchObject({ active: false, revision: 2, presetRules: saved.presetRules })
      expect(new ArtStore(folder).get(first)).toEqual(hidden)
      expect(readdirSync(folder)).toEqual([name])
    })
  })

  it('при нехватке места оставляет только исходные файлы и не отправляет выбор героя', () => {
    temporary((folder, store) => {
      const saved = store.commit(first, 0, drawing(), true)
      store.commit(second, 0, drawing(), true)
      const names = readdirSync(folder)
      const large = names.find(name => name.includes(Buffer.from(second).toString('hex')))!
      truncateSync(join(folder, large), 128 * 1024 * 1024)
      let selected = false
      expect(() => store.hide(first, saved.revision, () => { selected = true })).toThrow('128 МиБ')
      expect(selected).toBe(false)
      expect(readdirSync(folder)).toEqual(names)
      expect(new ArtStore(folder).get(first)).toEqual(saved)
    })
  })

  it('удаляет пиксели и кэш, сохраняет номер изменения вплоть до удаления сцены', () => {
    temporary((folder, store) => {
      store.commit(first, 0, drawing(), true)
      const previous = store.get(first)
      const result = store.commit(first, 1, null, false)
      expect(result).toEqual({ revision: 2, active: false, character: null })
      expect(store.get(first)).toEqual(result)
      expect(JSON.parse(readFileSync(join(folder, readdirSync(folder)[0]), 'utf8'))).toEqual(result)
      const reopened = new ArtStore(folder)
      expect(() => reopened.commit(first, previous.revision, previous.character, true)).toThrow('уже изменился')
      reopened.remove(first)
      expect(readdirSync(folder)).toEqual([])
      expect(store.get(first)).toEqual(emptyWardrobe())
    })
  })

  it('не применяет неверную разметку, повреждённый или несоразмерный PNG', () => {
    temporary((folder, store) => {
      const saved = store.commit(first, 0, drawing(), true)
      const invalid = drawing()
      invalid.face.left.x = 2
      expect(() => store.commit(first, 1, invalid, true)).toThrow()
      expect(() => store.commit(first, 1, { ...drawing(), width: 2 }, true)).toThrow('PNG')
      expect(() => store.commit(first, 1, fromPng({ width: 1, height: 1, data: data.slice(0, -4) }, 'X'), true)).toThrow()
      expect(new ArtStore(folder).get(first)).toEqual(saved)
    })
  })

  it('проверяет пиксели и состояние с диска, не затирает испорченные данные, допускает явное удаление', () => {
    temporary((folder, store) => {
      const saved = store.commit(first, 0, drawing(), true)
      const path = join(folder, readdirSync(folder)[0])
      const other = store.commit(second, 0, drawing(), false)
      const invalid = [
        '{"secret":"скрыто"',
        JSON.stringify({ ...saved, revision: 42 }),
        JSON.stringify({ ...saved, character: null }),
        JSON.stringify({ ...saved, character: { ...saved.character, height: 20 } }),
      ]

      for (const text of invalid) {
        writeFileSync(path, text)
        const reopened = new ArtStore(folder)
        expect(() => reopened.get(first)).toThrow('Не удалось прочитать рисунок')
        expect(() => reopened.commit(first, 0, drawing(), true)).toThrow('Не удалось прочитать рисунок')
        expect(readFileSync(path, 'utf8')).toBe(text)
        expect(reopened.get(second)).toEqual(other)
      }

      store.remove(first)
      expect(store.get(first)).toEqual(emptyWardrobe())
      expect(store.get(second)).toEqual(other)
    })
  })

  it.each(['', '../' + first, '..\\' + first, 'a'.repeat(21), first + '.', 'a'.repeat(21) + '/'])(
    'не использует произвольные пути и неверный ID «%s»',
    id => {
      const store = new ArtStore()
      expect(() => store.get(id)).toThrow('идентификатор')
      expect(() => store.commit(id, 0, drawing(), true)).toThrow('идентификатор')
      expect(() => store.remove(id)).toThrow('идентификатор')
    },
  )

  it('ограничивает размер файла до разбора и совокупный размер хранилища до записи', () => {
    temporary((folder, store) => {
      store.commit(first, 0, drawing(), true)
      const path = join(folder, readdirSync(folder)[0])
      truncateSync(path, 9 * 1024 * 1024 + 1)
      expect(() => store.get(first)).toThrow('Не удалось прочитать рисунок')
      truncateSync(path, 128 * 1024 * 1024)
      expect(() => store.commit(second, 0, drawing(), true)).toThrow('128 МиБ')
      expect(readdirSync(folder)).toHaveLength(1)
      store.remove(first)
      expect(store.commit(second, 0, drawing(), true).active).toBe(true)
    })
  })

  it('не проходит по каталогам вместо рисунков и не выдаёт их пути в ошибках', () => {
    temporary((folder, store) => {
      store.commit(first, 0, drawing(), true)
      const path = join(folder, readdirSync(folder)[0])
      unlinkSync(path)
      mkdirSync(path)
      try {
        expect(() => store.get(first)).toThrow('Не удалось прочитать рисунок')
        expect(() => store.remove(first)).toThrow('Не удалось удалить рисунок')
      } finally {
        rmdirSync(path)
      }
    })
  })
})
