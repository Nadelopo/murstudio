<script setup lang="ts">
import { Activity } from '@lucide/vue'
import type { Metrics } from '../core/metrics'

defineProps<{ stats: Metrics; camera: boolean }>()
</script>

<template>
  <div class="performance" aria-label="Показатели сцены">
    <span title="Частота обновления сцены"><Activity aria-hidden="true" />{{ stats.fps || '—' }} FPS</span>
    <span v-if="camera" title="От получения кадра до результата трекера">{{ stats.latency ?? '—' }} мс</span>
    <span v-if="camera && stats.width" title="Фактическое разрешение">{{ stats.width }}×{{ stats.height }}</span>
  </div>
</template>
