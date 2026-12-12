import { afterEach, expect, it, vi } from 'vitest'
import { defaults, readSettings, sanitize, writeSettings } from '../../src/core/settings'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('сохраняет только разрешённые настройки и отделяет их от активного захвата', () => {
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    setItem: (key: string, value: string) => data.set(key, value),
    getItem: (key: string) => data.get(key),
  })
  const prefs = defaults()
  prefs.character = 'panda'
  prefs.devices = { camera: 'cam#2', microphone: 'mic#1', resolution: '1280x720' }
  prefs.eyes.size = 82
  prefs.mouth.y = 5
  prefs.face.mirror = false
  prefs.voice.sensitivity = 83

  const unsafe = { ...prefs, source: 'camera', mode: 'cutout', picture: 'raw' }
  writeSettings(unsafe)
  expect([...data.values()]).toEqual([JSON.stringify(prefs)])
  expect(readSettings()).toEqual(prefs)
  expect(defaults().eyes.size).toBe(100)
})

it('ограничивает размер масок, смещения и диапазон аудио после чтения', () => {
  vi.stubGlobal('localStorage', {
    getItem: () => JSON.stringify({
      eyes: { x: 80, y: -70, size: 221 },
      mouth: { x: true, size: -4 },
      face: { mirror: '0' },
      voice: { threshold: 1, sensitivity: -100 },
    }),
  })

  expect(readSettings()).toEqual({
    devices: { camera: '', microphone: '', resolution: '640x480' },
    character: 'cat',
    eyes: { x: 30, y: -30, size: 130 },
    mouth: { x: 0, y: 0, size: 70 },
    face: defaults().face,
    voice: { threshold: -10, sensitivity: 1 },
  })
})

it('проверяет персонажа и настройки устройств в произвольном JSON', () => {
  const value = {
    devices: { camera: ['cam'], microphone: 12, resolution: '123x456', labels: ['secret'] },
    character: '__proto__',
    source: 'camera',
  }
  expect(sanitize(value)).toEqual(defaults())
  expect(sanitize(null)).toEqual(defaults())
  expect(sanitize([{ character: 'cat' }])).toEqual(defaults())
  expect(sanitize({ devices: { camera: 'offline' } }).devices)
    .toEqual({ camera: 'offline', microphone: '', resolution: '640x480' })
})

it('сохраняет работоспособность при битом JSON и запрете чтения или записи', () => {
  vi.stubGlobal('localStorage', { getItem: () => '{no' })
  expect(readSettings()).toEqual(defaults())
  vi.stubGlobal('localStorage', {
    getItem: () => { throw new Error('denied') },
    setItem: () => { throw new Error('quota') },
  })
  expect(readSettings()).toEqual(defaults())
  expect(() => writeSettings(defaults())).not.toThrow()
})
