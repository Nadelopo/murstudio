import { computed, ref, watch, type ShallowRef } from 'vue'
import { sanitize, type Settings } from '../core/settings'
import type { Mode, SessionView } from '../core/session'
import type { createStudio } from '../studio'
import { createReceiver } from './receiver'
import type { Command, LiveCommand, Packet, Readings, Report } from './protocol'

type Studio = ReturnType<typeof createStudio>

export function useOutput(settings: Settings, view: ShallowRef<SessionView>, ui: {
  readings(value: Readings): void
  label(value: string): void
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
  let events: EventSource | undefined
  let restoring = false
  let updating = false
  let changes: LiveCommand[] = []
  let nextMode: Mode | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let generation = 0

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
      Object.assign(settings, config.settings)
      restoring = false
      nextMode = undefined
    }
  }

  function connect(root: SVGSVGElement, instance: Studio) {
    if (!import.meta.env.PROD || events) return

    studio = instance
    receiver = createReceiver(root, studio.scene)
    events = new EventSource('/_mur/panel')
    events.addEventListener('status', event => report(JSON.parse(event.data)))
    events.addEventListener('clear', () => {
      if (transmitting.value) receiver.clear()
    })
    events.addEventListener('packet', event => {
      if (!transmitting.value) return

      const { frame, readings }: Packet = JSON.parse(event.data)
      if (frame.mode !== view.value.mode || frame.character !== settings.character) return

      receiver.receive(frame)
      ui.readings(readings)
    })
    events.onerror = () => {
      available.value = false
      clearQueue()
      if (transmitting.value || starting.value) {
        receiver.clear()
        error.value = 'Связь с выводом потеряна. Проверьте окно pnpm start.'
      }
    }
  }

  function disconnect() {
    clearQueue()
    if (transmitting.value) receiver.clear()
    events?.close()
    events = undefined
    available.value = false
  }

  async function send(command: Command) {
    try {
      const response = await fetch('/_mur/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Murstudio': 'panel' },
        body: JSON.stringify(command),
      })
      const data = await response.json()
      if (response.ok && !data.error) return true
      error.value = data.error || 'Команда не выполнена.'
    } catch {
      error.value = 'Нет связи с выводом. Проверьте окно pnpm start.'
    }
    return false
  }

  async function start(code: string) {
    const { source, mode } = view.value
    if (locked.value || transmitting.value || !available.value || source === 'stopped' || source === 'requesting') {
      return false
    }

    pending.value = true
    error.value = ''
    const result = await send({
      action: 'start', code,
      options: {
        source, mode, label: studio.deviceLabel, settings: sanitize(settings),
        calibration: studio.calibration,
      },
    })
    pending.value = false
    return result
  }

  async function stop() {
    clearQueue()
    pending.value = true
    const result = await send({ action: 'stop' })
    if (result && transmitting.value) end()
    pending.value = false
    return result
  }

  async function flush() {
    if (updating || !transmitting.value || !available.value) return

    updating = true
    const run = generation
    while (changes.length && run === generation) {
      const command = changes.shift()!
      if (!await send(command)) break
    }
    if (run === generation) updating = false
  }

  function change(mode: Mode = nextMode ?? view.value.mode) {
    if (!transmitting.value || restoring || !available.value) return

    nextMode = mode
    // Не копим все промежуточные положения ползунка в очереди.
    if (changes.at(-1)?.action === 'change') changes.pop()
    changes.push({ action: 'change', mode, settings: sanitize(settings) })
    if (!updating) {
      clearTimeout(timer)
      timer = setTimeout(flush, 24)
    }
  }

  function calibrate(action: 'calibrate' | 'reset') {
    changes.push({ action })
    return flush()
  }

  watch(settings, () => change(), { flush: 'sync' })
  return { connect, disconnect, available, transmitting, viewers, starting, locked, error, start, stop, change, calibrate }
}
