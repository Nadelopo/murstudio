import type { IncomingMessage } from 'node:http'
import { emptyWardrobe, numberIn, object, readCharacter, type ArtNotice } from '../src/art/model'
import { ArtStore } from './artStore'
import { isCharacter, type CharacterId } from '../src/core/characters'
import { faceReport } from '../src/svg-face/report'

export async function readArt(request: IncomingMessage) {
  const limit = 9 * 1024 * 1024
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of request) {
    length += chunk.length
    if (length > limit) {
      throw new Error('Слишком большой файл персонажа.')
    }
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

export function createArt(test: boolean) {
  const store = new ArtStore(test ? undefined : '.murstudio/art')

  function get(scope: string): ArtNotice {
    if (!scope) {
      return emptyWardrobe()
    }
    try {
      return store.get(scope)
    } catch {
      return { ...emptyWardrobe(), broken: true }
    }
  }

  function apply(scope: string, value: unknown, select: (id: CharacterId) => void): ArtNotice {
    const operation = typeof value === 'object' && value && 'action' in value ? value.action : null
    const fields = ['action', 'expected']
    if (operation === 'save') {
      fields.push('character')
    } else if (operation === 'hide') {
      fields.push('preset')
    } else if (operation === 'rules') {
      fields.push('preset', 'rules')
    }
    const body = object(value, fields)
    const expected = numberIn(body.expected, 0, Number.MAX_SAFE_INTEGER)
    if (body.action === 'discardBroken' && get(scope).broken) {
      store.remove(scope)
      return emptyWardrobe()
    }
    if (body.action === 'save') {
      const character = readCharacter(body.character)
      if (character.version === 2 && faceReport(character).status !== 'ready') {
        throw new Error('Для нерешённых черт SVG выберите слой, стандартную черту или «Оставить как есть».')
      }

      return store.commit(scope, expected, character, true)
    }
    if (body.action === 'rules') {
      const current = store.get(scope)
      if (current.active || !isCharacter(body.preset)) {
        throw new Error('Для настройки реакций выберите встроенного персонажа.')
      }

      const rules = { ...current.presetRules, [body.preset]: body.rules }
      return store.commit(scope, expected, current.character, false, rules)
    }
    if (body.action === 'delete') {
      return store.commit(scope, expected, null, false)
    }
    if (body.action === 'activate') {
      const { character, revision } = store.get(scope)
      if (character && revision === expected) {
        return store.commit(scope, expected, character, true)
      }
    }
    if (body.action === 'hide' && isCharacter(body.preset)) {
      const { preset } = body
      const current = get(scope)
      if (current.revision === expected) {
        // Переключение между встроенными героями не меняет рисунок.
        // При повреждённом файле оставляем ошибку и возможность его удалить.
        if (!current.active) {
          select(preset)
          return { ...current, preset }
        }

        const hidden = store.hide(scope, expected, () => select(preset))
        return { ...hidden, preset }
      }
    }
    throw new Error('Проверьте выбранного персонажа и повторите действие.')
  }

  return {
    get, apply,
    remove(scope: string) {
      try {
        store.remove(scope)
      } catch {
        // Удаление недоступного файла не должно мешать немедленному отзыву прав.
        console.warn('Не удалось удалить рисунок удалённой сцены. Проверьте доступ к .murstudio/art.')
      }
    },
  }
}
