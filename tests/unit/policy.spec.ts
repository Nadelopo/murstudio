import type { IncomingMessage } from 'node:http'
import { describe, expect, it } from 'vitest'
import { localRequest, pairing, readCommand } from '../../server/policy'
import { defaults } from '../../src/core/settings'

const origin = 'http://localhost:4173'
const panel = '/_mur/panel'
const view = '/_mur/view'
const command = '/_mur/command'

// Достаточно полей HTTP-запроса, которые читает политика. Сокеты не открываем.
function request(path = '/', method = 'GET', remoteAddress = '::1') {
  return {
    method,
    socket: { localPort: 4173, remoteAddress },
    headers: {
      host: 'localhost:4173',
      referer: origin + path,
      'sec-fetch-site': 'same-origin',
      ...(method === 'POST' && {
        origin,
        'content-type': 'application/json',
        'x-murstudio': 'panel',
      }),
    },
  } as unknown as IncomingMessage
}

describe('Локальные запросы OBS', () => {
  it.each(['127.0.0.1', '::1', '::ffff:127.0.0.1'])('принимает loopback %s', address => {
    expect(localRequest(request('/', 'GET', address), panel)).toBe(true)
    expect(localRequest(request('/obs', 'GET', address), view)).toBe(true)
    expect(localRequest(request('/', 'POST', address), command)).toBe(true)
  })

  it.each(['192.0.2.3', '2001:db8::1', '::ffff:192.0.2.3', ''])('отклоняет чужой или пустой адрес %s', address => {
    expect(localRequest(request('/', 'GET', address), panel)).toBe(false)
    expect(localRequest(request('/obs', 'GET', address), view)).toBe(false)
    expect(localRequest(request('/', 'POST', address), command)).toBe(false)
  })

  it.each(['/', '/index.html'])('панель %s получает статус и отправляет команды', path => {
    expect(localRequest(request(path), panel)).toBe(true)
    expect(localRequest(request(path, 'POST'), command)).toBe(true)
    expect(localRequest(request(path), view)).toBe(false)
    expect(localRequest(request(path), command)).toBe(false)
    expect(localRequest(request(path, 'POST'), panel)).toBe(false)
  })

  it.each(['/obs', '/obs/'])('источник %s получает только поток просмотра', path => {
    expect(localRequest(request(path), view)).toBe(true)
    expect(localRequest(request(path, 'POST'), view)).toBe(false)
    expect(localRequest(request(path), panel)).toBe(false)
    expect(localRequest(request(path, 'POST'), command)).toBe(false)
  })

  it.each([
    ['host', 'localhost:4174'],
    ['host', '127.0.0.1:4173'],
    ['origin', 'https://localhost:4173'],
    ['origin', 'null'],
    ['referer', 'https://example.org/'],
    ['referer', 'http://localhost:4174/'],
    ['referer', 'not-an-address'],
    ['referer', origin + '/other'],
    ['sec-fetch-site', 'same-site'],
    ['sec-fetch-site', 'cross-site'],
  ])('несогласованный заголовок %s = %s', (key, value) => {
    const req = request()
    req.headers[key] = value
    expect(localRequest(req, panel)).toBe(false)
  })

  it.each(['host', 'origin', 'referer', 'sec-fetch-site', 'x-murstudio', 'content-type'])(
    'не принимает команду без заголовка %s',
    key => {
      const req = request('/', 'POST')
      delete req.headers[key]
      expect(localRequest(req, command)).toBe(false)
    },
  )

  it('требует POST, роль панели, JSON и известный маршрут', () => {
    const req = request('/', 'POST')
    expect(localRequest(req, '/_mur/other')).toBe(false)
    req.method = 'PUT'
    expect(localRequest(req, command)).toBe(false)
    req.method = 'POST'
    req.headers['x-murstudio'] = 'view'
    expect(localRequest(req, command)).toBe(false)
    req.headers['x-murstudio'] = 'panel'
    req.headers['content-type'] = 'text/plain'
    expect(localRequest(req, command)).toBe(false)
  })
})

const motion = { x: 0.41, y: 0.51, roll: -0.3 }
const expression = { blinkLeft: 0, blinkRight: 0.1, smileLeft: 0.2, smileRight: 0.3, jaw: 0.4 }
const camera = { mode: 'avatar', source: 'camera', label: 'Камера' }

