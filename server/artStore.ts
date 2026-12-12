import { randomBytes } from 'node:crypto'
import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { emptyWardrobe, object, readCharacter, type CustomCharacter, type Wardrobe } from '../src/art/model'
import { isCharacter, type CharacterId } from '../src/core/characters'
import { readRules } from '../src/reactions/rules'
import { idPattern } from '../web/shared/protocol'
import { validatePng } from './png'

const fileLimit = 9 * 1024 * 1024
const totalLimit = 128 * 1024 * 1024
const cacheLimit = 4
const filePattern = /^art-[a-f0-9]{44}\.json$/

type Entry = {
  value: Wardrobe
  size: number
  stamp: string
}

function filename(scope: string) {
  if (typeof scope !== 'string' || !idPattern.test(scope)) {
    throw new Error('Проверьте идентификатор сцены.')
  }

  // В Windows две сцены, различающиеся только регистром, должны иметь разные файлы.
  return 'art-' + Buffer.from(scope, 'ascii').toString('hex') + '.json'
}

function readPresets(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) {
    throw new Error('Проверьте наборы реакций встроенных персонажей.')
  }

  const result: NonNullable<Wardrobe['presetRules']> = {}
  for (const [id, rules] of Object.entries(input)) {
    if (!isCharacter(id)) {
      throw new Error('Неизвестный встроенный персонаж.')
    }

    const checked = readRules(rules, [])
    if (checked.length) {
      result[id] = checked
    }
  }
  return Object.keys(result).length ? result : undefined
}

function checked(input: unknown, assignRevision = false): Wardrobe {
  const fields = ['active', 'revision', 'character']
  if (input && typeof input === 'object' && Object.hasOwn(input, 'presetRules')) {
    fields.push('presetRules')
  }
  const { active, revision, character, presetRules } = object(input, fields)
  if (typeof active !== 'boolean' || typeof revision !== 'number' || !Number.isSafeInteger(revision) ||
      revision < 1 || (active && character === null)) {
    throw new Error('Проверьте состояние персонажа.')
  }

  const value = character === null ? null : readCharacter(character)
  if (value) {
    if (assignRevision) {
      value.revision = revision
    } else if (value.revision !== revision) {
      throw new Error('Версии рисунка и описания не совпадают.')
    }

    for (const layer of value.layers) {
      if (layer.kind === 'png') {
        validatePng(layer.data, value.width, value.height)
      }
    }
  }

  const result: Wardrobe = { active, revision, character: value }
  if (presetRules !== undefined) {
    const rules = readPresets(presetRules)
    if (rules) {
      result.presetRules = rules
    }
  }
  return result
}

function freeze(value: object) {
  for (const field of Object.values(value)) {
    if (typeof field === 'object' && field !== null) {
      freeze(field)
    }
  }
  Object.freeze(value)
}

function replace(path: string, data: string) {
  const temporary = path + '.' + randomBytes(16).toString('hex') + '.tmp'
  try {
    writeFileSync(temporary, data, { flag: 'wx', mode: 0o600, flush: true })
    renameSync(temporary, path)
  } catch (reason) {
    if ((reason as NodeJS.ErrnoException).code !== 'EEXIST') {
      try {
        unlinkSync(temporary)
      } catch {
        // Запись могла завершиться до создания временного файла.
      }
    }
    throw new Error('Не удалось записать рисунок. Проверьте права и свободное место.')
  }
}

// Один процесс студии. На диске каждая сцена обновляется и проверяется независимо.
export class ArtStore {
  private readonly cache = new Map<string, Entry>()

  constructor(private readonly folder?: string) {}

  get(scope: string): Wardrobe {
    const name = filename(scope)
    const cached = this.cache.get(name)
    if (!this.folder) {
      return cached?.value ?? emptyWardrobe()
    }

    try {
      const path = join(this.folder, name)
      const stat = lstatSync(path, { throwIfNoEntry: false })
      if (!stat) {
        this.cache.delete(name)
        return emptyWardrobe()
      }
      if (!stat.isFile() || stat.size > fileLimit) {
        throw new Error()
      }

      const stamp = [stat.ino, stat.size, stat.ctimeMs, stat.mtimeMs].join('/')
      if (cached?.stamp === stamp) {
        this.cache.delete(name)
        this.cache.set(name, cached)
        return cached.value
      }

      const value = checked(JSON.parse(readFileSync(path, 'utf8')))
      freeze(value)
      this.cache.delete(name)
      this.cache.set(name, { value, stamp, size: stat.size })
      if (this.cache.size > cacheLimit) {
        this.cache.delete(this.cache.keys().next().value!)
      }
      return value
    } catch {
      this.cache.delete(name)
      throw new Error('Не удалось прочитать рисунок. Проверьте файл сцены или удалите повреждённого персонажа.')
    }
  }

