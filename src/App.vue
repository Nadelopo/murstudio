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
import { useOwner } from '../web/client/owner'
import Panel from '../web/client/Panel.vue'
import Decisions from '../web/client/Decisions.vue'
import { usePhoneAddress } from './phone'
import { emptyWardrobe, type ArtGrant, type ArtNotice } from './art/model'
import { needsExtendedPose } from './svg-face/bindings'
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
const legacy = ref(preference('mur.legacy'))
const migrate = ref(false)
const { origin, problem, checking, check, hosted } = usePhoneAddress()
const prepared = ref<'avatar' | 'cutout'>()
const phoneMode = computed(() => prepared.value ?? view.value.mode)
const owner = useOwner(() => !legacy.value, () => origin.value, () => phoneMode.value === 'cutout',
  { settings, scene: () => studio.scene })
const { scene, state, access, waiting } = owner
const wardrobe = shallowRef<ArtNotice>(emptyWardrobe())
const phoneTab = ref(false)
const outputOpen = ref(false)
const stopping = ref(false)
const fromPhone = computed(() => owner.active.value?.source === 'phone')
const needsAvatar = computed(() => phoneMode.value === 'voice')
const phoneReady = computed(() => !!origin.value && !needsAvatar.value)
const presentationMode = computed(() => {
  const active = owner.active.value
  if (active?.source === 'phone') return active.mode
  return phoneTab.value ? phoneMode.value : view.value.mode
})
const token = computed(() => legacy.value || (!scene.value && !waiting.value) ? '' : access.value || null)
const uncertain = ref(false)
const repeatSource = ref<SessionView['source']>('stopped')
const repeatLabel = computed(() => repeatSource.value === 'demo' ? 'Повторить запуск демо' : 'Повторить выбор устройства')
const control = useOutput(settings, view, {
  appearance(value) {
    const previous = wardrobe.value
    wardrobe.value = value
    if (previous.revision !== value.revision || previous.active !== value.active) {
      owner.resetPlayback(needsExtendedPose(value))
    }
  },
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
const disconnected = computed(() => uncertain.value || (!available.value && (transmitting.value || starting.value)))
let list: ReturnType<typeof createDeviceList>
let root: SVGSVGElement
let studio: ReturnType<typeof createStudio>

function preference(key: string, value?: boolean) {
  try {
    if (value !== undefined) {
      localStorage.setItem(key, String(value))
    }
    return localStorage.getItem(key) === 'true'
  } catch {
    return false
  }
}

function prepareScene(forDraft = false) {
  if (state.value || waiting.value) return

  owner.character.value = settings.character
  if (forDraft) {
    owner.openForDraft()
  } else {
    owner.open()
  }
}

async function authorizeArt(binding?: ArtGrant) {
  if (binding && (!available.value || !state.value || access.value !== binding.token ||
      wardrobe.value.revision !== binding.expected)) {
    throw new Error('Сеанс управления или рисунок изменился. Откройте настройки заново.')
  }
  if (owner.error.value && !state.value && !waiting.value) {
    throw new Error('Возобновите управление в диалоге «Вывод в OBS».')
  }
  if (legacy.value || (!scene.value && transmitting.value)) {
    throw new Error('В диалоге «Вывод в OBS» перейдите на приватную ссылку, чтобы сохранить свой рисунок.')
  }
  if (locked.value) {
    throw new Error('Дождитесь переключения источника и повторите действие.')
  }
  prepareScene(true)
  if (!access.value || !available.value || !state.value) {
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: string) => {
        clearTimeout(timer)
        stop()
        if (error) {
          reject(new Error(error))
        } else {
          resolve()
        }
      }
      const timer = setTimeout(() => finish('Нет ответа от студии. Проверьте pnpm start.'), 10000)
      const stop = watch([access, available, state, owner.error], ([key, ready, joined, error]) => {
        if (key && ready && joined) {
          finish()
        } else if (error) {
          finish(error)
        }
      })
    })
  }
  return { token: access.value, expected: wardrobe.value.revision }
}

function phonePanel(open: boolean) {
  if (locked.value) return

  phoneTab.value = open
  if (!open) {
    prepared.value = undefined
    if (owner.inviting.value || owner.seconds.value || state.value?.pendingPhone) {
      owner.send({ type: 'revoke', role: 'phone' })
    }
    return
  }
  if (legacy.value || (!scene.value && transmitting.value)) {
    legacy.value = true
    return
  }

  if (owner.active.value?.source === 'phone') {
    studio.session.switchMode(owner.active.value.mode)
  }
  prepareScene()
}

