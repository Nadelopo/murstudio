<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { Check, Copy, MonitorPlay, RefreshCcw, Trash2, Unplug, X } from '@lucide/vue'
import type { Source } from '../core/session'
import type { Owner } from '../../web/client/owner'
import Decisions from '../../web/client/Decisions.vue'

const props = defineProps<{
  owner: Owner
  legacy: boolean
  migrate: boolean
  uncertain: boolean
  repeatLabel: string
  source: Source
  label: string
  available: boolean
  viewers: number
  active: boolean
  busy: boolean
  starting: boolean
  stopping: boolean
  error: string
}>()
const emit = defineEmits<{
  start: [code: string]
  stop: []
  green: []
  access: [legacy: boolean]
  retry: []
  visible: [open: boolean]
}>()
const { source: privateUrl, state, send, storageError, error: serverError, waiting, active: sceneSource } = props.owner
const sheet = useTemplateRef('sheet')
const address = useTemplateRef('address')
const url = computed(() => props.legacy ? location.origin + '/obs' : state.value ? privateUrl.value : '')
const action = ref<'rotate' | 'revoke' | 'delete'>()
const confirmation = {
  rotate: 'Перевыпустить',
  revoke: 'Отозвать',
  delete: 'Удалить навсегда',
}
const phone = computed(() => sceneSource.value?.source === 'phone')
const online = computed(() => props.available && (props.legacy || (!!state.value && !!props.owner.access.value)))
const unknown = computed(() => props.uncertain || (!props.available && (props.active || props.starting)))
const copied = ref(false)
const manual = ref(false)
const code = ref('')
const visible = ref(false)
const device = computed(() => props.source === 'camera' || props.source === 'microphone')
const ready = computed(() => (props.source === 'demo' || (device.value && !!props.label && /^\d{6}$/.test(code.value))))

watch([url, props.owner.access, () => props.owner.scene.value?.scene, () => !!state.value], () => {
  copied.value = manual.value = false
  action.value = undefined
  code.value = ''
})

function confirmAction() {
  if (!action.value || !state.value || !props.owner.access.value) return

  send(action.value === 'revoke' ? { type: 'revoke', role: 'viewer' } : { type: action.value })
  action.value = undefined
}

function showModal() {
  action.value = undefined
  copied.value = manual.value = false
  code.value = ''
  sheet.value?.showModal()
  visible.value = true
  emit('visible', true)
}

function closed() {
  code.value = ''
  visible.value = false
  emit('visible', false)
}

function close() {
  sheet.value?.close()
}

async function copy() {
  const text = url.value
  try {
    await navigator.clipboard.writeText(text)
    if (text !== url.value) return
    copied.value = true
    manual.value = false
  } catch {
    address.value?.select()
    manual.value = true
  }
}

function start() {
  if (!ready.value || props.busy || !online.value || phone.value) return

  emit('start', code.value)
  code.value = ''
}

defineExpose({ showModal, close })
</script>