  commit(scope: string, expected: number, value: CustomCharacter | null, active: boolean,
    presetRules?: Partial<Record<CharacterId, unknown>>): Wardrobe {
    const current = this.get(scope)
    if (expected !== current.revision) {
      throw new Error('Рисунок уже изменился. Откройте настройки заново.')
    }

    // Удаление рисунка сохраняет правила встроенных героев и новую ревизию, иначе старый черновик
    // после перезапуска мог бы совпасть с номером заново созданного персонажа.
    const revision = current.revision + 1
    const next = checked({
      revision, active: value === null ? false : active, character: value,
      presetRules: presetRules === undefined ? current.presetRules : presetRules,
    }, true)
    const name = filename(scope)
    const data = JSON.stringify(next)
    const size = Buffer.byteLength(data)
    if (size > fileLimit) {
      throw new Error('Предел размера файла персонажа — 9 МиБ.')
    }
    const used = this.usedExcept(name)
    if ((next.character || next.presetRules) && used + size > totalLimit) {
      throw new Error('Для рисунков отведено 128 МиБ. Удалите ненужных персонажей.')
    }

    freeze(next)
    if (this.folder) {
      replace(join(this.folder, name), data)
      this.cache.delete(name)
    } else {
      this.cache.set(name, { value: next, size, stamp: '' })
    }

    return next
  }

  hide(scope: string, expected: number, select: () => void): Wardrobe {
    const current = this.get(scope)
    if (!current.active || !current.character || current.revision !== expected) {
      throw new Error('Рисунок уже изменился. Откройте настройки заново.')
    }

    // Сцена рассылает выбор сразу после сохранения. Сначала фиксируем рисунок
    // и оставляем возможность вернуть его вместе с прежней ревизией.
    const finish = this.reserve(filename(scope))
    let rollback = false
    try {
      const next = this.commit(scope, expected, current.character, false)
      rollback = true
      select()
      rollback = false
      return next
    } finally {
      finish(rollback)
    }
  }

  private reserve(name: string) {
    if (!this.folder) {
      const previous = this.cache.get(name)!
      return (rollback: boolean) => {
        if (rollback) {
          this.cache.set(name, previous)
        }
      }
    }

    // Резервируем место до первой записи. Даже при заполненном диске
    // для отката достаточно переименовать файл в том же каталоге.
    const path = join(this.folder, name)
    const backup = path + '.' + randomBytes(16).toString('hex') + '.bak'
    try {
      copyFileSync(path, backup, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    } catch {
      throw new Error('Не удалось сохранить копию рисунка. Проверьте права и свободное место.')
    }

    return (rollback: boolean) => {
      if (rollback) {
        this.cache.delete(name)
        try {
          renameSync(backup, path)
        } catch {
          throw new Error('Не удалось вернуть рисунок. Сохранена копия .bak в .murstudio/art.')
        }
        return
      }

      try {
        unlinkSync(backup)
      } catch {
        console.warn('Не удалось удалить копию рисунка .bak в .murstudio/art.')
      }
    }
  }

  remove(scope: string) {
    const name = filename(scope)
    if (this.folder) {
      try {
        unlinkSync(join(this.folder, name))
      } catch (reason) {
        if ((reason as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw new Error('Не удалось удалить рисунок. Проверьте доступ к файлу.')
        }
      }
    }
    this.cache.delete(name)
  }

  private usedExcept(skip: string) {
    let size = 0
    if (!this.folder) {
      for (const [name, entry] of this.cache) {
        if (name !== skip) {
          size += entry.size
        }
      }
      return size
    }

    try {
      mkdirSync(this.folder, { recursive: true, mode: 0o700 })
      for (const name of readdirSync(this.folder)) {
        if (name === skip || !filePattern.test(name)) continue

        const stat = lstatSync(join(this.folder, name), { throwIfNoEntry: false })
        if (stat?.isFile()) {
          size += stat.size
        }
      }
    } catch {
      throw new Error('Не удалось проверить место для рисунков. Проверьте доступ к каталогу.')
    }
    return size
  }
}
