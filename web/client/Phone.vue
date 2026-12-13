<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { CircleStop, EyeOff, Monitor, RefreshCcw, ScanFace, ShieldCheck, Smile, Smartphone, Video, VideoOff, X } from '@lucide/vue'
import type { CharacterId } from '../../src/core/characters'
import { defaults } from '../../src/core/settings'
import { cameraMessage, readCameraMessage, type CameraChoice, type CameraReport } from '../shared/phoneControls'
import type { CameraStatus } from '../shared/protocol'
import { endpoint, type Phase } from './peer'
import { readKeys, recoveryKeys, storeRecovery } from './keys'
import { usePhoneCamera } from './usePhoneCamera'
import { usePhoneFeed } from './usePhoneFeed'
import Avatar from './Avatar.vue'
import './phone.css'

const props = defineProps<{ fragment: string }>()
const invitation = readKeys(props.fragment)
const saved = props.fragment ? null : recoveryKeys()
const character = ref<CharacterId>('cat')
const phase = ref<Phase | 'initial'>('initial')
const note = ref('')
const pressed = ref(false)
const statuses = {
  initial: 'Камера телефона',
  connecting: 'Подключаемся…',
  pending: 'Подтвердите устройство',
  waiting: 'Ждём студию',
  pairing: 'Проверяем связь',
  live: 'Подключено',
  lost: 'Связь потеряна',
  finished: 'Нет подключения',
}
const approved = ref(false)
const panel = ref('')
const linked = computed(() => !!panel.value)
const previewFailed = ref(false)
const online = computed(() => phase.value === 'live' || linked.value)
const status = computed(() => phase.value === 'live' ? statuses.live : linked.value ? 'В студии' :
  previewFailed.value ? 'Нет связи с ПК' : statuses[phase.value])
const paired = computed(() => ['waiting', 'pairing', 'live', 'lost'].includes(phase.value))
const generation = ref(0)
const cutout = ref(false)
// Разрешение только на текущий запуск. ПК может выбрать режим и камеру,
// но не запустить захват, расширить согласие или восстановить его после стопа.
const allowed = ref(false)
let peer: ReturnType<typeof endpoint> | undefined
let winkTimer: number | undefined
const feed = usePhoneFeed(() => peer?.preview, () => peer)
const { eyes, mouth } = defaults()
let layout = { eyes, mouth }
let lastLayout = ''
let lastReport = ''
let reportedAt = -Infinity
let layoutAt = -Infinity

const camera = usePhoneCamera({
  allowed: () => approved.value,
  cutout: () => cutout.value && allowed.value,
  pose(pose, capturedAt, face, image) {
    feed.frame(pose, capturedAt, camera.mirror.value, face, image)
  },
  lost: feed.lost,
})
const { stream, loading, message, mirror, calibrated, found, frozen } = camera

function configure() {
  const id = cutout.value ? generation.value : undefined
  feed.lost()
  feed.encodingError.value = false
  feed.studio.configure(id, allowed.value)
  feed.obs.configure(id, allowed.value)
  lastLayout = ''
  sendLayout()
  camera.updateMode()
}

function start(withTiles: boolean) {
  if (!approved.value || stream.value || loading.value || document.hidden) return
  allowed.value = withTiles
  configure()
  void camera.start()
}

function stop(reason = '') {
  allowed.value = false
  camera.stop(reason)
  configure()
}

function hideFace() {
  if (!allowed.value) return

  // Отзыв действует для обоих получателей до нового запуска на телефоне.
  allowed.value = false
  feed.hideFace()
  camera.hideFace()
}

watch([stream, loading], ([video, waiting]) => {
  // Сюда также попадают системная остановка трека, скрытие и ошибка камеры.
  if (!video && !waiting && allowed.value) {
    allowed.value = false
    configure()
  }
})

