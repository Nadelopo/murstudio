<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { Check, Copy, MonitorPlay, X } from '@lucide/vue'
import type { Source } from '../core/session'

const props = defineProps<{
  source: Source
  label: string
  available: boolean
  viewers: number
  active: boolean
  busy: boolean
  starting: boolean
  error: string
}>()
const emit = defineEmits<{ start: [code: string]; stop: []; green: [] }>()
const sheet = useTemplateRef('sheet')
const address = useTemplateRef('address')
const url = location.origin + '/obs'
const copied = ref(false)
const manual = ref(false)
const code = ref('')
const device = computed(() => props.source === 'camera' || props.source === 'microphone')
const ready = computed(() => (props.source === 'demo' || (device.value && !!props.label && /^\d{6}$/.test(code.value))))

function showModal() {
  copied.value = manual.value = false
  code.value = ''
  sheet.value?.showModal()
}

function close() {
  sheet.value?.close()
}

async function copy() {
  try {
    await navigator.clipboard.writeText(url)
    copied.value = true
    manual.value = false
  } catch {
    address.value?.select()
    manual.value = true
  }
}

function start() {
  if (!ready.value || props.busy || !props.available) return

  emit('start', code.value)
  code.value = ''
}

defineExpose({ showModal, close })
</script>

<template>
  <dialog ref="sheet" class="sheet output-sheet" aria-labelledby="obs-title" @click.self="close" @close="code = ''">
    <div>
      <div class="section-title">
        <h2 id="obs-title">Вывод в OBS</h2>
        <button class="reset" aria-label="Закрыть" @click="close"><X aria-hidden="true" /></button>
      </div>
      <p>Добавьте в OBS источник «Браузер». Вставьте адрес, задайте 1080 × 1080 и 30 FPS. Фон прозрачный.</p>
      <div class="obs-url">
        <input ref="address" :value="url" aria-label="Адрес для OBS" readonly @click="address?.select()" />
        <button aria-label="Скопировать адрес" title="Скопировать адрес" @click="copy">
          <Check v-if="copied" aria-hidden="true" />
          <Copy v-else aria-hidden="true" />
        </button>
      </div>
      <div class="connections" :class="{ connected: available && viewers }" role="status">
        <span v-if="!available">Нет связи с сервером. Проверьте окно pnpm start.</span>
        <span v-else-if="manual">Нажмите Ctrl+C, чтобы скопировать адрес</span>
        <span v-else-if="copied">Адрес скопирован</span>
        <span v-else-if="viewers">Подключено источников · {{ viewers }}</span>
        <span v-else>Ожидание подключения</span>
      </div>
      <div class="output-info">
        <h3 v-if="!available && (active || starting)">Состояние вывода неизвестно</h3>
        <h3 v-else>{{ active ? 'Вывод включён' : starting ? 'Запускаем вывод…' : 'Работа в фоне' }}</h3>
        <p v-if="!available && (active || starting)">Для остановки фонового захвата нажмите Ctrl+C в терминале pnpm start.</p>
        <p v-else-if="active || starting">
          Оставьте открытыми источник в OBS и терминал pnpm start. Эту вкладку можно закрыть после подключения.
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
        <p v-else-if="source === 'demo'">В эфир пойдёт демо без камеры и микрофона. Оставьте открытыми источник в OBS и терминал pnpm start. Панель можно закрыть.</p>
        <p v-else>Включите камеру, микрофон или демо в панели управления.</p>
      </div>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button v-if="active || starting" class="device-toggle live" :disabled="active && busy" @click="emit('stop')">
        {{ active ? 'Остановить вывод' : 'Отменить запуск' }}
      </button>
      <button v-else class="device-toggle" :disabled="!available || !ready || busy" @click="start">
        <MonitorPlay aria-hidden="true" />Включить вывод
      </button>
      <button class="calibrate" aria-label="Зелёный фон" @click="emit('green')">Зелёный фон <kbd>F</kbd></button>
    </div>
  </dialog>
</template>
