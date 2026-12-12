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