// Некоторые браузеры дают локальные адреса WebRTC только при доступе к камере.
// Обновляем только несостоявшиеся соединения после явного нажатия пользователя.
let retriedStudio = false
let retriedObs = false
watch([stream, previewFailed, phase], ([value, failed, current], [previous], cleanup) => {
  if (value !== previous) retriedStudio = retriedObs = false
  if (!value || !approved.value) return
  if (failed && !retriedStudio) {
    // При закрытии панели канал WebRTC исчезает раньше уведомления
    // об отключении. Не создаём лишнюю пару для уже закрытой вкладки.
    const timer = window.setTimeout(() => {
      if (!approved.value || stream.value !== value || !previewFailed.value) return
      retriedStudio = true
      peer?.retryPreview?.()
    }, 650)
    cleanup(() => clearTimeout(timer))
  }
  if (current === 'lost' && !retriedObs) {
    retriedObs = true
    peer?.retry()
  }
})

watch([online, stream], ([connected, video], [wasOnline], cleanup) => {
  if (connected || !video) return
  const timer = window.setTimeout(() => {
    if (!online.value && stream.value === video) stop('Нет связи. Проверьте сеть и включите камеру снова.')
  }, wasOnline ? 8500 : 30000)
  cleanup(() => clearTimeout(timer))
})

function lens(label: string): CameraChoice {
  if (/front|facetime|user|фронт|передн/i.test(label)) return 'front'
  if (/back|rear|environment|задн|основн/i.test(label)) return 'back'
  return 'unknown'
}

const cameraReport = computed<CameraReport>(() => {
  const input = stream.value?.getVideoTracks()[0]?.getSettings()
  const choices = stream.value ? camera.devices.value.slice(0, 16) : []
  return {
    state: loading.value ? 'loading' : camera.state.value === 'error' ? 'error' : !stream.value ? 'off' :
      frozen.value ? 'frozen' : found.value ? 'tracking' : 'searching',
    calibrated: calibrated.value,
    allowed: allowed.value,
    unsupported: feed.encodingError.value || feed.studio.unsupported.value,
    choices: choices.map(device => lens(device.name)),
    selected: choices.findIndex(item => item.id === camera.selected.value),
    resolution: camera.resolution.value,
    width: input?.width ?? 0,
    height: input?.height ?? 0,
    capture: camera.captureId.value,
    devices: camera.deviceRevision.value,
  }
})

function sendReport() {
  if (!panel.value || !approved.value) return
  const data = cameraMessage(panel.value, generation.value, { kind: 'camera', value: cameraReport.value })
  // Сигнализация может доставить смену режима получателям позже, чем
  // первый пакет по WebRTC. Повторяем состояние на контрольном ping.
  const now = performance.now()
  if (data && (lastReport !== data || now - reportedAt >= 800) && peer?.preview?.send(data)) {
    lastReport = data
    reportedAt = now
  }
}

function sendLayout() {
  if (!allowed.value || !cutout.value) return
  const next = JSON.stringify(layout)
  const now = performance.now()
  if ((next !== lastLayout || now - layoutAt >= 800) && feed.obs.layout(layout)) {
    lastLayout = next
    layoutAt = now
  }
}

watch(cameraReport, sendReport)
const obsStatus = computed<CameraStatus>(() => {
  if (camera.state.value !== 'on') return camera.state.value
  if (cutout.value && allowed.value) {
    if (feed.encodingError.value || feed.obs.unsupported.value) return 'unsupported'
    if (found.value && feed.obs.ready.value) return 'sharing'
  }
  return 'on'
})
watch(obsStatus, value => peer?.camera(value))

function receiveControl(data: string) {
  if (!panel.value || !approved.value) return
  if (feed.studio.ping(data)) {
    sendReport()
    return
  }
  const action = readCameraMessage(data, panel.value, generation.value)
  if (!action) return
  if (action.kind === 'configure') {
    const { eyes, mouth, smoothing, mirror: flipped } = action.value
    layout = { eyes, mouth }
    camera.smoothing.value = smoothing
    if (mirror.value !== flipped) {
      mirror.value = flipped
      feed.lost()
      camera.updateMode()
    }
    sendLayout()
    sendReport()
    return
  }
  if (!('capture' in action) || action.capture !== camera.captureId.value) return
  switch (action.kind) {
    case 'winkTest':
      if (!stream.value && !loading.value) wink()
      break
    case 'stopCamera':
      stop('Камера выключена из студии.')
      break
    case 'calibrate':
      if (found.value) camera.calibrate()
      break
    case 'reset':
      camera.reset()
      break
    case 'device': {
      if (!stream.value || loading.value || document.hidden) return
      if (action.devices !== camera.deviceRevision.value) {
        lastReport = ''
        sendReport()
        return
      }
      const device = camera.devices.value[action.index]
      if (action.index >= 0 && !device) return
      feed.lost()
      camera.select(device?.id ?? '', action.resolution)
    }
  }
}

