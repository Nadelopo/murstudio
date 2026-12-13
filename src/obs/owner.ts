import { emptyMetrics } from '../core/metrics'
import { uniqueInput } from '../core/devices'
import { sanitize } from '../core/settings'
import { cat, dress, wear } from '../scene/character'
import type { ArtNotice } from '../art/model'
import { needsExtendedPose } from '../svg-face/bindings'
import { createStudio } from '../studio'
import { poseNumbers, type Owner, type PoseVersion, type Readings, type SceneFrame } from './protocol'

// Идентификаторы устройств разных профилей Chromium не совпадают.
// После разрешения ищем точное совпадение имени. Молчаливая замена запрещена.
async function resolveDevice(kind: 'camera' | 'microphone', label: string) {
  const inputs = await navigator.mediaDevices.enumerateDevices()
  const match = uniqueInput(inputs, kind, label)
  if (!match) {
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
  const context = scaled.getContext('2d')!
  const readings: Readings = { level: 0, stats: emptyMetrics(), frozen: false, found: false, calibrated: false }
  const settings = sanitize(null)
  let active = false
  let generation = 0
  let artRevision = 0
  let version: PoseVersion = 1
  let custom = false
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
    frame(drawing, time, reactions, hasImage) {
      if (!active || sending || !window.murPublish) return

      const { mode } = studio.session.view
      const masked = mode === 'cutout' && time !== null && hasImage
      if (time === null || time !== lastTime) {
        captured = time === null ? Date.now() : Date.now() - Math.round(Math.max(0, performance.now() - time))
        lastTime = time
      }
      const frame: SceneFrame = {
        mode, reactions, character: settings.character, masked, captured, generation, artRevision,
        drawing: { time: drawing.time, shake: drawing.shake, pose: poseNumbers(drawing.pose, version) },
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

  function apply(wardrobe?: ArtNotice) {
    studio.resetDrawing()
    if (wardrobe?.preset) {
      settings.character = wardrobe.preset
    }
    maskTime = -1
    lastTime = null
    artRevision = wardrobe?.revision ?? 0
    version = wardrobe && needsExtendedPose(wardrobe) ? 2 : 1
    custom = !!wardrobe?.active
    studio.scene.reactions.configure(wardrobe?.presetRules)
    if (wardrobe?.active && wardrobe.character) {
      wear(root, wardrobe.character)
    } else {
      dress(root, settings.character)
    }
    scaled.width = layer.width / 2
    scaled.height = layer.height / 2
  }

  return {
    apply,
    async start(options, wardrobe) {
      generation = options.generation ?? 0
      Object.assign(settings, sanitize(options.settings))
      apply(wardrobe)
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

        generation = command.generation ?? generation
        const previous = settings.character
        Object.assign(settings, sanitize(command.settings))
        if (!custom) {
          if (previous !== settings.character) {
            studio.resetDrawing()
            maskTime = -1
            lastTime = null
          }
          dress(root, settings.character)
        }
        studio.session.switchMode(command.mode)
      }
    },
    close() {
      active = false
      studio.dispose()
    },
  }
}
