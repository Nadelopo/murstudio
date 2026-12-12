import type { Settings } from '../core/settings'
import type { CharacterId } from '../core/characters'
import type { Metrics } from '../core/metrics'
import type { Mode } from '../core/session'
import type { Drawing } from '../scene/render'
import type { Calibration } from '../studio'
import type { Wardrobe } from '../art/model'
import type { Effect } from '../reactions/engine'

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
