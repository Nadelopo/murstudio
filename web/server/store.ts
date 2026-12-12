import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isCharacter, type CharacterId } from '../../src/core/characters'
import { idPattern } from '../shared/protocol'

export const maxScenes = 1024

export type SavedScene = {
  id: string
  character: CharacterId
  ownerHash: string
  viewerHash: string | null
  bindingHash: string | null
}

function digest(value: unknown) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

// Список полей ограничен в обе стороны. Даже если среда исполнения
// добавит к объекту данные подключения, они не должны попасть на диск.
function record(input: SavedScene): SavedScene {
  const { id, character, ownerHash, viewerHash, bindingHash } = input
  if (typeof id !== 'string' || !idPattern.test(id) || !isCharacter(character) ||
    !digest(ownerHash) || (viewerHash !== null && !digest(viewerHash)) ||
    (bindingHash !== null && (!viewerHash || !digest(bindingHash)))) {
    throw new Error('Неверные данные сцены.')
  }

  return { id, character, ownerHash, viewerHash, bindingHash }
}

function load(file: string) {
  const saved = new Map<string, SavedScene>()
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    if (data.version !== 1 || !Array.isArray(data.scenes) || data.scenes.length > maxScenes) {
      throw new Error()
    }

    for (const input of data.scenes) {
      const row = record(input)
      if (saved.has(row.id)) {
        throw new Error()
      }

      saved.set(row.id, row)
    }
  } catch (reason) {
    // Только отсутствующий файл означает новый стенд. Не затираем повреждённый.
    if ((reason as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error('Не удалось прочитать хранилище сцен.')
    }
  }

  return saved
}

function save(file: string, rows: Map<string, SavedScene>) {
  const contents = JSON.stringify({ version: 1, scenes: [...rows.values()] })
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temporary = file + '.' + randomBytes(16).toString('hex') + '.tmp'
  try {
    writeFileSync(temporary, contents, { flag: 'wx', mode: 0o600, flush: true })
    renameSync(temporary, file)
  } catch (reason) {
    if ((reason as NodeJS.ErrnoException).code !== 'EEXIST') {
      try {
        unlinkSync(temporary)
      } catch {
        // Файл мог не создаться.
      }
    }

    throw new Error('Не удалось записать хранилище сцен.')
  }
}

// Один процесс. Синхронно фиксируем только редкие изменения прав и настроек.
// Если запись не удалась, старое состояние сохраняется и в памяти, и на диске.
export class SceneStore {
  private rows: Map<string, SavedScene>

  constructor(private readonly file?: string) {
    this.rows = file ? load(file) : new Map()
  }

  values() {
    return this.rows.values()
  }

  put(scene: SavedScene) {
    const next = new Map(this.rows)
    next.set(scene.id, record(scene))
    this.commit(next)
  }

  remove(id: string) {
    const next = new Map(this.rows)
    next.delete(id)
    this.commit(next)
  }

  private commit(rows: Map<string, SavedScene>) {
    if (this.file) {
      save(this.file, rows)
    }

    this.rows = rows
  }
}
