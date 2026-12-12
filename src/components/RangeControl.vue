<script setup lang="ts">
import { computed } from 'vue'

const model = defineModel<number>({ required: true })
const props = defineProps<{
  label: string
  name?: string
  min: number
  max: number
  unit?: string
}>()

const value = computed(() => String(model.value).replace('-', '−') + (props.unit ? ' ' + props.unit : ''))
const fill = computed(() => (model.value - props.min) / (props.max - props.min) * 100 + '%')
</script>

<template>
  <label class="range-control">
    <span class="range-label">
      {{ label }}
      <span>{{ value }}</span>
    </span>
    <input
      v-model.number="model"
      type="range"
      :aria-label="name ?? label"
      :aria-valuetext="value"
      :min="min"
      :max="max"
      :style="{ '--fill': fill }"
    />
  </label>
</template>
