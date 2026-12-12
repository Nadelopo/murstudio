<script setup lang="ts">
import { onMounted, useTemplateRef, watch } from 'vue'
import type { CharacterId } from '../../src/core/characters'
import { cat, dress } from '../../src/scene/character'
import { createScene } from '../../src/scene/render'

const props = defineProps<{ character: CharacterId }>()
const host = useTemplateRef('host')
onMounted(() => {
  const root = host.value!.querySelector('svg')!
  const scene = createScene(root)
  watch(() => props.character, id => {
    dress(root, id)
    scene.clear()
  }, { immediate: true })
})
</script>

<template>
  <div ref="host" class="avatar" v-html="cat" />
</template>
