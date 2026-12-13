import type { Settings } from '../core/settings'
import type { FacePose } from '../core/face'
import type { CharacterId } from '../core/characters'
import type { Metrics } from '../core/metrics'
import type { Mode } from '../core/session'
import type { Drawing } from '../scene/render'
import type { Calibration } from '../studio'
import type { Wardrobe } from '../art/model'
import type { Effect } from '../reactions/engine'

export type PoseVersion = 1 | 2

// Не сериализуем исходный объект трекера, даже если на нём есть toJSON.
export function poseNumbers(pose: FacePose, version: PoseVersion): FacePose {
  const { x, y, roll, blinkLeft, blinkRight, smileLeft, smileRight, jaw } = pose
  const basic = { x, y, roll, blinkLeft, blinkRight, smileLeft, smileRight, jaw }
  if (version === 1) {
    return basic
  }

  const { browLeft = 0, browRight = 0, gazeX = 0, gazeY = 0 } = pose
  return { ...basic, browLeft, browRight, gazeX, gazeY }
}

// Фон передаёт один из двух полных наборов. Для телефона допустимый
// набор определяется отдельно в каждом прямом соединении.
export function isFacePose(input: unknown, version?: PoseVersion): input is FacePose {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return false
  }

  const pose = input as Record<string, unknown>
  const count = Object.keys(pose).length
  const extended = version === 2 || (version === undefined && count === 12)
  function within(key: string, min = 0, max = 1) {
    const value = pose[key]
    return Object.hasOwn(pose, key) && typeof value === 'number' && value >= min && value <= max
  }

  return count === (extended ? 12 : 8) &&
    within('x', -.07, .07) && within('y', -.07, .07) && within('roll', -.35, .35) &&
    within('blinkLeft') && within('blinkRight') && within('smileLeft') && within('smileRight') && within('jaw') &&
    (!extended || (within('browLeft', -1) && within('browRight', -1) && within('gazeX', -1) && within('gazeY', -1)))
}

// Фон рассчитывает пороги и фазы один раз. Подключение на середине
// эффекта не должно повторно запускать его в новой вкладке.
export type ReactionFrame = {
  speech: number
  shout: number
  effects: Effect[]
}

export type OutputConfig = {
  generation?: number
  source: 'demo' | 'camera' | 'microphone'
  mode: Mode
  settings: Settings
  label: string
}

export type Launch = OutputConfig & { calibration?: Calibration }
export type LiveCommand =
  | {
    action: 'change'
    settings: Settings
    mode: Mode
    generation?: number
  }
  | { action: 'calibrate' | 'reset' }

export type Command =
  | { action: 'start'; options: Launch; code: string }
  | { action: 'stop' }
  | LiveCommand

// На /obs нет параметров устройств, калибровки, исходного снимка и звука.
export type SceneFrame = {
  reactions?: ReactionFrame
  artRevision?: number
  generation?: number
  mode: Mode
  character: CharacterId
  drawing: Drawing
  captured: number
  masked: boolean
  mask?: string
}

export type Readings = {
  stats: Metrics
  level: number
  calibrated: boolean
  found: boolean
  frozen: boolean
}

export type Packet = { frame: SceneFrame; readings: Readings }
export type Report = { revision: string; viewers: number; config: OutputConfig | null; error: string; busy: boolean }
export type Owner = {
  start(options: Launch, wardrobe?: Wardrobe): Promise<void>
  apply(wardrobe: Wardrobe): void
  update(command: LiveCommand): void
  close(): void
}

declare global {
  interface Window {
    murOwner?: Owner
    murPublish?(packet: Packet): Promise<void>
    murFailure?(error: string): Promise<void>
  }
}
