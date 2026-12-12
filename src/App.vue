<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { MonitorPlay, ShieldCheck } from '@lucide/vue'
import { createStudio } from './studio'
import { defaults, readSettings, writeSettings } from './core/settings'
import type { Mode, SessionView } from './core/session'
import ModeSwitch from './components/ModeSwitch.vue'
import InputSource from './components/InputSource.vue'
import ModeSettings from './components/ModeSettings.vue'
import CharacterPicker from './components/CharacterPicker.vue'
import SceneStats from './components/SceneStats.vue'
import { emptyMetrics } from './core/metrics'
import { cat, dress } from './scene/character'
import { createDeviceList } from './media/devices'
import type { DeviceSettings } from './core/devices'
import ObsOutput from './components/ObsOutput.vue'
import { useOutput } from './obs/controller'
import './style.css'

const stage = useTemplateRef('stage')
const output = useTemplateRef('output')
const view = shallowRef<SessionView>({ mode: 'voice', source: 'demo', revision: 0, error: '' })
const settings = reactive(readSettings())
const obs = ref(false)
const level = ref(0)
const found = ref(false)
const calibrated = ref(false)
const demoError = ref('')
const stats = shallowRef(emptyMetrics())
const frozen = ref(false)
const devices = shallowRef<MediaDeviceInfo[]>([])
const deviceError = ref('')
const activeLabel = ref('')
const control = useOutput(settings, view, {
  label(value) { activeLabel.value = value },
  readings(values) {
    stats.value = values.stats
    found.value = values.found
    calibrated.value = values.calibrated
    frozen.value = values.frozen
    level.value = values.level
  },
})
const { available, transmitting, viewers, starting, locked, error: outputError } = control
const disconnected = computed(() => !available.value && (transmitting.value || starting.value))
let list: ReturnType<typeof createDeviceList>
let root: SVGSVGElement
let studio: ReturnType<typeof createStudio>

const labels = {
  demo: 'Демо',
  stopped: 'Остановлено',
  microphone: 'Микрофон',
  camera: 'Камера',
  requesting: 'Подключение…',
}
const status = computed(() => {
  if (disconnected.value) return 'Нет связи'
  if (starting.value) return 'Подключение OBS…'
  if (frozen.value) return 'Кадр завис'

  if (view.value.source === 'camera' && !found.value) {
    return 'Лицо не видно'
  }

  return labels[view.value.source]
})

async function selectMode(mode: Mode) {
  if (locked.value || mode === view.value.mode) return

  if (!transmitting.value) outputError.value = ''
  if (transmitting.value) {
    const { source } = view.value
    if (source === 'demo' || (source === 'camera' && mode !== 'voice')) {
      control.change(mode)
      return
    }

    if (!await control.stop()) return
  }
  studio.session.switchMode(mode)
}

async function toggle() {
  if (locked.value) return

  if (!transmitting.value) outputError.value = ''
  const { source } = view.value
  if (transmitting.value && !await control.stop()) return

  if (source === 'demo' || source === 'stopped') {
    return studio.session.start(settings.devices)
  }

  studio.session.stop()
}

async function demo() {
  if (locked.value) return

  if (!transmitting.value) outputError.value = ''
  const isDemo = view.value.source === 'demo'
  if (transmitting.value && !await control.stop()) return

  if (isDemo) studio.session.stop()
  else studio.session.demo()
}

async function startOutput(code: string) {
  if (await control.start(code)) output.value?.close()
}

async function stopOutput() {
  if (await control.stop()) output.value?.close()
}

function calibrate() {
  if (transmitting.value) control.calibrate('calibrate')
  else studio.calibrate()
}

function selectDevice(key: keyof DeviceSettings, value: string) {
  if (locked.value || transmitting.value || settings.devices[key] === value) return

  outputError.value = ''
  settings.devices[key] = value
  const { source } = view.value
  if (source === 'camera' || source === 'microphone') {
    studio.session.stop()
    return studio.session.start(settings.devices)
  }
}

function greenScreen() {
  output.value?.close()
  obs.value = true
}

function reset() {
  const values = defaults()
  if (view.value.mode === 'voice') {
    settings.voice = values.voice
    return
  }

  settings.face = values.face
  if (transmitting.value) control.calibrate('reset')
  else studio.resetCalibration()
  if (view.value.mode === 'cutout') {
    settings.eyes = values.eyes
    settings.mouth = values.mouth
  }
}