<template>
  <dialog ref="sheet" class="sheet output-sheet" aria-labelledby="obs-title" @click.self="close" @close="closed">
    <div>
      <div class="section-title">
        <h2 id="obs-title">Вывод в OBS</h2>
        <button class="reset" aria-label="Закрыть" @click="close"><X aria-hidden="true" /></button>
      </div>
      <p v-if="migrate">У вас открыт старый /obs. Замените URL в свойствах этого источника и подтвердите просмотр здесь.</p>
      <p v-else>Добавьте в OBS источник «Браузер». Вставьте адрес, задайте 1080 × 1080 и 30 FPS. Фон прозрачный.</p>
      <div v-if="url" class="obs-url">
        <input ref="address" :value="url" aria-label="Адрес для OBS" readonly @click="address?.select()" />
        <button aria-label="Скопировать адрес" title="Скопировать адрес" @click="copy">
          <Check v-if="copied" aria-hidden="true" />
          <Copy v-else aria-hidden="true" />
        </button>
      </div>
      <div class="connections" :class="{ connected: online && viewers }" role="status">
        <span v-if="waiting">Готовим сцену…</span>
        <span v-else-if="!available">Нет связи с сервером. Проверьте окно pnpm start.</span>
        <span v-else-if="manual">Нажмите Ctrl+C, чтобы скопировать адрес</span>
        <span v-else-if="copied">Адрес скопирован</span>
        <span v-else-if="legacy && viewers">Подключено источников · {{ viewers }}</span>
        <span v-else-if="state?.viewer">Источник подключён. Ссылка закреплена за этим браузером OBS.</span>
        <span v-else-if="state?.bound">Откройте тот же источник «Браузер» в OBS.</span>
        <span v-else-if="state?.hasLink && !url">Копии действующей ссылки нет. Восстановите доступ или нажмите «Перевыпустить».</span>
        <span v-else-if="state && !url">Создайте новую ссылку, чтобы подключить OBS.</span>
        <span v-else>Ожидание подключения</span>
      </div>
      <template v-if="!legacy">
        <Decisions v-if="visible" :owner="owner" />
        <p v-if="serverError" class="error" role="alert">{{ serverError }}</p>
        <button v-if="!state && !waiting" class="calibrate" @click="owner.open">Возобновить управление</button>
        <div v-if="storageError" class="error" role="alert">
          Доступ к сцене не сохранён. Оставьте вкладку открытой. {{ storageError }}
          <button @click="owner.retryStorage">Сохранить доступ</button>
        </div>
        <div v-if="action" class="output-actions">
          <strong v-if="action === 'delete'">Удалить сцену? Телефон и OBS отключатся. Ссылка перестанет работать. Отменить удаление нельзя.</strong>
          <strong v-else>Прежний источник отключится. Продолжить?</strong>
          <button @click="action = undefined">Отмена</button>
          <button :disabled="busy" @click="confirmAction">{{ confirmation[action] }}</button>
        </div>
        <div v-else-if="state" class="output-actions">
          <template v-if="state.hasLink">
            <button @click="action = 'rotate'"><RefreshCcw />Перевыпустить</button>
            <button @click="action = 'revoke'"><Unplug />Отозвать ссылку</button>
          </template>
          <button v-else @click="send({ type: 'rotate' })">Создать ссылку OBS</button>
          <button class="remove" @click="action = 'delete'"><Trash2 />Удалить сцену</button>
        </div>
      </template>
      <p v-if="stopping" class="output-info" role="status">Завершаем фоновый процесс. Дождитесь остановки перед повторным запуском.</p>
      <p v-else-if="phone" class="output-info">Нажмите «Включить камеру» на телефоне. Выберите «Мимика» или «Живое лицо» и откалибруйте камеру на ПК. Оставьте терминал и страницу телефона открытыми.</p>
      <div v-else class="output-info">
        <h3 v-if="unknown">Состояние вывода неизвестно</h3>
        <h3 v-else>{{ active ? 'Вывод включён' : starting ? 'Запускаем вывод…' : 'Работа в фоне' }}</h3>
        <p v-if="unknown">Для остановки фонового захвата нажмите Ctrl+C в терминале pnpm start.</p>
        <p v-else-if="active || starting">
          Оставьте открытыми источник в OBS и терминал pnpm start.
          <span v-if="!storageError">Эту вкладку можно закрыть после подключения.</span>
        </p>
        <template v-else-if="device">
          <p v-if="!label">Браузер не передал имя устройства. Выберите его в списке и повторите подключение.</p>
          <template v-else>
            <p>После закрытия вкладки {{ source === 'camera' ? 'камера' : 'микрофон' }}
              «{{ label }}» продолжит работать в фоне. Для остановки вернитесь в панель или завершите pnpm start.</p>
            <label class="code-field">
              Код из терминала
              <input v-model.trim="code" inputmode="numeric" maxlength="6" placeholder="000000"
                autocomplete="off" spellcheck="false" aria-label="Код из терминала" @keydown.enter.prevent="start" />
            </label>
          </template>
        </template>
        <p v-else-if="source === 'demo'">В эфир пойдёт демо без камеры и микрофона. Оставьте открытыми источник в OBS и терминал pnpm start.</p>
        <p v-else>Включите камеру, микрофон или демо в панели управления.</p>
      </div>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button v-if="stopping" class="device-toggle live" disabled>Останавливаем вывод…</button>
      <button v-else-if="active || starting" class="device-toggle live" :disabled="active && busy" @click="emit('stop')">
        {{ active ? 'Остановить вывод' : 'Отменить запуск' }}
      </button>
      <button v-else-if="error && source === 'stopped' && !phone" class="device-toggle" :disabled="!online || busy" @click="emit('retry')">
        <RefreshCcw aria-hidden="true" />{{ repeatLabel }}
      </button>
      <button v-else-if="!phone" class="device-toggle" :disabled="!online || !ready || busy" @click="start">
        <MonitorPlay aria-hidden="true" />Включить вывод
      </button>
      <button class="calibrate" aria-label="Зелёный фон" @click="emit('green')">Зелёный фон <kbd>F</kbd></button>
      <details v-if="!active && !busy && !phone" class="compatibility" :open="legacy">
        <summary>{{ legacy ? 'Открытый локальный вывод' : 'Совместимость со старым /obs' }}</summary>
        <p>В старом режиме вывод доступен всем на этом ПК. Для телефона и своих рисунков нужна приватная ссылка.</p>
        <button class="calibrate" @click="emit('access', !legacy)">
          {{ legacy ? 'Перейти на приватную ссылку' : 'Использовать открытый /obs' }}
        </button>
      </details>
    </div>
  </dialog>
</template>

<style scoped>
.output-actions { display: flex; flex-wrap: wrap; gap: 8px 18px; margin: 10px 0; font-size: 14px; }
.output-actions button { padding: 5px 0; color: #6926c7; font-weight: 720; gap: 6px; background: transparent; }
.output-actions svg { width: 16px; height: 16px; }
.output-actions .remove { color: #a42a43; }
.compatibility { margin-top: 16px; color: #645e79; font-size: 14px; }
.compatibility summary { cursor: pointer; }
.compatibility p { margin: 8px 0 0; font-size: 14px; }
</style>
