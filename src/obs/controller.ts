import { computed, ref, watch, type ShallowRef } from 'vue'
import { emptyWardrobe, type ArtNotice } from '../art/model'
import { uniqueInput } from '../core/devices'
import { emptyMetrics } from '../core/metrics'
import { sanitize, type Settings } from '../core/settings'
import type { Mode, SessionView } from '../core/session'
import type { createStudio } from '../studio'
import { createReceiver } from './receiver'
import { listen } from './stream'
import type { Command, LiveCommand, Packet, Readings, Report } from './protocol'

type Studio = ReturnType<typeof createStudio>

export function useOutput(settings: Settings, view: ShallowRef<SessionView>, ui: {
  readings(value: Readings): void
  label(value: string): void
  appearance(value: ArtNotice): void
}) {
  const available = ref(false)
  const transmitting = ref(false)
  const viewers = ref(0)
  const starting = ref(false)
  const pending = ref(false)
  const error = ref('')
  const locked = computed(() => pending.value || starting.value)
  let studio: Studio
  let receiver: ReturnType<typeof createReceiver>
  let events: ReturnType<typeof listen> | undefined
  let access = ''
  let restoring = false
  let updating = false
  let changes: LiveCommand[] = []
  let nextMode: Mode | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let revision = ''
  let last: Report | undefined
  let actionId = 0

  function snapshot() {
    // ID принадлежат конкретному профилю и остаются в этой вкладке.
    const options = sanitize(settings)
    options.devices.camera = ''
    options.devices.microphone = ''
    return options
  }

  function resetReadings() {
    ui.readings({ stats: emptyMetrics(), level: 0, found: false, calibrated: false, frozen: false })
  }

  function clearQueue() {
    clearTimeout(timer)
    changes = []
    updating = false
    nextMode = undefined
    generation++
  }

  function end() {
    clearQueue()
    receiver.clear()
    transmitting.value = false
    const mode = view.value.mode
    studio.session.stop()
    studio.session.switchMode(mode)
  }

  function report(status: Report) {
    if (revision !== status.revision) {
      clearQueue()
      revision = status.revision
      if (transmitting.value) end()
    }
    last = status
    available.value = true
    viewers.value = status.viewers
    const wasStarting = starting.value
    starting.value = status.busy
    error.value = status.error
    const config = status.config

    if (status.busy && !wasStarting) {
      // Сервер принял код. Освобождаем устройство до открытия в другом процессе.
      studio.session.stop()
    }
    if (!config) {
      if (transmitting.value) end()
      return
    }

    if (!transmitting.value) {
      studio.session.stop()
      transmitting.value = true
    }

    ui.label(config.label)
    view.value = { mode: config.mode, source: config.source, error: '', revision: view.value.revision + 1 }
    if (!changes.length) {
      restoring = true
      Object.assign(settings, config.settings, {
        devices: { ...settings.devices, resolution: config.settings.devices.resolution },
      })
      restoring = false
      nextMode = undefined
    }
  }

  function connect(root: SVGSVGElement, instance: Studio, token: string | null = '') {
    if (!import.meta.env.PROD || (events && access === token)) return

    if (events) {
      disconnect()
      if (transmitting.value) {
        end()
      }
      starting.value = false
      last = undefined
      revision = ''
      viewers.value = 0
    }
    if (token === null) return

    studio = instance
    access = token
    receiver = createReceiver(root, studio.scene)
    events = listen('/_mur/panel', token)
    events.addEventListener('wardrobe', event => {
      const notice: ArtNotice = JSON.parse((event as MessageEvent).data)
      if (notice.revision || notice.active) {
        studio.resetDrawing()
      }
      receiver.select(settings.character)
      receiver.wardrobe(notice)
      ui.appearance(notice)
    })
    events.addEventListener('status', event => report(JSON.parse((event as MessageEvent).data)))
    events.addEventListener('clear', () => {
      if (transmitting.value) {
        receiver.clear()
        resetReadings()
      }
    })
    events.addEventListener('packet', event => {
      if (!transmitting.value) return

      const { frame, readings }: Packet = JSON.parse((event as MessageEvent).data)
      if (access && frame.generation !== last?.config?.generation) return
      if (frame.mode !== view.value.mode || frame.character !== settings.character) return

      receiver.receive(frame)
      ui.readings(readings)
    })
    events.onerror = () => {
      available.value = false
      clearQueue()
      if (transmitting.value || starting.value) {
        receiver.clear()
        resetReadings()
        error.value = 'Связь с выводом потеряна. Для остановки нажмите Ctrl+C в терминале pnpm start.'
      }
    }
  }

  function disconnect() {
    actionId++
    pending.value = false
    // Поток кадров может завершиться раньше уведомления о смене владельца.
    // Ошибка этого потока не относится к следующему подключению.
    error.value = ''
    clearQueue()
    if (transmitting.value) receiver.clear()
    events?.close()
    if (events && access) {
      receiver.select(settings.character)
      receiver.wardrobe(emptyWardrobe())
      ui.appearance(emptyWardrobe())
    }
    events = undefined
    available.value = false
  }

  async function send(command: Command, expected = revision) {
    const stream = events
    if (!stream) return false

    try {
      const response = await fetch('/_mur/command', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Murstudio': 'panel',
          'X-Murstudio-Revision': expected,
          ...(access && { 'X-Murstudio-Access': access }),
        },
        signal: AbortSignal.timeout(command.action === 'start' ? 40000 : 10000),
        body: JSON.stringify(command),
      })
      const data = await response.json()
      if (events !== stream) return false
      if (response.ok && !data.error) return true
      if (expected === revision) {
        error.value = data.error || 'Команда не выполнена.'
      }
    } catch {
      if (events === stream) {
        error.value = 'Нет связи с выводом. Проверьте окно pnpm start.'
      }
    }
    return false
  }

  async function start(code: string, token: string, requested?: 'demo') {
    if (access !== token || !events) {
      return false
    }
    // Для перехода с телефона на демо не запускаем второй аниматор в
    // предпросмотре. Готовые кадры начнут приходить после смены источника.
    const source = requested ?? view.value.source
    const mode = view.value.mode
    if (locked.value || transmitting.value || !available.value || source === 'stopped' || source === 'requesting') {
      return false
    }

    const ticket = ++actionId
    const expected = revision
    pending.value = true
    error.value = ''
    try {
      let label = ''
      if (source !== 'demo') {
        const name = studio.deviceLabel
        const inputs = await navigator.mediaDevices.enumerateDevices()
        if (ticket !== actionId || view.value.source !== source || studio.deviceLabel !== name ||
          expected !== revision || !available.value) return false

        const device = uniqueInput(inputs, source, name)
        if (!device) {
          error.value = 'Не удалось однозначно определить устройство. Проверьте подключение и совпадающие имена.'
          return false
        }
        label = device.label
      }
      return await send({
        action: 'start', code,
        options: { source, mode, label, settings: snapshot(), calibration: studio.calibration },
      }, expected)
    } catch {
      if (ticket === actionId) {
        error.value = 'Не удалось проверить устройство. Убедитесь, что браузер видит его в списке.'
      }
      return false
    } finally {
      if (ticket === actionId) pending.value = false
    }
  }

  async function stop() {
    const ticket = ++actionId
    clearQueue()
    pending.value = true
    const run = revision
    const result = await send({ action: 'stop' })
    if (result && transmitting.value && revision === run) end()
    if (ticket === actionId) pending.value = false
    return result
  }

  async function flush() {
    if (updating || !transmitting.value || !available.value) return

    updating = true
    const run = generation
    while (changes.length && run === generation) {
      const command = changes.shift()!
      if (!await send(command)) {
        if (run === generation) {
          const message = error.value
          clearQueue()
          if (last && available.value) report(last)
          error.value = message
        }
        break
      }
    }
    if (run === generation) updating = false
  }

  function change(mode: Mode = nextMode ?? view.value.mode) {
    if (!transmitting.value || restoring || !available.value) return

    nextMode = mode
    // Не копим все промежуточные положения ползунка в очереди.
    if (changes.at(-1)?.action === 'change') changes.pop()
    changes.push({ action: 'change', mode, settings: snapshot() })
    if (!updating) {
      clearTimeout(timer)
      timer = setTimeout(flush, 24)
    }
  }

  function calibrate(action: 'calibrate' | 'reset') {
    changes.push({ action })
    return flush()
  }

  watch(() => [settings.voice, settings.face, settings.eyes, settings.mouth, settings.devices],
    () => change(), { deep: true, flush: 'sync' })
  watch(() => settings.character, () => {
    if (transmitting.value) {
      receiver.select(settings.character)
    }
    // У приватной сцены смену пресета и фона подтверждает одна команда галереи.
    if (!access) {
      change()
    }
  }, { flush: 'sync' })
  return { connect, disconnect, available, transmitting, viewers, starting, locked, error, start, stop, change, calibrate }
}
