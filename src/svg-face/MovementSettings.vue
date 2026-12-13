<script setup lang="ts">
import { computed } from 'vue'
import RangeControl from '../components/RangeControl.vue'
import { defaultMouthHeight, hasActiveBrows, hasActivePupils, type SvgFace } from './bindings'
import type { Pose } from './poses'

const props = defineProps<{ face: SvgFace }>()
const emit = defineEmits<{
  change: [value: SvgFace, pose: Pose]
}>()
const opening = computed(() => props.face.bindings.mouth && !props.face.standard.includes('mouth'))
const pupils = computed(() => hasActivePupils(props.face))
const brows = computed(() => hasActiveBrows(props.face))
const fields = [
  { key: 'height', label: 'Высота открытия', min: 5, max: 100 },
  { key: 'offsetX', label: 'Сдвиг рта по X', min: -50, max: 50 },
  { key: 'offsetY', label: 'Сдвиг рта по Y', min: -50, max: 50 },
] as const

function mouth(key: keyof SvgFace['mouth'], value: number | string) {
  emit('change', { ...props.face, mouth: { ...props.face.mouth, [key]: value } }, 'Открыть рот')
}

function motion(key: 'pupilRange' | 'browSensitivity' | 'gazeSensitivity', percent: number) {
  const brow = props.face.bindings['brow-left'] ? 'Поднять левую бровь' : 'Поднять правую бровь'
  emit('change', { ...props.face, [key]: percent / 100 }, key === 'browSensitivity' ? brow : 'Взгляд вправо')
}
</script>

<template>
  <details v-if="opening || pupils || brows" class="movement">
    <summary>Настроить движение</summary>
    <template v-if="opening">
      <p v-if="face.bindings['mouth-open']">
        При {{ Math.round(defaultMouthHeight * 100) }}% рот открывается на высоту авторского варианта.
        Сдвиг задаётся в процентах ширины рта в покое.
      </p>
      <p v-else>Высота и сдвиг заданы в процентах ширины рта. В покое исходный контур сохраняется.</p>
      <RangeControl v-for="field in fields" :key="field.key" :label="field.label" unit="%"
        :model-value="Math.round(face.mouth[field.key] * 100)" :min="field.min" :max="field.max"
        @update:model-value="mouth(field.key, $event / 100)" />
      <label v-if="!face.bindings['mouth-open']" class="color">Цвет раскрытия
        <input type="color" :value="face.mouth.color" @change="mouth('color', ($event.target as HTMLInputElement).value)" />
      </label>
    </template>
    <template v-if="pupils">
      <RangeControl label="Предел движения зрачков" :model-value="Math.round(face.pupilRange * 100)" unit="%"
        :min="0" :max="100" @update:model-value="motion('pupilRange', $event)" />
      <RangeControl label="Чувствительность взгляда" :model-value="Math.round(face.gazeSensitivity * 100)" unit="%"
        :min="0" :max="200" @update:model-value="motion('gazeSensitivity', $event)" />
      <p>Перед калибровкой смотрите прямо. При моргании зрачки возвращаются к исходному положению.</p>
    </template>
    <RangeControl v-if="brows" label="Чувствительность бровей" :model-value="Math.round(face.browSensitivity * 100)"
      unit="%" :min="0" :max="200" @update:model-value="motion('browSensitivity', $event)" />
  </details>
</template>

<style scoped>
.movement { font-size: 14px; }
summary { color: #6121bb; font-weight: 750; cursor: pointer; }
p { color: #625e76; font-size: 13px; font-weight: 550; margin-top: 8px; }
.movement :deep(.range-control) { display: block; font-size: 14px; margin: 12px 0 0; }
.movement :deep(.range-label) { font-size: 14px; min-height: 23px; }
.color { display: flex; align-items: center; justify-content: space-between; }
.color input { padding: 0; border: 0; background: none; width: 40px; }
</style>
