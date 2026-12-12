import { emptyMetrics } from '../core/metrics'
import { sanitize } from '../core/settings'
import { cat } from '../scene/character'
import { createStudio } from '../studio'
import type { Owner, Readings, SceneFrame } from './protocol'

// Идентификаторы устройств разных профилей Chromium не совпадают.
// После разрешения ищем точное совпадение имени. Молчаливая замена запрещена.
async function resolveDevice(kind: 'camera' | 'microphone', label: string) {
  const inputs = await navigator.mediaDevices.enumerateDevices()
  const matches = inputs.filter(d => d.kind === (kind === 'camera' ? 'videoinput' : 'audioinput') &&
    d.label === label && d.deviceId && d.deviceId !== 'communications')
  const physical = matches.filter(device => device.deviceId !== 'default')
  const match = physical.length === 1 ? physical[0] : matches.length === 1 ? matches[0] : undefined
  if (!label || !match) {
    throw new Error('Не удалось однозначно определить устройство. Выберите его по имени в панели.')
  }

  return match.deviceId
}

export function createOwner(): Owner {
  const host = document.createElement('div')
  host.innerHTML = cat
  const root = host.querySelector('svg')!
  const layer = root.querySelector('canvas')!
  const scaled = document.createElement('canvas')
  scaled.width = 600
  scaled.height = 440
  const context = scaled.getContext('2d')!
  const readings: Readings = { level: 0, stats: emptyMetrics(), frozen: false, found: false, calibrated: false }
  const settings = sanitize(null)
  let active = false
  let sending = false
  let maskTime = -1
  let captured = 0
  let lastTime: number | null = null

  const studio = createStudio(root, settings, {
    level(level) { readings.level = level },
    tracking(found) { readings.found = found },
    frozen(frozen) { readings.frozen = frozen },
    metrics(stats) { readings.stats = stats },
    calibrated(calibrated) { readings.calibrated = calibrated },
    demoError() { window.murFailure?.('Не удалось загрузить демонстрационные кадры.') },
    status(view) {
      maskTime = -1
      if (active && view.source === 'stopped') {
        window.murFailure?.(view.error || 'Фоновый захват остановлен.')
      }
    },
    frame(drawing, time) {
      if (!active || sending || !window.murPublish) return

      const { mode } = studio.session.view
      const masked = mode === 'cutout' && time !== null
      if (time === null || time !== lastTime) {
        captured = time === null ? Date.now() : Date.now() - Math.round(Math.max(0, performance.now() - time))
        lastTime = time
      }
      const frame: SceneFrame = {
        mode, drawing, character: settings.character, masked, captured,
      }
      if (masked && time !== maskTime) {
        // Здесь доступен только прозрачный слой с уже вырезанными глазами и ртом.
        context.clearRect(0, 0, scaled.width, scaled.height)
        context.drawImage(layer, 0, 0, scaled.width, scaled.height)
        frame.mask = scaled.toDataURL('image/webp', .94)
        context.clearRect(0, 0, scaled.width, scaled.height)
        maskTime = time!
      }

      sending = true
      window.murPublish({ frame, readings })
        .catch(() => studio.dispose())
        .finally(() => { sending = false })
    },
  })

  return {
    async start(options) {
      Object.assign(settings, sanitize(options.settings))
      studio.session.switchMode(options.mode)
      if (options.source !== 'demo') {
        studio.session.stop()
        const device = await resolveDevice(options.source, options.label)
        await studio.session.start({ ...settings.devices, [options.source]: device })
        if (studio.session.view.source !== options.source) {
          throw new Error(studio.session.view.error || 'Не удалось открыть выбранное устройство.')
        }
      }

      if (options.calibration) studio.calibrate(options.calibration)
      active = true
    },
    update(command) {
      if (command.action === 'calibrate') studio.calibrate()
      else if (command.action === 'reset') studio.resetCalibration()
      else if (command.action === 'change') {
        const source = studio.session.view.source
        if (source !== 'demo' && (source === 'microphone') !== (command.mode === 'voice')) return

        Object.assign(settings, sanitize(command.settings))
        studio.session.switchMode(command.mode)
      }
    },
    close() {
      active = false
      studio.dispose()
    },
  }
}
