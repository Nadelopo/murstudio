<script setup lang="ts">
import { computed } from 'vue'
import { ChevronDown, RefreshCcw, Smile, VideoOff } from '@lucide/vue'
import { resolutions } from '../../src/core/devices'
import type { CameraChoice } from '../shared/phoneControls'
import type { Owner } from './owner'

const props = defineProps<{ owner: Owner; bridging?: boolean }>()
const { camera, active, previewFailed, previewReady, state, operate, changeCamera } = props.owner
const running = computed(() => camera.value && !['off', 'error', 'loading'].includes(camera.value.state))
const cutout = computed(() => active.value?.mode === 'cutout')

function label(choice: CameraChoice, index: number) {
  const name = choice === 'front' ? 'Фронтальная' : choice === 'back' ? 'Основная' : 'Камера'
  return name + ' ' + (index + 1)
}

function choose(event: Event, field: 'index' | 'resolution') {
  if (!camera.value) return
  const input = event.target as HTMLSelectElement
  const { selected, resolution } = camera.value
  changeCamera(field === 'index' ? Number(input.value) : selected, field === 'resolution' ? input.value : resolution)
  // Не показываем новое устройство до ответа от телефона.
  input.value = field === 'index' ? String(selected) : resolution
}
</script>

<template>
  <template v-if="previewFailed">
    <p class="error">Нет связи с телефоном для настройки. Проверьте общую сеть и доступ браузера к ней.</p>
    <button class="soft" @click="owner.retryPreview"><RefreshCcw /> Повторить связь с ПК</button>
  </template>
  <p v-else-if="!previewReady || !camera">Проверяем связь. На телефоне нажмите «Включить камеру». Если связи нет, обновите обе страницы.</p>
  <template v-else-if="camera.state === 'error' || camera.state === 'off'">
    <p v-if="camera.state === 'error'" class="error">Камера недоступна. На телефоне проверьте разрешение и нажмите «Включить камеру» ещё раз.</p>
    <p v-else>Камера выключена. Нажмите «Включить камеру» на телефоне. Дальше всё настраивается здесь.</p>
    <button type="button" class="soft" @click="operate('winkTest')"><Smile /> Подмигнуть</button>
  </template>
  <template v-else-if="camera.state === 'loading'">
    <p>Подключаем камеру телефона…</p>
    <button class="soft" @click="operate('stopCamera')"><VideoOff /> Отменить включение</button>
  </template>
  <template v-else-if="running">
    <div class="device-row video">
      <label class="picker">
        <span>Камера</span>
        <select aria-label="Камера телефона" :value="camera.selected" @change="choose($event, 'index')">
          <option value="-1">Фронтальная (авто)</option>
          <option v-for="(choice, i) of camera.choices" :key="i" :value="i">{{ label(choice, i) }}</option>
        </select>
        <ChevronDown aria-hidden="true" />
      </label>
      <label class="picker">
        <span>Разрешение</span>
        <select aria-label="Разрешение камеры телефона" :value="camera.resolution" @change="choose($event, 'resolution')">
          <option v-for="size of resolutions" :key="size" :value="size">{{ size.replace('x', '×') }}</option>
        </select>
        <ChevronDown aria-hidden="true" />
      </label>
    </div>
    <p v-if="camera.state === 'frozen'" class="error">Кадр завис. Проверьте камеру телефона.</p>
    <p v-else-if="camera.state === 'searching'">Лицо не видно. Посмотрите в камеру.</p>
    <p v-else-if="cutout && !camera.allowed">Разрешена только мимика. Для вырезов выключите камеру и на телефоне выберите «Включить камеру».</p>
    <p v-else-if="cutout && camera.unsupported">Вырезы недоступны на этом устройстве. Идёт рисованная мимика.</p>
    <p v-if="bridging" class="safe-close">Вывод через студию. Оставьте вкладку открытой.</p>
    <p v-else-if="state?.failed">Нет прямой связи с OBS. Проверьте общую сеть и повторите подключение.</p>
    <button class="soft" @click="operate('stopCamera')"><VideoOff /> Выключить камеру</button>
  </template>
  <p v-if="owner.commandFailed.value" class="error" role="alert">Команда не отправлена. Проверьте связь и повторите.</p>
</template>
