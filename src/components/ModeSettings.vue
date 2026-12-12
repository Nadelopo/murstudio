<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Eye, Focus, RotateCcw, Smile } from '@lucide/vue'
import type { Mode } from '../core/session'
import type { Settings } from '../core/settings'
import RangeControl from './RangeControl.vue'

const settings = defineModel<Settings>({ required: true })
const props = defineProps<{
  mode: Mode
  custom?: boolean
  level: number
  found: boolean
  calibrated: boolean
}>()
defineEmits<{
  reset: []
  calibrate: []
}>()

const titles = {
  voice: 'Настройки голоса',
  avatar: 'Настройки мимики',
  cutout: 'Настройки лица',
}
const selection = ref<'eyes' | 'mouth'>('eyes')
const name = computed(() => selection.value === 'eyes' ? 'глаз' : 'рта')
const mask = computed(() => settings.value[selection.value])
const calibrationHint = computed(() => props.calibrated ? 'Нейтральное положение сохранено' : 'Смотрите прямо, расслабьте лицо')
const bars = computed(() => Math.round(props.level * 18))

watch(() => props.mode, () => { selection.value = 'eyes' })
</script>

<template>
  <section class="settings" aria-labelledby="settings-title">
    <div class="section-title">
      <h2 id="settings-title">{{ titles[mode] }}</h2>
      <button class="reset" title="Сбросить настройки" aria-label="Сбросить настройки" @click="$emit('reset')">
        <RotateCcw aria-hidden="true" />
      </button>
    </div>

    <template v-if="mode === 'voice'">
      <div class="sound">
        <span>Уровень звука</span>
        <div class="level" role="meter" aria-label="Уровень звука" aria-valuemin="0" aria-valuemax="18" :aria-valuenow="bars">
          <span v-for="index in 18" :key="index" :class="{ lit: index <= bars }"></span>
        </div>
      </div>
      <RangeControl v-model="settings.voice.threshold" label="Порог шума" unit="дБ" :min="-75" :max="-10" />
      <RangeControl v-model="settings.voice.sensitivity" label="Чувствительность" unit="%" :min="1" :max="100" />
    </template>

    <template v-else>
      <label class="mirror">
        Зеркально
        <input v-model="settings.face.mirror" type="checkbox" />
      </label>
      <RangeControl v-model="settings.face.smoothing" label="Сглаживание" unit="%" :min="0" :max="100" />
      <div class="calibration">
        <button class="calibrate" :disabled="!found" aria-describedby="hint" @click="$emit('calibrate')">
          <Focus aria-hidden="true" />
          Калибровать
        </button>
        <p id="hint" role="status">{{ calibrationHint }}</p>
      </div>
      <p v-if="mode === 'cutout' && custom" class="address-note">
        Размер и положение вставок задаются в галерее. Выберите своего персонажа и нажмите «Настроить лицо».
      </p>
      <template v-else-if="mode === 'cutout'">
        <div class="masks" role="group" aria-label="Настройка вставок">
          <button :aria-pressed="selection === 'eyes'" @click="selection = 'eyes'">
            <Eye aria-hidden="true" />Глаза
          </button>
          <button :aria-pressed="selection === 'mouth'" @click="selection = 'mouth'">
            <Smile aria-hidden="true" />Рот
          </button>
        </div>
        <RangeControl v-model="mask.size" label="Размер" :name="'Размер ' + name" unit="%" :min="70" :max="130" />
        <RangeControl v-model="mask.x" label="По горизонтали" :name="'Смещение ' + name + ' по горизонтали'" :min="-30" :max="30" />
        <RangeControl v-model="mask.y" label="По вертикали" :name="'Смещение ' + name + ' по вертикали'" :min="-30" :max="30" />
      </template>
    </template>
  </section>
</template>
