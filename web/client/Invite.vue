<script setup lang="ts">
import { onMounted, onUnmounted, useTemplateRef, watch } from 'vue'
import QRCode from 'qrcode'
import { Ban } from '@lucide/vue'

const props = defineProps<{ url: string; seconds: number }>()
defineEmits<{ cancel: [] }>()
const canvas = useTemplateRef('canvas')
const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
onMounted(() => {
  watch(() => props.url, url => {
    if (!url || !canvas.value) return
    void QRCode.toCanvas(canvas.value, url, {
      errorCorrectionLevel: 'M', margin: 4, width: 360,
      color: { dark: '#1d1730', light: '#ffffff' },
    })
  }, { immediate: true })
})
onUnmounted(() => {
  if (canvas.value) canvas.value.width = 0
})
</script>

<template>
  <div class="qr">
    <canvas ref="canvas" aria-label="Одноразовый QR-код для телефона" />
    <div>
      <strong>Ещё {{ seconds }} с</strong>
      <p v-if="local">На localhost QR работает только на этом ПК. Для телефона нужен домен с HTTPS.</p>
      <p v-else>Сканируйте камерой телефона. Откройте ссылку и нажмите «Подключиться».</p>
      <button class="text-action" type="button" @click="$emit('cancel')"><Ban /> Отменить QR</button>
    </div>
  </div>
</template>