function onKey(event: KeyboardEvent) {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return
  if (document.querySelector('dialog[open]')) return

  if (event.code === 'KeyF' || event.key.toLowerCase() === 'f') {
    event.preventDefault()
    obs.value = !obs.value
  } else if (event.key === 'Escape') {
    obs.value = false
  }
}

function connect() {
  control.connect(root, studio)
}

function release() {
  control.disconnect()
  studio.dispose()
}

watch(settings, writeSettings)
watch(() => settings.character, id => dress(root, id), { flush: 'sync' })
onMounted(() => {
  root = stage.value!.querySelector('svg')!
  dress(root, settings.character)
  list = createDeviceList((inputs, error) => {
    devices.value = inputs
    deviceError.value = error
  })
  list.refresh()
  studio = createStudio(root, settings, {
    status(state) {
      demoError.value = ''
      view.value = state
      if (state.source === 'camera' || state.source === 'microphone') {
        activeLabel.value = studio.deviceLabel
        list.refresh()
      } else {
        activeLabel.value = ''
      }
    },
    metrics(value) { stats.value = value },
    frozen(value) { frozen.value = value },
    level(value) { level.value = value },
    tracking(value) { found.value = value },
    calibrated(value) { calibrated.value = value },
    demoError() { demoError.value = 'Не удалось загрузить кадры демо. Обновите страницу.' },
  })
  connect()
  window.addEventListener('pageshow', connect)
  window.addEventListener('keydown', onKey)
  window.addEventListener('pagehide', release)
})

onBeforeUnmount(() => {
  list.dispose()
  window.removeEventListener('pageshow', connect)
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('pagehide', release)
  release()
})
</script>

<template>
  <main class="studio" :data-mode="view.mode" :data-source="view.source" :data-obs="obs"
    :data-frozen="frozen" :data-streaming="transmitting">
    <header v-show="!obs">
      <h1><img src="/mark.svg" alt="" />Мурстудия</h1>
      <ModeSwitch :mode="view.mode" @select="selectMode" />
      <button class="obs-button" aria-label="Вывод в OBS" aria-haspopup="dialog" title="Настроить вывод в OBS" @click="output?.showModal()">
        <MonitorPlay aria-hidden="true" />
        {{ disconnected ? 'Нет связи' : transmitting ? 'OBS включён' : 'Вывод в OBS' }}
      </button>
    </header>

    <section class="stage" aria-label="Предпросмотр" @dblclick="obs = false">
      <div v-if="!obs" class="viewfinder" aria-hidden="true">
        <i></i><i></i><i></i><i></i>
      </div>
      <div v-if="!obs" class="status" role="status"><span></span>{{ status }}</div>
      <CharacterPicker v-if="!obs" v-model="settings.character" />
      <SceneStats v-if="!obs && (view.source === 'demo' || view.source === 'microphone' || view.source === 'camera')"
        :stats="stats" :camera="view.source === 'camera'" />
      <!-- Разметка импортирована из локального SVG и не содержит пользовательского ввода. -->
      <div ref="stage" class="character" v-html="cat"></div>
    </section>

    <aside v-show="!obs" aria-label="Управление">
      <InputSource
        :view="view"
        :error="view.error || demoError || outputError"
        :devices="devices"
        :selection="settings.devices"
        :list-error="deviceError"
        :active-label="activeLabel"
        :locked="locked"
        :transmitting="transmitting"
        @demo="demo"
        @toggle="toggle"
        @refresh="list.refresh()"
        @select="selectDevice"
      />
      <ModeSettings
        :model-value="settings"
        :mode="view.mode"
        :level="level"
        :found="found"
        :calibrated="calibrated"
        @calibrate="calibrate"
        @reset="reset"
      />
      <p class="privacy"><ShieldCheck aria-hidden="true" />Обработка только на устройстве</p>
    </aside>
    <ObsOutput ref="output" :source="view.source" :label="activeLabel"
      :available="available" :active="transmitting" :viewers="viewers"
      :busy="locked" :starting="starting" :error="outputError"
      @start="startOutput" @stop="stopOutput" @green="greenScreen" />
  </main>
</template>
