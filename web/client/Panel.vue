<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch, useTemplateRef } from 'vue'
import {
  Check, CircleCheck, CirclePlus, Copy, LockKeyhole, MonitorPlay, QrCode,
  RefreshCcw, ShieldCheck, Smartphone, Trash2, Unplug,
} from '@lucide/vue'
import { characterById } from '../../src/core/characters'
import type { Owner } from './owner'
import Decisions from './Decisions.vue'
import Invite from './Invite.vue'


const props = defineProps<{
  owner: Owner
  studio?: boolean
  ready?: boolean
  hideRequests?: boolean
  hideError?: boolean
  verify?: () => Promise<boolean>
}>()
const emit = defineEmits<{ obs: [] }>()
const { scene, state, source, character, seconds, invitation, connected, waiting, error, storageError,
  expired, open, send, retryStorage } = props.owner
const preparing = ref(false)
let disposed = false
onBeforeUnmount(() => {
  disposed = true
  clearTimeout(copyTimer)
})
const phoneStatus = computed(() => {
  const value = state.value
  if (value?.pendingPhone) {
    return 'Сверьте фразу'
  }
  if (value?.resumable || value?.failed) {
    return 'Связь потеряна'
  }
  if (!value?.phone) {
    return seconds.value ? 'Ждём телефон' : 'Не подключён'
  }
  if (value.connected && value.camera !== 'off' && value.camera !== 'error') {
    return 'В эфире'
  }
  return 'Телефон подтверждён'
})
const obsStatus = computed(() => {
  if (state.value?.pendingViewer) {
    return 'Ждём подтверждения'
  }
  return state.value?.viewer ? 'Подключён' : 'Ждём OBS'
})
const inviteLabel = computed(() => {
  if (!props.studio) {
    return 'Подключить телефон'
  }
  return preparing.value ? 'Проверяем адрес…' : 'Подключить по QR'
})

async function invite() {
  const current = state.value
  if (!current || preparing.value) return

  preparing.value = true
  try {
    if (props.verify && !await props.verify()) return
    if (disposed || (current !== state.value && (!state.value || state.value.phone || state.value.pendingPhone))) return

    send({ type: 'invite' })
  } finally {
    preparing.value = false
  }
}

const copied = ref(false)
const manualCopy = ref(false)
const copyField = useTemplateRef('copyField')
const dialog = useTemplateRef('confirm')
const actions = {
  rotate: ['Перевыпустить ссылку?', 'Старый источник отключится. Вставьте новую ссылку в OBS и подтвердите получателя.', 'Перевыпустить'],
  viewer: ['Отозвать ссылку OBS?', 'Текущий вывод отключится. Чтобы показать персонажа снова, создайте новую ссылку.', 'Отозвать'],
  phone: ['Отключить телефон?', 'Мимика остановится. Для нового подключения понадобится другой QR.', 'Отключить'],
  delete: ['Удалить сцену?', 'Ссылка OBS и подключение телефона перестанут работать. Отменить удаление нельзя.', 'Удалить сцену'],
}
const action = ref<keyof typeof actions>('delete')
let copyTimer: number | undefined

function resetCopy() {
  clearTimeout(copyTimer)
  copied.value = false
  manualCopy.value = false
}
watch([source, () => !!state.value], resetCopy)
watch([() => scene.value?.scene, () => !!state.value], () => dialog.value?.close())
watch(copyField, input => input?.select())

async function copy() {
  resetCopy()
  const url = source.value
  try {
    await navigator.clipboard.writeText(url)
    if (url !== source.value) return
    copied.value = true
    copyTimer = window.setTimeout(resetCopy, 3500)
  } catch {
    manualCopy.value = url === source.value
  }
}

function ask(value: keyof typeof actions) {
  action.value = value
  dialog.value?.showModal()
}

function confirm() {
  dialog.value?.close()
  if (!state.value) return

  const type = action.value
  if (type === 'delete' || type === 'rotate') send({ type })
  else send({ type: 'revoke', role: type })
}
</script>

