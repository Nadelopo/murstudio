import type { Settings } from '../core/settings'
import type { CharacterId } from '../core/characters'
import type { Metrics } from '../core/metrics'
import type { Mode } from '../core/session'
import type { Drawing } from '../scene/render'
import type { Calibration } from '../studio'

export type OutputConfig = {
  source: 'demo' | 'camera' | 'microphone'
  mode: Mode
  settings: Settings
  label: string
}

export type Launch = OutputConfig & { calibration?: Calibration }
export type LiveCommand =
  | { action: 'change'; settings: Settings; mode: Mode }
  | { action: 'calibrate' | 'reset' }

export type Command =
  | { action: 'start'; options: Launch; code: string }
  | { action: 'stop' }
  | LiveCommand

// На /obs нет параметров устройств, калибровки, исходного снимка и звука.
export type SceneFrame = {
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
  start(options: Launch): Promise<void>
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
