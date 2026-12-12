import { describe, expect, it } from 'vitest'
import { readKeys } from '../../web/client/keys'
import { Lease } from '../../web/client/lease'

describe('Срок доступа к сцене', () => {
  it('не принимает некорректное время', () => {
    const lease = new Lease(0)
    expect(lease.request(NaN)).toBeNull()
    expect(lease.accept(lease.request(0)!, NaN)).toBe(false)
    expect(lease.active(1)).toBe(false)
  })

  it('до подтверждения первый запрос разрешён, передача данных закрыта', () => {
    const lease = new Lease(50)
    expect(lease.remaining(50)).toBe(3000)
    expect(lease.active(50)).toBe(false)
    expect(lease.accept(1, 50)).toBe(false)
    const first = lease.request(50)!
    expect(lease.active(51)).toBe(false)
    expect(lease.accept(first, 52)).toBe(true)
    expect(lease.active(52)).toBe(true)
    expect(lease.remaining(52)).toBe(2998)
  })

  it('отсчитывает 3000 мс от отправки, включая дробные метки времени', () => {
    const lease = new Lease(0)
    const first = lease.request(0)!
    expect(lease.accept(first, 0)).toBe(true)
    const next = lease.request(900.25)!
    expect(lease.accept(next, 2999.75)).toBe(true)
    expect(lease.remaining(2999.75)).toBe(900.5)
    expect(lease.active(3900)).toBe(true)
    expect(lease.remaining(3900)).toBe(0.25)
    expect(lease.active(3900.25)).toBe(false)
    expect(lease.remaining(3900.25)).toBe(0)
    expect(lease.request(3900.25)).toBeNull()
    expect(lease.remaining(5000)).toBe(0)
  })

  it('отбрасывает неизвестный, ранний и повторный ответ без изменения срока', () => {
    const lease = new Lease(0)
    const nonce = lease.request(100)!
    for (const other of [0, -1, nonce + 1, nonce + 0.1, NaN, Infinity]) {
      expect(lease.accept(other, 100)).toBe(false)
    }
    expect(lease.accept(nonce, 99)).toBe(false)
    expect(lease.active(100)).toBe(false)
    expect(lease.remaining(100)).toBe(2900)
    expect(lease.accept(nonce, 100)).toBe(true)
    expect(lease.accept(nonce, 200)).toBe(false)
    expect(lease.remaining(200)).toBe(2900)
  })

  it.each([3000, 3001, 8000])('не активирует соединение по первому ответу через %i мс', time => {
    const lease = new Lease(0)
    const first = lease.request(0)!
    expect(lease.accept(first, time)).toBe(false)
    expect(lease.active(time)).toBe(false)
    expect(lease.request(time)).toBeNull()
  })

  it('потерянные продления не поддерживают доступ и не оживляют истёкшее соединение', () => {
    const lease = new Lease(0)
    const first = lease.request(0)!
    expect(lease.accept(first, 50)).toBe(true)
    const unanswered = [900, 1800, 2700, 2999].map(time => lease.request(time))
    expect(unanswered.every(id => id !== null)).toBe(true)
    expect(lease.active(2999)).toBe(true)
    expect(lease.remaining(2999)).toBe(1)
    expect(lease.active(3000)).toBe(false)
    expect(lease.accept(unanswered[3]!, 3000)).toBe(false)
    expect(lease.accept(unanswered[2]!, 3010)).toBe(false)
    expect(lease.request(3011)).toBeNull()
  })

  it('при перестановке ответов старый запрос теряет силу, новый остаётся действительным', () => {
    const lease = new Lease(0)
    const first = lease.request(0)!
    const second = lease.request(900)!
    const third = lease.request(1800)!
    expect(first).toBeLessThan(second)
    expect(second).toBeLessThan(third)
    expect(lease.accept(second, 1900)).toBe(true)
    expect(lease.accept(first, 2000)).toBe(false)
    expect(lease.remaining(2000)).toBe(1900)
    expect(lease.accept(third, 3800)).toBe(true)
    expect(lease.remaining(3800)).toBe(1000)
    expect(lease.active(4800)).toBe(false)
  })
})

const scene = 'Ab9-_'.repeat(4) + 'kQ'
const key = 'xY_8-'.repeat(8) + 'pZ0'
const fragment = scene + '.' + key

describe('Разбор фрагмента ссылки', () => {
  it('разделяет идентификатор и ключ в точке после 22 символов, сохраняя регистр', () => {
    expect(readKeys(fragment)).toStrictEqual({ scene, key })
  })

  it('не заменяет переданный ключ чужой сцены предыдущим ключом', () => {
    const otherScene = 'V'.repeat(22)
    const otherKey = 't'.repeat(43)
    expect(readKeys(fragment)).toEqual({ scene, key })
    // Проверка принадлежности секрета конкретной сцене выполняется на сервере.
    expect(readKeys(otherScene + '.' + otherKey)).toEqual({ scene: otherScene, key: otherKey })
    expect(readKeys(otherScene + '.' + key)).toEqual({ scene: otherScene, key })
  })

  it('отклоняет отсутствие фрагмента, постороннюю обёртку и неверную длину частей', () => {
    for (const text of [
      null, '', scene, key, key + '.' + scene, '#' + fragment, ' ' + fragment, fragment + '\n',
      'https://example.invalid/obs#' + fragment, fragment + '&key=' + key,
      fragment.slice(1), fragment.slice(0, -1), fragment + 'A', 'A' + fragment,
      scene.slice(1) + '.A' + key, scene + 'A.' + key.slice(1),
    ]) {
      expect(readKeys(text)).toBeNull()
    }
  })

  it('отклоняет неверный разделитель и посторонние символы даже при общей длине 66', () => {
    expect(readKeys(scene + ':' + key)).toBeNull()
    for (const char of ['.', ' ', '/', '+', '=', '%', '?', '#', '\n', 'Ж']) {
      expect(readKeys(scene.slice(1) + char + '.' + key)).toBeNull()
      expect(readKeys(scene + '.' + key.slice(1) + char)).toBeNull()
    }
  })
})
