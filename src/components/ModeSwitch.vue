<script setup lang="ts">
import { Mic, ScanFace, ScanEye } from '@lucide/vue'
import type { Mode } from '../core/session'

defineProps<{ mode: Mode }>()
defineEmits<{ select: [mode: Mode] }>()

const modes = [
  { id: 'voice', icon: Mic, title: 'Голос', tip: 'Voice · Анимация от микрофона' },
  { id: 'avatar', icon: ScanFace, title: 'Мимика', tip: 'Avatar · Рисованная мимика по камере' },
  { id: 'cutout', icon: ScanEye, title: 'Живое лицо', tip: 'Face Cutout · Глаза и рот из видео' },
] as const
</script>

<template>
  <div class="modes" role="group" aria-label="Режим анимации">
    <button
      v-for="item in modes"
      :key="item.id"
      :aria-pressed="mode === item.id"
      :title="item.tip"
      @click="$emit('select', item.id)"
    >
      <component :is="item.icon" aria-hidden="true" />
      {{ item.title }}
    </button>
  </div>
</template>
