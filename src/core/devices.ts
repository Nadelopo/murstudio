import type { Mode } from './session'

export type DeviceSettings = {
  camera: string
  microphone: string
  resolution: string
}

export const resolutions: string[] = ['320x240', '640x480', '1280x720', '1920x1080']
const defaultResolution = '640x480'

export function defaultDevices(): DeviceSettings {
  return { camera: '', microphone: '', resolution: defaultResolution }
}

export function validResolution(value: unknown) {
  return typeof value === 'string' && resolutions.includes(value)
    ? value
    : defaultResolution
}

type Input = Pick<MediaDeviceInfo, 'kind' | 'deviceId' | 'label' | 'groupId'>

function isAlias(input: Input) {
  return input.deviceId === 'default' || input.deviceId === 'communications'
}

export function uniqueInput(inputs: readonly Input[], source: 'camera' | 'microphone', label: string): Input | undefined {
  if (!label.trim()) return

  const kind = source === 'camera' ? 'videoinput' : 'audioinput'
  const candidates = inputs.filter(input => input.kind === kind && input.deviceId.trim())
  const physical = candidates.filter(input => !isAlias(input))
  const named = physical.filter(input => input.label === label)
  const aliases = candidates.filter(input => isAlias(input) && input.label === label)

  if (named.length > 1) return
  if (source === 'camera') {
    return named[0]
  }
  if (named.length === 1) {
    const match = named[0]
    if (aliases.some(alias => alias.groupId && alias.groupId !== match.groupId)) return

    return match
  }
  if (aliases.length !== 1) return

  // Локализованный префикс системного входа не разбираем. Сравниваем группы
  // только внутри одного списка устройств, полученного в профиле захвата.
  const alias = aliases[0]
  const group = physical.filter(input => alias.groupId && input.groupId === alias.groupId)
  if (!group.length) {
    return alias
  }
  if (group.length > 1 || !group[0].label.trim()) return
  if (physical.some(input => input !== group[0] && input.label === group[0].label)) return

  return group[0]
}

export function constraintsFor(mode: Mode, devices: DeviceSettings): MediaStreamConstraints {
  if (mode === 'voice') {
    return {
      audio: devices.microphone ? { deviceId: { exact: devices.microphone } } : true,
      video: false,
    }
  }

  // Разрешение — пожелание. Подменять выбранное устройство другим нельзя.
  const [width, height] = validResolution(devices.resolution).split('x').map(Number)
  const video: MediaTrackConstraints = {
    width: { ideal: width },
    height: { ideal: height },
    frameRate: { ideal: 30 },
  }
  if (devices.camera) {
    video.deviceId = { exact: devices.camera }
  }

  return { audio: false, video }
}