function change(next: Phase, message?: string) {
  phase.value = next
  note.value = message ?? ''
  if (next === 'connecting' || next === 'finished') approved.value = false
  if (!approved.value && (stream.value || loading.value)) stop('Соединение прервано. Включите камеру снова.')
}

function finish() {
  approved.value = false
  stop()
  peer?.stop()
}

function join() {
  const keys = invitation ?? saved
  if (!keys) return

  if (invitation) storeRecovery(null)
  peer?.close()
  peer = endpoint({ type: invitation ? 'join' : 'resume', ...keys }, {
    change,
    approved() { approved.value = true },
    revoked() {
      approved.value = false
      if (stream.value || loading.value) stop('Передача прервана. Включите камеру снова.')
    },
    previewReady(id) {
      const wasLinked = linked.value
      feed.studio.close()
      lastReport = ''
      panel.value = id ?? ''
      previewFailed.value = false
      if (id) {
        feed.studio.start(id)
        feed.studio.configure(cutout.value ? generation.value : undefined, allowed.value)
        sendReport()
      } else if (wasLinked && phase.value !== 'live' && (stream.value || loading.value)) {
        stop('Связь со студией прервалась. Включите камеру снова.')
      }
    },
    previewFailed() { previewFailed.value = true },
    previewReceive: receiveControl,
    previewFragments: feed.studio.channel,
    camera: () => obsStatus.value,
    source(state) {
      generation.value = state.generation
      cutout.value = state.source === 'phone' && state.mode === 'cutout'
      if (state.source !== 'phone') stop()
      else configure()
      sendReport()
    },
    withdrawn() { stop('Доступ прежнего источника OBS отозван. Включите камеру после подключения нового.') },
    character(id) { character.value = id },
    ready(session) {
      feed.obs.start(session)
      feed.obs.configure(cutout.value ? generation.value : undefined, allowed.value)
      lastLayout = ''
      sendLayout()
    },
    fragments: feed.obs.channel,
    receive(data) { if (feed.obs.ping(data)) sendLayout() },
    clear() {
      feed.obs.close()
      clearTimeout(winkTimer)
      pressed.value = false
    },
  })
  peer.start()
}

function wink() {
  if (document.hidden || pressed.value) return
  const toStudio = feed.studio.wink()
  const toObs = feed.obs.wink()
  if (toStudio || toObs) {
    pressed.value = true
    winkTimer = window.setTimeout(() => { pressed.value = false }, 380)
  }
}

function hideWink() {
  if (document.hidden && pressed.value) feed.lost()
}

function leave() {
  approved.value = false
  clearTimeout(winkTimer)
  stop()
  peer?.close()
}

function restore(event: PageTransitionEvent) {
  if (event.persisted && peer && phase.value !== 'finished') peer.start()
}

onMounted(() => {
  document.addEventListener('visibilitychange', hideWink)
  window.addEventListener('pagehide', leave)
  window.addEventListener('pageshow', restore)
})
onBeforeUnmount(() => {
  leave()
  document.removeEventListener('visibilitychange', hideWink)
  window.removeEventListener('pagehide', leave)
  window.removeEventListener('pageshow', restore)
})
</script>

