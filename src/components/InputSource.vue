<script setup lang="ts">
import { computed } from 'vue'
import { Camera, CameraOff, ChevronDown, Mic, MicOff, Monitor, Pause, Play, RefreshCw, Smartphone, X } from '@lucide/vue'
import { resolutions, type DeviceSettings } from '../core/devices'
import type { SessionView } from '../core/session'

const props = defineProps<{
  view: SessionView
  error: string
  devices: MediaDeviceInfo[]
  selection: DeviceSettings
  listError: string
  locked: boolean
  transmitting: boolean
  activeLabel: string
  phone: boolean
}>()
const emit = defineEmits<{
  demo: []
  toggle: []
  refresh: []
  select: [key: keyof DeviceSettings, value: string]
  phone: [enabled: boolean]
}>()

const audio = computed(() => props.view.mode === 'voice')
const deviceKey = computed(() => audio.value ? 'microphone' : 'camera')
const options = computed(() => props.devices.filter(device =>
  device.deviceId && device.kind === (audio.value ? 'audioinput' : 'videoinput')))
const selected = computed(() => props.selection[deviceKey.value])
const missing = computed(() => selected.value && !options.value.some(d => d.deviceId === selected.value))
const pending = computed(() => props.view.source === 'requesting')
const live = computed(() => props.view.source === 'microphone' || props.view.source === 'camera')
const demo = computed(() => props.view.source === 'demo')
const label = computed(() => {
  if (pending.value) return 'Отменить запрос'

  const name = audio.value ? 'микрофон' : 'камеру'
  return (live.value ? 'Выключить ' : 'Включить ') + name
})

function select(key: keyof DeviceSettings, event: Event) {
  emit('select', key, (event.target as HTMLSelectElement).value)
}
</script>

<template>
  <section class="source" aria-labelledby="input-title">
    <div class="section-title">
      <h2 id="input-title">Источник</h2>
      <button class="demo-toggle" :aria-pressed="demo" :disabled="locked"
        :title="demo ? 'Остановить демо' : 'Включить демо'" @click="emit('demo')">
        <Pause v-if="demo" aria-hidden="true" />
        <Play v-else aria-hidden="true" />
        Демо
      </button>
    </div>

    <div class="inputs" role="group" aria-label="Устройство ввода">
      <button :disabled="locked" :aria-pressed="!phone" @click="emit('phone', false)"><Monitor />Компьютер</button>
      <button :disabled="locked" :aria-pressed="phone" @click="emit('phone', true)"><Smartphone />Телефон</button>
    </div>
    <slot />
    <div v-if="!phone" class="device-row" :class="{ video: !audio }">
      <label class="picker">
        <span>{{ audio ? 'Микрофон' : 'Камера' }}</span>
        <select :value="selected" :aria-label="audio ? 'Микрофон' : 'Камера'" :disabled="pending || locked || transmitting"
          :title="transmitting ? 'Для смены устройства остановите вывод в OBS' : activeLabel || 'После выдачи разрешения появятся названия устройств'"
          @change="select(deviceKey, $event)">
          <option v-if="transmitting && live" :value="selected">{{ activeLabel }}</option>
          <template v-else>
            <option value="">{{ live && !selected && activeLabel ? activeLabel : 'По умолчанию' }}</option>
            <option v-if="missing" :value="selected">{{ activeLabel || 'Нет в списке' }}</option>
            <option v-for="(device, i) of options" :key="device.deviceId" :value="device.deviceId">
              {{ device.label || (audio ? 'Микрофон ' : 'Камера ') + (i + 1) }}
            </option>
          </template>
        </select>
        <ChevronDown aria-hidden="true" />
      </label>
      <label v-if="!audio" class="picker">
        <span>Разрешение</span>
        <select aria-label="Разрешение камеры" :value="selection.resolution" :disabled="pending || locked || transmitting"
          :title="transmitting ? 'Остановите вывод в OBS для смены разрешения' : 'Запрашиваемый размер. Фактический указан на сцене.'"
          @change="select('resolution', $event)">
          <option v-for="size of resolutions" :key="size" :value="size">{{ size.replace('x', '×') }}</option>
        </select>
        <ChevronDown aria-hidden="true" />
      </label>
    </div>

    <button v-if="!phone" class="device-toggle" :class="{ live, pending }" :disabled="locked" @click="emit('toggle')">
      <X v-if="pending" aria-hidden="true" />
      <component :is="audio ? (live ? MicOff : Mic) : (live ? CameraOff : Camera)" v-else aria-hidden="true" />
      {{ label }}
    </button>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="listError && !phone" class="error">
      {{ listError }}
      <button aria-label="Обновить список" @click="emit('refresh')"><RefreshCw aria-hidden="true" /></button>
    </p>
  </section>
</template>