function prepare(mode: 'avatar' | 'cutout') {
  prepared.value = mode
  if (!transmitting.value && view.value.source === 'demo') {
    studio.session.switchMode(mode)
  }
}

function changeAccess(open: boolean) {
  if (locked.value || transmitting.value || owner.active.value?.source === 'phone') return

  legacy.value = open
  preference('mur.legacy', open)
  migrate.value = false
  if (open) {
    owner.close()
  } else {
    prepareScene()
  }
}

function openOutput() {
  if (!scene.value && transmitting.value) {
    legacy.value = true
  }
  if (!legacy.value) {
    migrate.value = !scene.value && viewers.value > 0 && !preference('mur.migrated')
    if (migrate.value) {
      preference('mur.migrated', true)
    }
    prepareScene()
  }
  output.value?.showModal()
}

const labels = {
  demo: 'Демо',
  stopped: 'Остановлено',
  microphone: 'Микрофон',
  camera: 'Камера',
  requesting: 'Подключение…',
}
const status = computed(() => {
  if (disconnected.value) return 'Нет связи'
  if (fromPhone.value) {
    if (owner.tiles.value) return 'Живое лицо'
    if (owner.motion.value) return 'Мимика с телефона'
    if (!owner.previewReady.value && (state.value?.failed || state.value?.resumable)) return 'Нет связи'
    const report = owner.camera.value
    if (report?.state === 'searching') return 'Лицо не видно'
    if (report?.state === 'loading') return 'Загрузка камеры…'
    if (report?.state === 'frozen') return 'Кадр завис'
    return 'Телефон'
  }
  if (starting.value) return 'Подключение OBS…'
  if (frozen.value) return 'Кадр завис'

  if (view.value.source === 'camera' && !found.value) {
    return 'Лицо не видно'
  }

  return labels[view.value.source]
})

async function selectMode(mode: Mode) {
  if (locked.value) return

  // Вкладка «Компьютер» позволяет подготовить замену. До запуска нового
  // устройства переключатель режима управляет текущим источником в эфире.
  if ((phoneTab.value || fromPhone.value) && mode !== 'voice') {
    if (fromPhone.value) {
      owner.send({ type: 'phoneMode', mode })
    } else {
      prepare(mode)
    }
    return
  }
  if (fromPhone.value && mode === 'voice' && !await control.stop()) return
  if (phoneTab.value) {
    phonePanel(false)
  }
  if (mode === view.value.mode) return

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
  if (fromPhone.value && !await control.stop()) return
  if (transmitting.value && !await control.stop()) return

  if (source === 'demo' || source === 'stopped') {
    return studio.session.start(settings.devices)
  }

  studio.session.stop()
}

async function demo() {
  if (locked.value) return

  if (fromPhone.value) {
    if (!access.value || !available.value) return

    repeatSource.value = 'demo'
    if (await control.start('', access.value, 'demo') || !fromPhone.value) {
      phoneTab.value = false
    }
    return
  }
  if (phoneTab.value) {
    phonePanel(false)
    if (view.value.source === 'demo') return
  }

  if (!transmitting.value) outputError.value = ''
  const isDemo = view.value.source === 'demo'
  if (transmitting.value && !await control.stop()) return

  if (isDemo) studio.session.stop()
  else studio.session.demo()
}

async function startOutput(code: string) {
  if (!legacy.value && (!access.value || !state.value || owner.active.value?.source === 'phone')) return

  repeatSource.value = view.value.source
  if (await control.start(code, legacy.value ? '' : access.value) && !owner.storageError.value) {
    output.value?.close()
  }
}

function retryOutput() {
  if (locked.value) return

  outputError.value = ''
  if (repeatSource.value === 'demo') {
    studio.session.demo()
    startOutput('')
  } else {
    output.value?.close()
    document.querySelector<HTMLButtonElement>('.source .device-toggle')?.focus()
  }
}

async function stopOutput() {
  if (stopping.value) return

  stopping.value = true
  try {
    if (await control.stop()) {
      output.value?.close()
    }
  } finally {
    stopping.value = false
  }
}