<template>
  <main class="phone" :class="{ active: !!stream }">
    <header>
      <span class="brand"><img src="/mark.svg" alt="" />Мурстудия</span>
      <ScanFace />
    </header>
    <div class="portrait">
      <span class="pill" :class="{ online }" role="status">{{ status }}</span>
      <template v-if="stream">
        <video :srcObject="stream" autoplay playsinline muted :class="{ mirrored: mirror }" aria-label="Превью камеры на телефоне" />
        <span class="tracking" :class="{ warning: frozen || (!loading && !found) }">
          {{ loading ? 'Загружаем модель…' : frozen ? 'Кадр завис' : !found ? 'Лицо не видно' :
            calibrated ? 'Откалибровано' : 'Лицо в кадре' }}
        </span>
      </template>
      <Avatar v-else :character="character" />
    </div>
    <section class="phone-controls">
      <template v-if="phase === 'initial'">
        <h1>{{ saved ? 'Вернуться к сцене' : 'Телефон как камера' }}</h1>
        <template v-if="invitation || saved">
          <p>Подключите телефон к сети компьютера. Сверьте фразу в своей студии перед включением камеры.</p>
          <button class="primary" @click="join"><Smartphone /> {{ saved ? 'Вернуться к сцене' : 'Подключиться' }}</button>
        </template>
        <p v-else>На компьютере откройте раздел «Телефон», получите одноразовый QR-код и отсканируйте его.</p>
      </template>
      <template v-else-if="phase === 'pending'">
        <h1>Сверьте фразу</h1>
        <strong class="phrase">{{ note }}</strong>
        <p>Если в панели на компьютере та же фраза, нажмите там «Подтвердить телефон».</p>
        <button class="soft" @click="finish">Отмена</button>
      </template>
      <template v-else-if="phase === 'finished'">
        <h1>Сеанс закрыт</h1>
        <p role="alert">{{ note }}</p>
      </template>
      <template v-else>
        <p v-if="previewFailed && phase !== 'lost'" class="error">Нет прямой связи со студией. Проверьте общую сеть Wi-Fi и разрешите доступ к локальной сети.</p>
        <button v-if="previewFailed" class="soft" @click="peer?.retryPreview?.()"><RefreshCcw /> Повторить связь с ПК</button>
        <template v-if="phase === 'lost'">
          <p v-if="!linked" class="error" role="alert">{{ note }}</p>
          <button class="soft" @click="peer?.retry()"><RefreshCcw /> {{ linked ? 'Повторить прямую связь с OBS' : 'Повторить' }}</button>
        </template>
        <template v-if="approved">
          <p v-if="message" role="alert" class="camera-message">{{ message }}</p>
          <p v-if="!online && stream">Пока изображение видно только здесь. Проверьте, что оба устройства в одной сети Wi-Fi без изоляции клиентов.</p>
          <template v-if="loading">
            <p v-if="!stream">Разрешите браузеру доступ к камере.</p>
            <button class="soft" @click="stop()"><X /> Отменить включение</button>
          </template>
          <template v-else-if="stream">
            <h1><Monitor /> Управление на ПК</h1>
            <p>Оставьте страницу открытой. Калибровка, зеркало и выбор камеры доступны в студии.</p>
            <div v-if="allowed && cutout" class="camera-mode sharing">
              <span>Режим «Живое лицо»</span>
              <button class="soft" title="Оставить только мимику до следующего запуска камеры" @click="hideFace">
                <EyeOff /> Скрыть лицо
              </button>
            </div>
            <p v-else class="camera-mode">{{ allowed ? 'Режим «Мимика»' : 'Передача только мимики' }}</p>
            <button class="soft" @click="stop()"><VideoOff /> Выключить камеру</button>
          </template>
          <template v-else>
            <h1>Камера для студии</h1>
            <p id="camera-grant">Кнопка «Включить камеру» разрешает передавать мимику, а в режиме «Живое лицо» ещё и вырезы глаз и рта в студию и OBS.</p>
            <button class="primary" aria-describedby="camera-grant camera-control" @click="start(true)"><Video /> Включить камеру</button>
            <button class="soft" aria-describedby="camera-control" @click="start(false)">Только мимика</button>
            <p id="camera-control" class="hint">В обоих случаях вы сможете менять камеру и настраивать её с ПК до остановки.</p>
            <button v-if="online" class="soft" :disabled="pressed" @click="wink"><Smile /> Подмигнуть</button>
          </template>
        </template>
        <button v-if="paired" class="soft stop" @click="finish"><CircleStop /> Стоп</button>
      </template>
      <p class="safety"><ShieldCheck /> Полное видео остаётся на телефоне. Микрофон не используется.</p>
    </section>
  </main>
</template>