<template>
  <section :class="studio ? 'pairing' : 'controls'">
    <div v-if="storageError" class="error" role="alert">
      <strong>Оставьте вкладку открытой.</strong>
      <p>Доступ к сцене не сохранён. Если закрыть или обновить вкладку, вы потеряете управление. {{ storageError }}</p>
      <button v-if="state" class="text-action" @click="retryStorage">Сохранить доступ</button>
    </div>
    <div v-if="!state && !studio" class="intro">
      <div class="eyebrow"><MonitorPlay /> Мимика</div>
      <h1>{{ scene ? 'Ваша сцена' : 'Новая сцена' }}</h1>
      <p>Выбран персонаж «{{ characterById(character).name }}». Его движениями будет управлять камера телефона.</p>
      <ol class="guide">
        <li><span><MonitorPlay /></span><div><strong>Добавьте источник в OBS</strong><p>Скопируйте приватную ссылку в источник «Браузер».</p></div></li>
        <li><span><QrCode /></span><div><strong>Подключите телефон</strong><p>Сканируйте QR-код и сверьте фразу на двух экранах.</p></div></li>
      </ol>
      <button class="primary" :disabled="waiting" @click="open">
        <RefreshCcw v-if="scene" /><CirclePlus v-else />
        {{ waiting ? 'Подключаемся…' : scene ? 'Возобновить управление' : 'Создать сцену' }}
      </button>
    </div>
    <button v-else-if="!state && !waiting" class="soft" @click="open">Возобновить управление</button>
    <p v-else-if="!state">Готовим сцену…</p>
    <template v-else>
      <div v-if="!studio" class="title-line">
        <h1>Моя сцена</h1>
        <button type="button" class="icon-button" title="Удалить сцену" aria-label="Удалить сцену" @click="ask('delete')"><Trash2 /></button>
      </div>
      <div v-else class="connection-list">
        <div :class="{ linked: state.phone }"><Smartphone /><b>Телефон</b><span>{{ phoneStatus }}</span></div>
        <div :class="{ linked: state.viewer }"><MonitorPlay /><b>OBS</b><span>{{ obsStatus }}</span></div>
      </div>
      <Decisions v-if="!hideRequests" :owner="owner" />
      <section v-if="!studio" class="step">
        <h2><MonitorPlay /> Источник OBS <CircleCheck v-if="state.viewer" class="success" /></h2>
        <template v-if="source && !state.pendingViewer">
          <p v-if="state.viewer">Источник подключён. Ссылка закреплена за этим браузером OBS.</p>
          <p v-else-if="state.bound">Откройте тот же источник «Браузер» в OBS. Для замены перевыпустите ссылку.</p>
          <p v-else>В OBS добавьте «Браузер», вставьте ссылку в URL и подтвердите источник здесь.</p>
          <button v-if="!state.viewer" class="primary" @click="copy">
            <Check v-if="copied" /><Copy v-else /> {{ copied ? 'Ссылка скопирована' : 'Скопировать ссылку OBS' }}
          </button>
          <label v-if="manualCopy && !state.viewer" class="manual">Скопируйте вручную. Не показывайте ссылку в эфире.
            <input ref="copyField" :value="source" readonly aria-label="Приватная ссылка" @focus="copyField?.select()" />
          </label>
          <div class="links">
            <button class="text-action" @click="ask('rotate')"><RefreshCcw /> Перевыпустить</button>
            <button class="text-action" @click="ask('viewer')"><Unplug /> Отозвать ссылку</button>
          </div>
        </template>
        <template v-else-if="state.hasLink && !state.pendingViewer">
          <p>Нет сохранённой копии ссылки. Если нужно подключить другой источник, перевыпустите её.</p>
          <button class="soft" @click="ask('rotate')"><RefreshCcw /> Перевыпустить</button>
          <button class="text-action" @click="ask('viewer')"><Unplug /> Отозвать ссылку</button>
        </template>
        <button v-else-if="!state.pendingViewer" class="primary" @click="send({ type: 'rotate' })">Создать ссылку OBS</button>
      </section>
      <section v-if="!state.pendingPhone" class="step">
        <h2 v-if="!studio"><Smartphone /> Телефон <CircleCheck v-if="state.phone" class="success" /></h2>
        <template v-if="state.phone">
          <p v-if="state.camera === 'error'" class="error">Камера недоступна. На телефоне проверьте разрешение и нажмите «Включить камеру» ещё раз.</p>
          <p v-else-if="studio && connected && state.camera === 'off'">Камера выключена. Нажмите «Подмигнуть» для проверки, затем «Включить камеру» на телефоне.</p>
          <p v-else-if="state.failed">Связь потеряна. Проверьте общую сеть Wi-Fi и нажмите «Повторить» на телефоне.</p>
          <template v-else-if="connected && studio && owner.active.value?.mode === 'cutout'">
            <p v-if="state.camera === 'sharing'">Глаза и рот в эфире. Чтобы вернуть рисунок, нажмите «Скрыть лицо» на телефоне.</p>
            <p v-else-if="state.camera === 'unsupported'">Вырезы недоступны на этом устройстве. Идёт рисованная мимика. Выберите «Мимика».</p>
            <p v-else>В эфире только мимика. Проверьте примерку на телефоне и нажмите там «Показать глаза и рот в эфире».</p>
          </template>
          <p v-else-if="connected && studio">Живой результат в OBS. Калибровка и зеркало доступны на телефоне.</p>
          <p v-else-if="connected">
            <span v-if="!storageError">Можно закрыть эту вкладку. </span>
            На телефоне оставьте страницу открытой.
          </p>
          <p v-else>{{ state.viewer ? 'Если связь не появится, проверьте общую сеть Wi-Fi и повторите на телефоне.' : 'Телефон готов. Ждём источник OBS.' }}</p>
          <button class="soft" @click="ask('phone')"><Unplug /> Отключить телефон</button>
        </template>
        <template v-else-if="state.resumable">
          <p>Телефон может вернуться в течение двух минут. Если нужен новый QR или другой телефон, сначала отзовите доступ.</p>
          <button class="soft" @click="ask('phone')"><Unplug /> Отозвать доступ телефона</button>
        </template>
        <Invite v-else-if="invitation" :url="invitation" :seconds="seconds" @cancel="send({ type: 'revoke', role: 'phone' })" />
        <template v-else-if="seconds > 0">
          <p>Прежний QR действует ещё {{ seconds }} с. Чтобы показать новый, отмените прежний.</p>
          <button class="soft" @click="send({ type: 'revoke', role: 'phone' })">Отменить QR</button>
        </template>
        <template v-else-if="!studio || ready">
          <p v-if="expired">Время вышло. Получите новый QR-код.</p>
          <p v-else>Подключите телефон к той же сети Wi-Fi. Одноразовый QR действует 90 секунд.</p>
          <button :class="studio || state.viewer ? 'primary' : 'soft'" :disabled="preparing" @click="invite">
            <QrCode /> {{ inviteLabel }}
          </button>
        </template>
        <slot v-else name="setup" />
      </section>
      <template v-if="studio">
        <button v-if="!state.viewer && !state.pendingViewer" class="soft" @click="emit('obs')"><MonitorPlay />Настроить OBS</button>
        <p v-if="state.viewer && state.phone && connected && !storageError" class="safe-close">
          Можно закрыть эту вкладку. Оставьте терминал и телефон открытыми.
        </p>
      </template>
    </template>
    <p v-if="error && !hideError" class="error" role="alert">{{ error }}</p>
    <p v-if="!studio" class="safety">
      <LockKeyhole v-if="scene" /><ShieldCheck v-else />
      {{ scene ? 'Не показывайте QR и ссылку OBS в эфире.' : 'Камера остаётся на телефоне. В OBS идут только параметры мимики.' }}
    </p>
  </section>
  <dialog ref="confirm" class="pair-confirm" aria-labelledby="confirm-title">
    <h2 id="confirm-title">{{ actions[action][0] }}</h2>
    <p>{{ actions[action][1] }}</p>
    <div class="row">
      <button class="soft" autofocus @click="dialog?.close()">Отмена</button>
      <button class="danger" @click="confirm">{{ actions[action][2] }}</button>
    </div>
  </dialog>
</template>
