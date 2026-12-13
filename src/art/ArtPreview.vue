<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { defaults } from '../core/settings'
import type { Mode } from '../core/session'
import { cat, wear } from '../scene/character'
import { createStudio } from '../studio'
import { artBox, stageBox } from './geometry'
import type { CustomCharacter } from './model'
import { geometryFor, type Role } from '../svg-face/bindings'
import { clickTarget } from '../svg-face/suggestions'
import { poses, type Pose } from '../svg-face/poses'

const props = defineProps<{
  character: CustomCharacter
  mode: Mode | 'edit'
  picking?: Role
  highlight?: string[]
  precise?: boolean
  pose?: Pose
}>()
const emit = defineEmits<{ pick: [key: string] }>()
const host = useTemplateRef('host')
const failed = ref(false)
const hover = ref('')
let studio: ReturnType<typeof createStudio>

function target(event: MouseEvent) {
  const { character, picking } = props
  if (!picking || character.version !== 2) {
    return ''
  }
  const layer = character.layers[0]
  for (const element of event.composedPath()) {
    if (!(element instanceof SVGElement) || !element.dataset.svgPath) continue

    const key = element.dataset.svgPath
    return props.precise ? key : clickTarget(layer, picking, key)?.path.join('.') ?? ''
  }
  return ''
}

function choose(event: MouseEvent) {
  const key = target(event)
  if (key) {
    emit('pick', key)
  }
}

function outline(root: SVGSVGElement) {
  const vector = root.querySelector('svg[data-art]')
  if (!vector || props.character.version !== 2) return

  vector.querySelector('[data-highlight]')?.remove()
  const paths = new Set(props.highlight)
  if (hover.value) {
    paths.add(hover.value)
  }
  if (!paths.size) return

  const svg = 'http://www.w3.org/2000/svg'
  const overlay = document.createElementNS(svg, 'g')
  overlay.setAttribute('data-highlight', '')
  overlay.setAttribute('pointer-events', 'none')
  const layer = props.character.layers[0]
  const index = geometryFor(layer)
  for (const key of paths) {
    const box = index.get(key)?.alternate
    if (!box) continue

    const { x, y, angle, width } = box
    const height = Math.max(box.height, layer.height * .025)
    for (const border of [true, false]) {
      const rect = document.createElementNS(svg, 'rect')
      rect.setAttribute('transform', 'translate(' + x + ' ' + y + ') rotate(' + angle + ')')
      rect.setAttribute('x', String(-width / 2))
      rect.setAttribute('y', String(-height / 2))
      rect.setAttribute('width', String(width))
      rect.setAttribute('height', String(height))
      rect.setAttribute('vector-effect', 'non-scaling-stroke')
      rect.setAttribute('stroke', border ? '#fff' : '#7423de')
      rect.setAttribute('stroke-width', border ? '5' : '2.5')
      rect.setAttribute('fill', border ? 'none' : '#8b50ff33')
      overlay.append(rect)
    }
  }
  vector.append(overlay)
}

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
  watch([() => props.mode, () => props.character, () => props.picking, () => props.pose],
    ([mode, value, picking, pose]) => {
      failed.value = false
      hover.value = ''
      studio.session.stop()
      // При повторном выборе нужен исходный глаз под стандартной чертой.
      wear(root, picking && value.version === 2 ? { ...value, svgFace: { ...value.svgFace, standard: [] } } : value)
      studio.scene.clear()
      const { x, y, width, height } = mode === 'edit' ? artBox(value) : stageBox
      root.setAttribute('viewBox', [x, y, width, height].join(' '))
      if (!picking && pose) {
        studio.scene.pose(poses[pose])
        studio.scene.reactions.follow(poses[pose])
      } else if (!picking && mode !== 'edit') {
        studio.session.switchMode(mode)
        studio.session.demo()
      }
      outline(root)
    }, { immediate: true })
  watch([hover, () => props.highlight], () => outline(root))
})

onBeforeUnmount(() => {
  studio.scene.clear()
  studio.dispose()
})
</script>

<template>
  <div ref="host" class="art-preview" :class="{ picking }" @pointermove="hover = target($event)"
    @pointerleave="hover = ''" @click="choose" />
  <p v-if="failed" role="alert">Демонстрационные кадры недоступны. Выберите другой режим.</p>
</template>

<style scoped>
.art-preview { width: 100%; height: 100%; pointer-events: none; }
.art-preview.picking { cursor: crosshair; pointer-events: auto; }
</style>
