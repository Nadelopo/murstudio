<script setup lang="ts">
import { computed, onMounted, useTemplateRef, watch } from 'vue'
import QRCode from 'qrcode'
import { Ban, X, ZoomIn } from '@lucide/vue'

const props = defineProps<{
  url: string
  seconds: number
}>()
defineEmits<{ cancel: [] }>()
const canvas = useTemplateRef('canvas')
const enlarged = useTemplateRef('enlarged')
const dialog = useTemplateRef('dialog')
const local = computed(() => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(props.url).hostname))

onMounted(() => {
  watch(() => props.url, url => {
    if (!url || !canvas.value) return

    QRCode.toCanvas(canvas.value, url, {
      errorCorrectionLevel: 'M', margin: 4, width: 440,
      color: { dark: '#1d1730', light: '#ffffff' },
    })
  }, { immediate: true })
})

function enlarge() {
  const full = enlarged.value
  if (!full || !canvas.value) return

  full.getContext('2d')!.drawImage(canvas.value, 0, 0)
  dialog.value?.showModal()
}
</script>

<template>
  <div class="qr">
    <button class="zoom" type="button" aria-label="Увеличить QR-код" aria-haspopup="dialog" @click="enlarge">
      <canvas ref="canvas" aria-label="Одноразовый QR-код для телефона" />
      <ZoomIn aria-hidden="true" />
    </button>
    <div>
      <strong>Ещё {{ seconds }} с</strong>
      <p v-if="local">На localhost QR работает только на этом ПК. Для телефона нужен домен с HTTPS.</p>
      <p v-else>Сканируйте камерой телефона. Откройте ссылку и нажмите «Подключиться».</p>
      <button class="text-action" type="button" @click="$emit('cancel')"><Ban /> Отменить QR</button>
    </div>
  </div>
  <dialog ref="dialog" class="scan-dialog" aria-label="QR-код для подключения" @click.self="dialog?.close()">
    <div>
      <strong>Ещё {{ seconds }} с</strong>
      <button aria-label="Закрыть QR-код" @click="dialog?.close()"><X /></button>
    </div>
    <canvas ref="enlarged" width="440" height="440" />
    <p>Откройте ссылку на телефоне. Сверьте фразу перед подтверждением.</p>
  </dialog>
</template>

<style scoped>
.qr .zoom { display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; width: 100%; padding: 0; position: relative; margin: 0; cursor: zoom-in; }
.zoom svg { position: absolute; width: 18px; height: 18px; bottom: 1px; right: 1px; background: white; color: #6926c7; }
.scan-dialog {
  width: min(94vw, 72dvh, 500px);
  padding: clamp(12px, 3vw, 24px);
  margin: auto;
  border-radius: 22px;
  border: none;
  color: #211b36;
  font-size: 19px;
  box-shadow: 0 24px 80px #1e113e45;
}
.scan-dialog::backdrop { background: #2107466b; backdrop-filter: blur(5px); }
.scan-dialog > div { display: flex; align-items: center; justify-content: space-between; }
.scan-dialog button { min-width: 36px; min-height: 36px; }
.scan-dialog p { font-size: 16px; }
.scan-dialog canvas { width: 100%; display: block; image-rendering: pixelated; }
</style>
