<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef } from 'vue'
import { cat, dress, wear } from '../scene/character'
import { createScene } from '../scene/render'
import type { Character } from '../art/model'
import { ReactionEngine } from './engine'
import type { ReactionRule } from './rules'

const props = defineProps<{ character: Character }>()
const host = useTemplateRef('host')
let scene: ReturnType<typeof createScene>
let frame: number | undefined

onMounted(() => {
  const shadow = host.value!.attachShadow({ mode: 'open' })
  shadow.innerHTML = cat
  const root = shadow.querySelector('svg')!
  root.style.cssText = 'display:block;width:100%;height:100%'
  scene = createScene(root)
  if (props.character.id === 'custom') {
    wear(root, props.character)
  } else {
    dress(root, props.character.id)
  }
  scene.clear()
})

function stop() {
  if (frame !== undefined) {
    cancelAnimationFrame(frame)
  }
  frame = undefined
  scene.clear()
}

function test(rule: ReactionRule) {
  stop()
  const engine = new ReactionEngine([rule])
  const duration = rule.mode === 'continuous' ? 1400 : Math.max(900, rule.durationMs ?? 300)
  const start = performance.now()
  function step(now: number) {
    const progress = (now - start) / duration
    if (progress >= 1) {
      stop()
      return
    }

    scene.reactions.replay(engine.preview(0, progress))
    frame = requestAnimationFrame(step)
  }
  frame = requestAnimationFrame(step)
}

onBeforeUnmount(stop)
defineExpose({ test, stop })
</script>

<template>
  <div ref="host" class="reaction-preview" />
</template>

<style scoped>
.reaction-preview {
  width: 100%;
  aspect-ratio: 1;
  max-height: 48dvh;
  min-height: 195px;
}
</style>