describe('Команды локального вывода', () => {
  it('сохраняет числовую калибровку взгляда и бровей без точек лица', () => {
    const extra = { browLeft: .23, browRight: -.12, gazeX: -.1, gazeY: .06 }
    const calibration = { motion, expression: { ...expression, ...extra, points: [1, 2] } }
    const result = readCommand({ action: 'start', options: { ...camera, calibration } })
    if (result.action !== 'start') {
      throw new Error('Ожидался запуск камеры')
    }
    expect(result.options.calibration).toStrictEqual({ motion, expression: { ...expression, ...extra } })
  })

  it.each([
    { browLeft: 1.01 }, { browRight: -1.01 }, { browLeft: null }, { browRight: NaN },
    { gazeX: .03 }, { gazeY: .01 }, { gazeX: .37, gazeY: 0 }, { gazeX: 0, gazeY: -.31 },
    { gazeX: '0', gazeY: 0 }, { gazeX: 0, gazeY: Infinity },
  ])('отклоняет ненадёжную или неполную калибровку взгляда и бровей №%#', extra => {
    const calibration = { motion, expression: { ...expression, ...extra } }
    expect(() => readCommand({ action: 'start', options: { ...camera, calibration } })).toThrow(/калибровку/)
  })

  it.each([
    { motion: { ...motion, x: -0.01 }, expression },
    { motion: { ...motion, roll: Math.PI }, expression },
    { motion, expression: { ...expression, jaw: 1.01 } },
  ])('отклоняет калибровку за границами измерения №%#', calibration => {
    expect(() => readCommand({ action: 'start', options: { ...camera, calibration } })).toThrow()
  })

  it.each(['stop', 'calibrate', 'reset'])('удаляет лишние поля из %s', action => {
    expect(readCommand({ action, options: camera, code: 'unused' })).toStrictEqual({ action })
  })

  it('при смене режима нормализует настройки и не пропускает поля запуска', () => {
    const settings = { voice: { sensitivity: 200 }, character: 'unknown', source: 'camera' }
    expect(readCommand({ action: 'change', mode: 'cutout', options: camera, settings })).toEqual({
      action: 'change',
      mode: 'cutout',
      settings: { ...defaults(), voice: { threshold: -45, sensitivity: 100 } },
    })
  })

  it.each([
    ['voice', 'demo'], ['voice', 'microphone'],
    ['avatar', 'demo'], ['avatar', 'camera'],
    ['cutout', 'demo'], ['cutout', 'camera'],
  ])('разрешает запуск %s от %s', (mode, source) => {
    const options = { mode, source, label: 'Вход', extra: true }
    expect(readCommand({ action: 'start', options, code: 123 })).toEqual({
      action: 'start',
      code: '',
      options: { mode, source, label: source === 'demo' ? '' : 'Вход', settings: defaults() },
    })
  })

  it.each([
    null, {}, { action: 'unknown' }, { action: 'start' }, { action: 'change', mode: 'other' },
    { action: 'start', options: { ...camera, mode: 'voice' } },
    { action: 'start', options: { ...camera, mode: 'other', source: 'demo' } },
    { action: 'start', options: { ...camera, source: 'microphone' } },
    { action: 'start', options: { ...camera, source: 'stopped' } },
    { action: 'start', options: { ...camera, label: '  ' } },
    { action: 'start', options: { ...camera, label: 17 } },
    { action: 'start', options: { ...camera, label: 'a'.repeat(513) } },
  ])('отклоняет неверную команду №%#', input => {
    expect(() => readCommand(input)).toThrow()
  })

  it('копирует только поля калибровки и отбрасывает исходные точки', () => {
    const calibration = {
      motion: { ...motion, timestamp: 0 },
      expression: { ...expression, raw: [] },
      points: [1, 2, 3],
    }
    const options = { ...camera, label: 'a'.repeat(512), calibration, settings: { character: 'panda' } }
    const result = readCommand({ action: 'start', code: 'sample', options })
    expect(result).toStrictEqual({
      action: 'start',
      code: 'sample',
      options: {
        ...camera,
        label: options.label,
        calibration: { motion, expression },
        settings: { ...defaults(), character: 'panda' },
      },
    })
  })

  it.each([
    null, {}, { motion }, { expression },
    { motion: { ...motion, x: NaN }, expression },
    { motion: { ...motion, y: '0' }, expression },
    { motion: { ...motion, roll: Infinity }, expression },
    { motion, expression: { ...expression, jaw: null } },
    { motion, expression: { ...expression, blinkRight: undefined } },
    { motion, expression: { ...expression, smileLeft: false } },
  ])('отклоняет некорректную калибровку №%#', calibration => {
    const options = { ...camera, calibration }
    expect(() => readCommand({ action: 'start', options })).toThrow()
  })
})

describe.each([true, false])('Ротация кода, тестовый режим %s', testMode => {
  it('требует инициализации и заново выдаёт код после подтверждения', () => {
    const issued: string[] = []
    const gate = pairing(testMode, value => issued.push(value))
    expect(gate.accept('')).toBe(false)
    gate.rotate()
    expect(issued.length).toBe(1)
    for (let i = 0; i < 3; i++) {
      expect(/^\d{6}$/.test(issued[i])).toBe(true)
      expect(gate.accept(issued[i])).toBe(true)
      expect(issued.length).toBe(i + 2)
    }

    // В сообщениях об ошибке сравниваются только логические признаки.
    expect(new Set(issued).size === 1).toBe(testMode)
    if (!testMode) {
      const previous = issued.find(value => value !== issued.at(-1))!
      expect(gate.accept(previous)).toBe(false)
    }
  })

  it('сбрасывает счётчик отказов при ротации и после успешного ввода', () => {
    let active = ''
    let count = 0
    const gate = pairing(testMode, value => {
      active = value
      count++
    })
    gate.rotate()
    for (let i = 0; i < 4; i++) {
      expect(gate.accept('')).toBe(false)
    }
    expect(count).toBe(1)
    expect(gate.accept(active)).toBe(true)
    for (let round = 2; round <= 3; round++) {
      for (let i = 0; i < 4; i++) {
        expect(gate.accept('')).toBe(false)
      }
      expect(count).toBe(round)
      expect(gate.accept('')).toBe(false)
      expect(count).toBe(round + 1)
    }
  })
})