function calibrate() {
  if (fromPhone.value) return owner.operate('calibrate')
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
  if (presentationMode.value === 'voice') {
    settings.voice = values.voice
    return
  }

  settings.face = values.face
  if (fromPhone.value) owner.operate('reset')
  else if (transmitting.value) control.calibrate('reset')
  else studio.resetCalibration()
  if (presentationMode.value === 'cutout') {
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
  if (studio) {
    control.connect(root, studio, token.value)
  }
}

function release() {
  control.disconnect()
  studio.dispose()
}

watch(settings, writeSettings)
watch([phoneTab, fromPhone, legacy], ([opened, linked, shared]) => {
  if (opened && !linked && !shared) {
    check()
  }
})
watch(owner.active, (active, previous) => {
  if (active?.source !== 'phone') return

  if (previous?.source !== 'phone') phoneTab.value = true
  prepared.value = undefined
  studio.session.stop()
  studio.session.switchMode(active.mode)
})
watch(owner.seconds, seconds => {
  if (seconds > 0) {
    phoneTab.value = true
    if (needsAvatar.value) {
      prepared.value = 'avatar'
    }
  }
})
watch(() => state.value?.pendingPhone, pending => {
  if (pending) {
    phoneTab.value = true
  }
})
watch([token, fromPhone], ([next], [previous, wasPhone]) => {
  if (previous && previous !== next && !legacy.value) {
    // Ушедшая вкладка не должна продолжать локальный захват, в том числе
    // если браузер ещё ждёт разрешения. Владение фоном остаётся у сервиса.
    const source = studio.session.view.source
    if (source === 'camera' || source === 'microphone' || source === 'requesting') {
      studio.session.stop()
    }
  }
  if (previous && !next && !legacy.value && !owner.removed.value && (transmitting.value || starting.value || wasPhone)) {
    uncertain.value = true
  }
  connect()
})
watch(owner.removed, removed => {
  if (!removed) return

  uncertain.value = false
  phoneTab.value = false
  prepared.value = undefined
  output.value?.close()
})
watch(available, ready => {
  if (ready && (access.value || legacy.value)) {
    uncertain.value = false
  }
})
watch(() => state.value?.character, id => {
  if (id && !legacy.value) {
    settings.character = id
  }
})
watch(() => settings.character, id => {
  if (!wardrobe.value.active) {
    owner.resetPlayback(false)
    if (studio.session.view.source === 'camera') {
      studio.resetDrawing()
    }
    dress(root, id)
  }
}, { flush: 'sync' })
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
  <main class="studio" :data-mode="presentationMode" :data-source="fromPhone ? 'phone' : view.source" :data-obs="obs"
    :data-frozen="frozen" :data-streaming="transmitting">
    <header v-show="!obs">
      <h1><img src="/mark.svg" alt="" />Мурстудия</h1>
      <ModeSwitch :mode="presentationMode" @select="selectMode" />
      <button class="obs-button" aria-label="Вывод в OBS" aria-haspopup="dialog" title="Настроить вывод в OBS" @click="openOutput">
        <MonitorPlay aria-hidden="true" />
        {{ disconnected ? 'Нет связи' : transmitting ? 'OBS включён' : 'Вывод в OBS' }}
      </button>
    </header>

    <section class="stage" aria-label="Предпросмотр" @dblclick="obs = false">
      <div v-if="!obs" class="viewfinder" aria-hidden="true">
        <i></i><i></i><i></i><i></i>
      </div>
      <div v-if="!obs" class="status" role="status"><span></span>{{ status }}</div>
      <div v-if="!obs && fromPhone" class="performance">
        <template v-if="owner.camera.value?.width">{{ owner.camera.value.width }} × {{ owner.camera.value.height }}</template>
        <template v-else>{{ owner.previewReady.value ? 'Превью подключено' : owner.previewFailed.value ? 'Нет превью' : 'Ждём превью' }}</template>
      </div>
      <CharacterPicker v-if="!obs" v-model="settings.character" :wardrobe="wardrobe"
        :managed="!!state && !legacy" :access="access" :authorize="authorizeArt" />
      <SceneStats v-if="!obs && (view.source === 'demo' || view.source === 'microphone' || view.source === 'camera')"
        :stats="stats" :camera="view.source === 'camera'" />
      <!-- Разметка импортирована из локального SVG и не содержит пользовательского ввода. -->
      <div ref="stage" class="character" v-html="cat"></div>
    </section>

    <aside v-show="!obs" aria-label="Управление">
      <div v-if="uncertain" class="error" role="alert">
        {{ owner.error.value }} Состояние вывода неизвестно. Фоновый захват может продолжаться. Проверьте также телефон.
        <button v-if="!phoneTab" class="calibrate" @click="owner.open">Возобновить управление</button>
      </div>
      <div v-if="owner.storageError.value && !phoneTab && !legacy && !outputOpen" class="error" role="alert">
        Оставьте вкладку открытой. Доступ к сцене не сохранён. {{ owner.storageError.value }}
        <button class="calibrate" @click="owner.retryStorage">Сохранить доступ</button>
      </div>
      <InputSource
        :phone="phoneTab"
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
        @phone="phonePanel"
      >
        <template v-if="phoneTab">
          <div v-if="legacy" class="connection-help">
            <p>Для телефона нужна приватная ссылка. Замените URL в текущем источнике OBS.</p>
            <button v-if="transmitting" class="calibrate" @click="stopOutput">Остановить открытый вывод</button>
            <button v-else class="calibrate" @click="changeAccess(false)">Перейти на приватную ссылку</button>
          </div>
          <Panel v-else :owner="owner" studio :hide-requests="outputOpen" :hide-error="uncertain"
            :ready="phoneReady" :verify="check" @obs="openOutput">
            <template #setup>
              <div v-if="problem" class="connection-help">
                <strong>Настроить подключение</strong>
                <p>{{ problem }}</p>
                <p v-if="hosted">Для подключения нужен интернет. Камера и микрофон компьютера работают и без него.</p>
                <p v-else>Проверьте адрес для телефона или запустите студию через pnpm dev --host. Инструкция в docs/phone.md.</p>
                <button class="soft" :disabled="checking" @click="check">Проверить готовность</button>
              </div>
              <p v-else-if="checking">Проверяем связь со страницей телефона…</p>
              <template v-else-if="needsAvatar">
                <p>Телефон передаёт мимику без звука. Эфир переключится после сверки фразы.</p>
                <button class="primary" @click="prepare('avatar')">Перейти в Мимику</button>
              </template>
              <button v-else class="soft" @click="check">Проверить готовность</button>
            </template>
          </Panel>
          <p v-if="origin && !fromPhone && !legacy" class="address-note">
            <template v-if="hosted">QR откроет сайт Мурстудии. Для связи нужен интернет. Видео с камеры остаётся на телефоне.</template>
            <template v-else-if="origin.startsWith('https://localhost:')">Тестовый стенд на ПК.</template>
            <template v-else>{{ origin }}/phone доступен на ПК. Проверьте адрес на смартфоне в той же сети.</template>
          </p>
        </template>
        <template v-else>
          <Decisions v-if="!outputOpen && !legacy" :owner="owner" />
          <p v-if="fromPhone" class="address-note">Пока работает телефон, режим и настройки применяются к нему. Запуск устройства на ПК отключит телефон. Для фонового вывода понадобится новый код из терминала.</p>
        </template>
      </InputSource>
      <ModeSettings v-if="!phoneTab || (fromPhone && state?.phone)"
        :model-value="settings"
        :mode="presentationMode"
        :custom="wardrobe.active"
        :level="level"
        :found="fromPhone ? owner.camera.value?.state === 'tracking' : found"
        :calibrated="fromPhone ? !!owner.camera.value?.calibrated : calibrated"
        @calibrate="calibrate"
        @reset="reset"
      />
      <p class="privacy"><ShieldCheck aria-hidden="true" />Обработка только на устройстве</p>
    </aside>
    <ObsOutput ref="output" :source="view.source" :label="activeLabel"
      :repeat-label="repeatLabel" :uncertain="uncertain" @retry="retryOutput"
      :owner="owner" :legacy="legacy" :migrate="migrate" @access="changeAccess" @visible="outputOpen = $event"
      :available="available" :active="transmitting" :viewers="viewers"
      :busy="locked" :starting="starting" :stopping="stopping" :error="outputError"
      @start="startOutput" @stop="stopOutput" @green="greenScreen" />
  </main>
</template>
