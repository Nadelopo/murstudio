<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import {
  CircleStop, Eye, EyeOff, FlipHorizontal, RefreshCcw, ScanFace, ShieldCheck, Smile, Smartphone, Video, X,
} from '@lucide/vue'
import { type CharacterId } from '../../src/core/characters'
import { MotionSender } from '../shared/motion'
import { endpoint, type Phase } from './peer'
import { readKeys, recoveryKeys, storeRecovery } from './keys'
import { usePhoneCamera } from './usePhoneCamera'
import { useFaceShare } from './useFaceShare'
import type { CameraStatus } from '../shared/protocol'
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
  initial: 'Мимика',
  connecting: 'Подключаемся…',
  pending: 'Подтвердите устройство',
  waiting: 'Ждём OBS',
  pairing: 'Проверяем связь',
  live: 'Подключено',
  lost: 'Связь потеряна',
  finished: 'Нет подключения',
}
const status = computed(() => statuses[phase.value])
const paired = computed(() => ['waiting', 'pairing', 'live', 'lost'].includes(phase.value))
let peer: ReturnType<typeof endpoint> | undefined
let sender: MotionSender | undefined
let winkTimer: number | undefined
let suspendTimer: number | undefined
let since = 0

const face = useFaceShare(() => peer, () => sender?.lost())
const { cutout, sharing, blocked, preview, unsupported, ready } = face
const strip = useTemplateRef('strip')
watch(strip, element => element?.replaceChildren(face.canvas))

const {
  stream, state: cameraState, loading, mirror, calibrated, found, frozen, message: cameraMessage,
  devices, selected, start, stop, select, calibrate, updateMode,
} = usePhoneCamera({
  allowed: () => phase.value === 'live',
  cutout: () => cutout.value,
  pose(pose, capturedAt, measurement, image) {
    if (capturedAt < since || !sender) return

    const stamp = sender.pose(pose, capturedAt, face.generation.value)
    if (measurement && image && sender) {
      face.draw(measurement, image, mirror.value, stamp)
    }
  },
  lost() {
    face.clear()
    sender?.lost()
  },
})

// Передаём только состояние. Названия камер, сообщения и параметры остаются на телефоне.
const cameraReport = computed<CameraStatus>(() => {
  if (cameraState.value !== 'on') {
    return cameraState.value
  }
  if (sharing.value) {
    return 'sharing'
  }
  return unsupported.value ? 'unsupported' : 'on'
})
watch(cameraReport, value => peer?.camera(value), { flush: 'sync' })
watch(mirror, () => {
  if (cutout.value) {
    updateMode()
  }
}, { flush: 'sync' })

const fitting = computed(() => cutout.value && phase.value === 'live' && !!stream.value && !loading.value)
const fittingStatus = computed(() => {
  if (blocked.value) return 'Канал занят. Повторите показ.'
  return sharing.value ? 'Глаза и рот в эфире' : 'Примерка · только на телефоне'
})
const safety = computed(() => {
  if (fitting.value) {
    return sharing.value ? 'Передаются только три выреза и мимика. «Стоп» выключит камеру.' :
      'В OBS идёт только мимика. Для отправки вырезов нужно ваше разрешение.'
  }
  return stream.value ? 'Превью видите только вы. «Стоп» завершает сеанс.' :
    'В OBS идут только параметры движения. Видео остаётся на телефоне, микрофон не нужен.'
})

const cameraStatus = computed(() => {
  if (loading.value) return 'Загружаем модель…'
  if (frozen.value) return 'Кадр завис'
  if (!found.value) return 'Лицо не видно'
  return calibrated.value ? 'Откалибровано' : 'Лицо в кадре'
})

function change(next: Phase, message?: string) {
  phase.value = next
  note.value = message ?? ''
  if (next === 'live' || next === 'finished') {
    clearTimeout(suspendTimer)
    suspendTimer = undefined
  }
  if (next !== 'live' && cameraState.value === 'error') {
    stop()
  }
  if (!stream.value && !loading.value) return

  if ((next === 'waiting' || next === 'lost') && stream.value && !loading.value) {
    // При обновлении OBS событие закрытия RTC может прийти до ответа WSS.
    // Для уже работающего превью даём выводу время вернуться. Передача
    // остановлена, а выключенную камеру никогда не запускаем автоматически.
    if (suspendTimer !== undefined) return
    suspendTimer = window.setTimeout(() => {
      suspendTimer = undefined
      if (phase.value !== 'live') stop('Камера выключена. Дождитесь OBS и включите её снова.')
    }, 8500)
  } else if (next === 'finished' || next === 'lost' || next === 'connecting' ||
             (next !== 'live' && loading.value)) {
    clearTimeout(suspendTimer)
    suspendTimer = undefined
    stop('Передача прервана. Чтобы вернуться в эфир, включите камеру снова.')
  }
}

function finish() {
  if (!found.value) sender?.lost()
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
    camera: () => cameraReport.value,
    source(state) {
      face.generation.value = state.source === 'phone' && state.mode === 'cutout' ? state.generation : undefined
      updateMode()
      if (sender) {
        face.begin()
      }
    },
    withdrawn() { stop('Доступ прежнего источника OBS отозван. Включите камеру после подключения нового.') },
    character(id) { character.value = id },
    ready(session) {
      since = performance.now()
      sender = new MotionSender(session, text => peer?.send(text) ?? false)
      face.begin()
    },
    fragments: face.channel,
    receive(data) {
      const ping = sender?.receive(data)
      if (ping?.generation !== undefined && ping.webp !== undefined) {
        face.capability(ping.generation, ping.webp)
      }
    },
    clear() {
      sender = undefined
      face.disconnect()
      clearTimeout(winkTimer)
      pressed.value = false
    },
  })
  peer.start()
}

