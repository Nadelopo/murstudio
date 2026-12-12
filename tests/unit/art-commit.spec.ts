import { afterEach, describe, expect, it, vi } from 'vitest'
import { createArt } from '../../server/art'
import { ArtStore } from '../../server/artStore'
import { emptyWardrobe, fromPng } from '../../src/art/model'
import { Scenes } from '../../web/server/scenes'
import { SceneStore } from '../../web/server/store'
import type { Notice } from '../../web/shared/protocol'

const data = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPQZ3CqAAABvQDqH56hYwAAAABJRU5ErkJggg=='
const character = fromPng({ width: 1, height: 1, data }, 'Точка')

function setup() {
  const art = createArt(true)
  const scenes = new Scenes(undefined, Date.now, true)
  const messages: Notice[] = []
  const panel = { send: (notice: Notice) => messages.push(notice), close: vi.fn() }
  scenes.receive(panel, { type: 'create', character: 'cat' })
  const { scene } = messages.find(item => item.type === 'created')!
  messages.length = 0
  const apply = (body: unknown) => art.apply(scene, body, id => scenes.setCharacter(scene, id))
  const hide = (expected: number) => apply({ action: 'hide', preset: 'frog', expected })
  const get = () => art.get(scene)
  const save = () => apply({ action: 'save', expected: 0, character })

  return { apply, get, save, hide, messages }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Выбор встроенного героя', () => {
  it('при отказе записи рисунка не меняет героя сцены и ничего не рассылает', () => {
    const { get, save, hide, messages } = setup()
    const saved = save()
    const persist = vi.spyOn(SceneStore.prototype, 'put')
    vi.spyOn(ArtStore.prototype, 'commit').mockImplementationOnce(() => {
      throw new Error('Отказ записи рисунка')
    })

    expect(() => hide(1)).toThrow('Отказ записи рисунка')
    expect(persist).not.toHaveBeenCalled()
    expect(messages).toEqual([])
    expect(get()).toEqual(saved)
    expect(hide(1)).toMatchObject({ active: false, revision: 2, preset: 'frog' })
    expect(persist).toHaveBeenCalledOnce()
  })

  it('при отказе записи сцены восстанавливает рисунок и позволяет повторить ту же команду', () => {
    const { get, save, hide, messages } = setup()
    const saved = save()
    vi.spyOn(SceneStore.prototype, 'put').mockImplementationOnce(() => {
      throw new Error('Отказ записи сцены')
    })

    expect(() => hide(1)).toThrow('Отказ записи сцены')
    expect(messages).toEqual([])
    expect(get()).toEqual(saved)
    expect(hide(1)).toMatchObject({ active: false, revision: 2, preset: 'frog' })
    expect(messages).toEqual([expect.objectContaining({ type: 'state', character: 'frog' })])
  })

  it('без рисунка не требует записи в хранилище рисунков', () => {
    const { hide, get, messages } = setup()
    const commit = vi.spyOn(ArtStore.prototype, 'commit')
    expect(() => hide(1)).toThrow()
    expect(messages).toEqual([])
    expect(hide(0)).toEqual({ ...emptyWardrobe(), preset: 'frog' })
    expect(messages).toEqual([expect.objectContaining({ type: 'state', character: 'frog' })])
    expect(get()).toEqual(emptyWardrobe())
    expect(commit).not.toHaveBeenCalled()
  })

  it('сохраняет неактивный рисунок и его версию, отклоняет устаревшие назначения', () => {
    const { get, save, hide, messages, apply } = setup()
    save()
    expect(() => hide(0)).toThrow()
    const previous = apply({ action: 'hide', preset: 'cat', expected: 1 })
    messages.length = 0
    const commit = vi.spyOn(ArtStore.prototype, 'commit')
    expect(() => hide(1)).toThrow()
    expect(messages).toEqual([])
    expect(hide(2)).toEqual({ ...previous, preset: 'frog' })
    expect(get()).toMatchObject({ active: false, revision: 2, character: previous.character })
    expect(commit).not.toHaveBeenCalled()
  })

  it('разрешает выбрать пресет при повреждённом рисунке, сохраняя ошибку и исходный файл', () => {
    const { hide, messages } = setup()
    const commit = vi.spyOn(ArtStore.prototype, 'commit')
    vi.spyOn(ArtStore.prototype, 'get').mockImplementation(() => {
      throw new Error('Рисунок повреждён')
    })
    expect(() => hide(1)).toThrow()
    expect(messages).toEqual([])
    expect(hide(0)).toEqual({ ...emptyWardrobe(), broken: true, preset: 'frog' })
    expect(messages).toEqual([expect.objectContaining({ type: 'state', character: 'frog' })])
    expect(commit).not.toHaveBeenCalled()
  })
})
