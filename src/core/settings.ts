import { isCharacter, type CharacterId } from './characters'
import { defaultDevices, validResolution, type DeviceSettings } from './devices'
import type { FaceSettings } from './face'
import type { VoiceSettings } from './voice'

export type MaskSettings = {
  size: number
  x: number
  y: number
}

export type Settings = {
  devices: DeviceSettings
  character: CharacterId
  voice: VoiceSettings
  face: FaceSettings
  eyes: MaskSettings
  mouth: MaskSettings
}

const key = 'murstudio.settings.v1'

export function defaults(): Settings {
  return {
    devices: defaultDevices(),
    character: 'cat',
    voice: { threshold: -45, sensitivity: 65 },
    face: { mirror: true, smoothing: 35 },
    eyes: { size: 100, x: 0, y: 0 },
    mouth: { size: 100, x: 0, y: 0 },
  }
}

function bounded(value: unknown, min: number, max: number, fallback: number) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }

  return Math.round(Math.min(max, Math.max(min, value)))
}

function fields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }

  return value as Record<string, unknown>
}

function parseMask(value: unknown): MaskSettings {
  const mask = fields(value)
  return {
    size: bounded(mask.size, 70, 130, 100),
    x: bounded(mask.x, -30, 30, 0),
    y: bounded(mask.y, -30, 30, 0),
  }
}

export function sanitize(value: unknown): Settings {
  const fallback = defaults()
  const values = fields(value)
  const devices = fields(values.devices)
  const voice = fields(values.voice)
  const face = fields(values.face)

  return {
    devices: {
      camera: typeof devices.camera === 'string' ? devices.camera : fallback.devices.camera,
      microphone: typeof devices.microphone === 'string' ? devices.microphone : fallback.devices.microphone,
      resolution: validResolution(devices.resolution),
    },
    character: isCharacter(values.character) ? values.character : fallback.character,
    voice: {
      threshold: bounded(voice.threshold, -75, -10, fallback.voice.threshold),
      sensitivity: bounded(voice.sensitivity, 1, 100, fallback.voice.sensitivity),
    },
    face: {
      mirror: typeof face.mirror === 'boolean' ? face.mirror : fallback.face.mirror,
      smoothing: bounded(face.smoothing, 0, 100, fallback.face.smoothing),
    },
    eyes: parseMask(values.eyes),
    mouth: parseMask(values.mouth),
  }
}

export function readSettings(): Settings {
  try {
    return sanitize(JSON.parse(localStorage.getItem(key) ?? 'null'))
  } catch {
    return defaults()
  }
}

export function writeSettings(settings: Settings) {
  try {
    localStorage.setItem(key, JSON.stringify(sanitize(settings)))
  } catch {
    // Запрет хранилища не должен останавливать захват и анимацию.
  }
}