function wink() {
  if (document.visibilityState === 'visible' && !pressed.value && sender?.wink()) {
    pressed.value = true
    winkTimer = window.setTimeout(() => { pressed.value = false }, 380)
  }
}

function hideWink() {
  // Камера может быть ещё выключена, а пробное подмигивание уже ожидает ответ.
  if (document.visibilityState !== 'visible' && pressed.value) sender?.lost()
}

function leave() {
  clearTimeout(suspendTimer)
  suspendTimer = undefined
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
  <main class="phone" :class="{ active: !!stream, fitting }">
    <header>
      <span class="brand"><img src="/mark.svg" alt="" />Мурстудия</span>
      <ScanFace />
    </header>
    <div class="portrait">
      <span class="pill" :class="{ online: phase === 'live' }" role="status">{{ status }}</span>
      <template v-if="stream">
        <video :srcObject="stream" autoplay playsinline muted :class="{ mirrored: mirror }" aria-label="Превью камеры на телефоне" />
        <span class="tracking" :class="{ warning: frozen || (!loading && !found) }">{{ cameraStatus }}</span>
      </template>
      <Avatar v-else :character="character" />
    </div>
    <section class="phone-controls">
      <template v-if="phase === 'initial'">
        <h1>{{ saved ? 'Вернуться к сцене' : 'Телефон и OBS' }}</h1>
        <template v-if="invitation || saved">
          <p>Телефон и компьютер должны быть в одной сети. Компьютер можно подключить к роутеру кабелем. Подключайтесь только к своей сцене.</p>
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
        <h1 v-if="!stream">{{ cutout ? 'Живое лицо' : 'Мимика' }}</h1>
        <p v-if="phase === 'waiting'">Добавьте ссылку в источник «Браузер» и подтвердите OBS в панели на компьютере.</p>
        <template v-if="phase === 'lost'">
          <p class="error" role="alert">{{ note }}</p>
          <button class="primary" @click="peer?.retry()"><RefreshCcw /> Повторить</button>
        </template>
        <template v-else-if="phase === 'live' || stream">
          <p v-if="cameraMessage" role="alert" class="camera-message">{{ cameraMessage }}</p>
          <p v-else-if="phase === 'live' && !loading && !stream">Оставьте эту страницу открытой. Для проверки связи нажмите «Подмигнуть».</p>
          <template v-if="fitting">
            <div class="fitting-strip" :class="{ sharing }">
              <strong aria-live="polite">{{ fittingStatus }}</strong>
              <div ref="strip" aria-label="Вырезы глаз и рта" role="img"></div>
            </div>
            <p v-if="unsupported" class="camera-message" role="alert">Вырезы недоступны. Работает рисованная мимика. На компьютере выберите «Мимика».</p>
            <button v-else-if="sharing" class="primary" @click="face.hide"><EyeOff /> Скрыть лицо</button>
            <button v-else class="primary" :disabled="!ready || !preview" @click="face.show">
              <Eye /> Показать глаза и рот в эфире
            </button>
          </template>
          <div v-if="devices.length || stream" class="camera-settings">
            <label>
              Камера
              <select aria-label="Камера" :disabled="loading || phase !== 'live'" :value="selected"
                @change="select(($event.target as HTMLSelectElement).value)">
                <option value="">Фронтальная (авто)</option>
                <option v-if="selected && !devices.some(device => device.id === selected)" :value="selected">Недоступна</option>
                <option v-for="device in devices" :key="device.id" :value="device.id">{{ device.name }}</option>
              </select>
            </label>
            <button type="button" class="mirror" :aria-pressed="mirror" @click="mirror = !mirror">
              <FlipHorizontal /> Зеркало
            </button>
          </div>
          <button v-if="loading" class="soft" @click="stop()"><X /> Отменить включение</button>
          <template v-else-if="stream">
            <p v-if="phase === 'live'" class="hint">{{ frozen ? 'Изображение не меняется. Проверьте камеру.' :
              calibrated ? 'Нейтральное положение сохранено до остановки или поворота телефона.' :
              'Смотрите прямо, расслабьте лицо и нажмите «Калибровать».' }}</p>
            <button :class="fitting ? 'soft' : 'primary'" :disabled="!found || phase !== 'live'" @click="calibrate"><ScanFace /> Калибровать</button>
          </template>
          <template v-else-if="phase === 'live'">
            <button class="primary" @click="start"><Video /> Включить камеру</button>
            <button class="soft" :disabled="pressed" @click="wink"><Smile /> Подмигнуть</button>
          </template>
        </template>
        <div v-if="paired" class="row">
          <button v-if="stream && !loading" class="soft" @click="stop('Лицо скрыто, камера выключена. Для возврата включите её снова.')">
            <EyeOff /> {{ cutout ? 'Выкл. камеру' : 'Скрыть лицо' }}
          </button>
          <button class="soft stop" @click="finish"><CircleStop /> Стоп</button>
        </div>
      </template>
      <p class="safety"><ShieldCheck /> {{ safety }}</p>
    </section>
  </main>
</template>
