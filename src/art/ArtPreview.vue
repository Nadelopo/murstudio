<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { defaults } from '../core/settings'
import type { Mode } from '../core/session'
import { cat, wear } from '../scene/character'
import { createStudio } from '../studio'
import { artBox, stageBox } from './geometry'
import type { CustomCharacter } from './model'

const props = defineProps<{
  character: CustomCharacter
  mode: Mode | 'edit'
}>()
const host = useTemplateRef('host')
const failed = ref(false)
let studio: ReturnType<typeof createStudio>

onMounted(() => {
  // У SVG в примерке собственная область ID для градиентов, век и масок.
  const scope = host.value!.attachShadow({ mode: 'open' })
  scope.innerHTML = cat
  const root = scope.querySelector('svg')!
  root.style.display = 'block'
  root.style.width = '100%'
  root.style.height = '100%'
  studio = createStudio(root, defaults(), {
    status() {}, level() {}, tracking() {}, calibrated() {}, metrics() {}, frozen() {},
    demoError() { failed.value = true },
  })
  watch([() => props.mode, () => props.character], ([mode, value]) => {
    failed.value = false
    studio.session.stop()
    wear(root, value)
    studio.scene.clear()
    const { x, y, width, height } = mode === 'edit' ? artBox(value) : stageBox
    root.setAttribute('viewBox', [x, y, width, height].join(' '))
    if (mode !== 'edit') {
      studio.session.switchMode(mode)
      studio.session.demo()
    }
  }, { deep: true, immediate: true })
})

onBeforeUnmount(() => studio.dispose())
</script>

<template>
  <div ref="host" class="art-preview" />
  <p v-if="failed" role="alert">Демонстрационные кадры недоступны. Выберите другой режим.</p>
</template>

<style scoped>
.art-preview { width: 100%; height: 100%; pointer-events: none; }
</style>
