import { resolutions } from '../../src/core/devices'
import type { FaceSettings } from '../../src/core/face'
import type { MaskSettings } from '../../src/core/settings'
import type { FragmentLayout } from '../../src/scene/cutout'
import { idPattern } from './protocol'

// Только прямой канал уже проверенной пары. Этот протокол не участвует
// в серверной сигнализации. У OBS нет команд управления камерой.
export type PhoneSettings = FragmentLayout & FaceSettings
export type CameraChoice = 'front' | 'back' | 'unknown'
export type CameraState = 'off' | 'loading' | 'error' | 'searching' | 'frozen' | 'tracking'
export type CameraReport = {
  state: CameraState
  calibrated: boolean
  allowed: boolean
  unsupported: boolean
  choices: CameraChoice[]
  selected: number
  resolution: string
  width: number
  height: number
  capture: number
  devices: number
}

export type CameraCommand =
  | { kind: 'configure'; value: PhoneSettings }
  | { kind: 'calibrate' | 'reset' | 'stopCamera' | 'winkTest'; capture: number }
  | { kind: 'device'; capture: number; devices: number; index: number; resolution: string }

type Message = CameraCommand
  | { kind: 'camera'; value: CameraReport }
  | { kind: 'layout'; value: FragmentLayout }
  | { kind: 'hideFace' }

function record(value: unknown, keys: string): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const fields = keys.split(' ')
  return Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key))
}

function integer(value: unknown, min: number, max: number) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}

function resolution(value: unknown): value is string {
  return typeof value === 'string' && resolutions.includes(value)
}

function mask(value: unknown): value is MaskSettings {
  return record(value, 'size x y') && integer(value.size, 70, 130) &&
    integer(value.x, -30, 30) && integer(value.y, -30, 30)
}

export function isLayout(value: unknown): value is FragmentLayout {
  return record(value, 'eyes mouth') && mask(value.eyes) && mask(value.mouth)
}

function choice(value: unknown): value is CameraChoice {
  return value === 'front' || value === 'back' || value === 'unknown'
}

function report(value: unknown): value is CameraReport {
  return record(value, 'state calibrated allowed unsupported choices selected resolution width height capture devices') &&
    typeof value.state === 'string' && ['off', 'loading', 'error', 'searching', 'frozen', 'tracking'].includes(value.state) &&
    typeof value.calibrated === 'boolean' && typeof value.allowed === 'boolean' &&
    typeof value.unsupported === 'boolean' && Array.isArray(value.choices) && value.choices.length <= 16 &&
    value.choices.every(choice) && integer(value.selected, -1, value.choices.length - 1) &&
    resolution(value.resolution) && integer(value.width, 0, 16384) && integer(value.height, 0, 16384) &&
    integer(value.capture, 0, Number.MAX_SAFE_INTEGER) && integer(value.devices, 0, Number.MAX_SAFE_INTEGER)
}

function valid(value: unknown): value is Message {
  if (record(value, 'kind')) return value.kind === 'hideFace'
  if (record(value, 'kind value')) {
    const data = value.value
    switch (value.kind) {
      case 'camera':
        return report(data)
      case 'layout':
        return isLayout(data)
      case 'configure':
        return record(data, 'mirror smoothing eyes mouth') && typeof data.mirror === 'boolean' &&
          integer(data.smoothing, 0, 100) && mask(data.eyes) && mask(data.mouth)
    }
  }
  if (record(value, 'kind capture')) {
    return integer(value.capture, 0, Number.MAX_SAFE_INTEGER) && (value.kind === 'calibrate' ||
      value.kind === 'reset' || value.kind === 'stopCamera' || value.kind === 'winkTest')
  }
  return record(value, 'kind capture devices index resolution') && value.kind === 'device' &&
    integer(value.capture, 1, Number.MAX_SAFE_INTEGER) && integer(value.devices, 0, Number.MAX_SAFE_INTEGER) &&
    integer(value.index, -1, 15) && resolution(value.resolution)
}

export function cameraMessage(session: string, generation: number, message: Message) {
  if (!idPattern.test(session) || !integer(generation, 1, Number.MAX_SAFE_INTEGER) || !valid(message)) return null
  return JSON.stringify({ v: 1, session, generation, control: message })
}

export function readCameraMessage(raw: string, session: string, generation: number): Message | undefined {
  if (typeof raw !== 'string' || raw.length > 1024 || !idPattern.test(session) ||
      !integer(generation, 1, Number.MAX_SAFE_INTEGER)) return

  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return
  }
  if (record(value, 'v session generation control') && value.v === 1 && value.session === session &&
      value.generation === generation && valid(value.control)) return value.control
}
