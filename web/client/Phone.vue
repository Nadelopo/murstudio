<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { CircleStop, RefreshCcw, ScanFace, ShieldCheck, Smile, Smartphone } from '@lucide/vue'
import { type CharacterId } from '../../src/core/characters'
import { MotionSender } from '../shared/motion'
import { endpoint, type Phase } from './peer'
import { readKeys, recoveryKeys, storeRecovery } from './keys'
import Avatar from './Avatar.vue'
import './phone.css'

const { fragment } = defineProps<{ fragment: string }>()
const invitation = readKeys(fragment)
const saved = fragment ? null : recoveryKeys()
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

function join() {
  const keys = invitation ?? saved
  if (!keys) return

  if (invitation) storeRecovery(null)
  peer?.close()
  peer = endpoint({ type: invitation ? 'join' : 'resume', ...keys }, {
    change(next, message) {
      phase.value = next
      note.value = message ?? ''
    },
    character(id) { character.value = id },
    ready(session) {
      sender = new MotionSender(session, text => peer?.send(text) ?? false)
    },
    receive(data) { sender?.receive(data) },
    clear() {
      sender = undefined
      clearTimeout(winkTimer)
      pressed.value = false
    },
  })
  peer.start()
}

function wink() {
  if (!pressed.value && sender?.wink()) {
    pressed.value = true
    winkTimer = window.setTimeout(() => { pressed.value = false }, 380)
  }
}

function leave() {
  peer?.close()
}
function restore(event: PageTransitionEvent) {
  if (event.persisted && peer && phase.value !== 'finished') peer.start()
}

onMounted(() => {
  window.addEventListener('pagehide', leave)
  window.addEventListener('pageshow', restore)
})
onBeforeUnmount(() => {
  leave()
  window.removeEventListener('pagehide', leave)
  window.removeEventListener('pageshow', restore)
})
</script>

<template>
  <main class="phone">
    <header>
      <span class="brand"><img src="/mark.svg" alt="" />Мурстудия</span>
      <ScanFace />
    </header>
    <div class="portrait">
      <span class="pill" :class="{ online: phase === 'live' }" role="status">{{ status }}</span>
      <Avatar :character="character" />
    </div>
    <section class="phone-controls">
      <template v-if="phase === 'initial'">
        <h1>{{ saved ? 'Вернуться к сцене' : 'Телефон и OBS' }}</h1>
        <template v-if="invitation || saved">
          <p>Проверьте, что телефон и компьютер в одной сети Wi-Fi. Подключайтесь только к своей сцене.</p>
          <button class="primary" @click="join"><Smartphone /> {{ saved ? 'Вернуться к сцене' : 'Подключиться' }}</button>
        </template>
        <p v-else>В панели на компьютере нажмите «Подключить телефон» и сканируйте одноразовый QR-код.</p>
      </template>
      <template v-else-if="phase === 'pending'">
        <h1>Сверьте фразу</h1>
        <strong class="phrase">{{ note }}</strong>
        <p>Если в панели на компьютере та же фраза, нажмите там «Подтвердить телефон».</p>
        <button class="soft" @click="peer?.stop()">Отмена</button>
      </template>
      <template v-else-if="phase === 'finished'">
        <h1>Сеанс закрыт</h1>
        <p role="alert">{{ note }}</p>
      </template>
      <template v-else>
        <h1>Мимика</h1>
        <p v-if="phase === 'waiting'">Добавьте ссылку в источник «Браузер» и подтвердите OBS в панели на компьютере.</p>
        <template v-if="phase === 'lost'">
          <p class="error" role="alert">{{ note }}</p>
          <button class="primary" @click="peer?.retry()"><RefreshCcw /> Повторить</button>
        </template>
        <template v-else-if="phase === 'live'">
          <p>Проверьте связь с персонажем в OBS. Панель на компьютере уже можно закрыть.</p>
          <button class="primary" :disabled="pressed" @click="wink"><Smile /> Подмигнуть</button>
        </template>
        <button v-if="paired" class="soft stop" @click="peer?.stop()"><CircleStop /> Стоп</button>
      </template>
      <p class="safety"><ShieldCheck /> В OBS поступают только параметры движения. Изображение и звук остаются на телефоне.</p>
    </section>
  </main>
</template>
