<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, toRaw, useTemplateRef } from 'vue'
import { ArrowDownRight, FlipHorizontal2, RotateCcw, RotateCw, Sparkles, Undo2, X } from '@lucide/vue'
import ArtPreview from './ArtPreview.vue'
import ReactionDialog from '../reactions/ReactionDialog.vue'
import type { ReactionRule } from '../reactions/rules'
import { defaultFace, features, type CustomCharacter, type Feature, type Point, type Region } from './model'
import { clamp, dragRegion, nudge, symmetricEye, type Gesture } from './faceEditing'

const props = defineProps<{
  character: CustomCharacter
  busy: boolean
  error: string
}>()
const emit = defineEmits<{
  apply: [value: CustomCharacter]
  close: []
}>()

const modes = [
  { id: 'edit', label: 'Разметка' },
  { id: 'voice', label: 'Голос' },
  { id: 'avatar', label: 'Мимика' },
  { id: 'cutout', label: 'Живое лицо' },
] as const
const fields = [
  { key: 'x', label: 'Положение X, %', min: 0, max: 100 },
  { key: 'y', label: 'Положение Y, %', min: 0, max: 100 },
  { key: 'width', label: 'Ширина, %', min: 2, max: 100 },
  { key: 'height', label: 'Высота, %', min: 2, max: 100 },
  { key: 'angle', label: 'Угол, °', min: -180, max: 180 },
] as const
type Field = typeof fields[number]

const labels = { left: 'Левый глаз', right: 'Правый глаз', mouth: 'Рот' }
const modal = useTemplateRef('modal')
const drawing = useTemplateRef('drawing')
const mode = ref<typeof modes[number]['id']>('edit')
const editing = computed(() => mode.value === 'edit')
const selected = ref<Feature>('left')
const name = ref(props.character.name)
const axes = ['x', 'y'] as const
// Снимки неизменяемы. Перетаскивание не копирует рисунок в историю на каждом кадре.
const draft = shallowRef(toRaw(props.character))
const reactions = ref(false)
const history = shallowRef<CustomCharacter[]>([])
const region = computed(() => draft.value.face[selected.value])
const hasBacking = computed(() => region.value.enabled && !!region.value.backing)
const ratio = computed(() => editing.value ? draft.value.width / draft.value.height : 1)
const invalidName = computed(() => !name.value.trim() || name.value.length > 40 || /[\u0000-\u001f\u007f]/.test(name.value))
const applyDisabled = computed(() => props.busy || invalidName.value)
const vector = computed(() => draft.value.layers[0].kind === 'svg')
const editingHint = computed(() => vector.value
  ? 'Перетаскивайте мышью. Стрелки сдвигают область на 0,1%, с Shift на 1%.'
  : 'Перетащите область или подвиньте её стрелками. С Shift шаг равен 10 пикселям.')
const demoHint = 'Демо без камеры и микрофона. Изменения появятся в эфире после применения.'
const hint = computed(() => editing.value ? editingHint.value : demoHint)

let drag: {
  id: number
  action: Gesture
  feature: Feature
  original: CustomCharacter
  box: DOMRect
  start: Point
} | undefined

function remember(previous: CustomCharacter) {
  history.value = [...history.value.slice(-59), previous]
}

function undo() {
  const previous = history.value.at(-1)
  if (!previous || drag || props.busy) return

  history.value = history.value.slice(0, -1)
  draft.value = previous
}

function changeRules(rules: ReactionRule[]) {
  remember(draft.value)
  draft.value = { ...draft.value, rules }
  reactions.value = false
}

function shortcuts(event: KeyboardEvent) {
  if (event.target instanceof HTMLInputElement || event.isComposing || event.shiftKey) return
  if ((event.ctrlKey || event.metaKey) && event.code === 'KeyZ') {
    event.preventDefault()
    undo()
  }
}

function reset() {
  const { width, height } = draft.value
  remember(draft.value)
  draft.value = { ...draft.value, face: defaultFace(width, height), pivot: { x: .5, y: .5 } }
}

function replace(original: CustomCharacter, feature: Feature, area: Region) {
  return { ...original, face: { ...original.face, [feature]: area } }
}

function change(patch: Partial<Region>, feature = selected.value) {
  const previous = draft.value
  const area = previous.face[feature]
  if (Object.entries(patch).every(([key, value]) => area[key as keyof Region] === value)) return

  remember(previous)
  draft.value = replace(previous, feature, { ...area, ...patch })
}

function reflect() {
  const opposite = selected.value === 'left' ? 'right' : 'left'
  change(symmetricEye(region.value, draft.value.face[opposite]), opposite)
}

function position(area: Region) {
  return {
    left: area.x * 100 + '%',
    top: area.y * 100 + '%',
    width: area.width * 100 + '%',
    height: area.height * 100 + '%',
    transform: 'translate(-50%, -50%) rotate(' + area.angle + 'deg)',
  }
}

function location(event: PointerEvent, box: DOMRect) {
  return { x: event.clientX - box.left, y: event.clientY - box.top }
}

function begin(event: PointerEvent, feature: Feature) {
  if (props.busy || drag || !event.isPrimary || event.button !== 0 || !drawing.value) return

  const button = event.currentTarget as HTMLButtonElement
  const box = drawing.value.getBoundingClientRect()
  const handle = (event.target as Element).closest<HTMLElement>('[data-action]')
  const action = handle?.dataset.action === 'rotate' ? 'rotate' : handle ? 'resize' : 'move'
  button.setPointerCapture(event.pointerId)
  button.focus({ preventScroll: true })
  selected.value = feature
  drag = {
    id: event.pointerId, action, feature, original: draft.value, box, start: location(event, box),
  }
}

function move(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId || props.busy) return

  const { action, feature, original, box, start } = drag
  const area = dragRegion(original.face[feature], action, start, location(event, box), box)
  draft.value = replace(original, feature, area)
}

function finish(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId) return

  const { original, feature } = drag
  if (event.type !== 'pointerup') {
    draft.value = original
  } else if (draft.value.face[feature] !== original.face[feature]) {
    remember(original)
  }
  drag = undefined
}

function adjust(event: KeyboardEvent, feature: Feature) {
  if (!event.key.startsWith('Arrow') || event.metaKey || event.ctrlKey || event.altKey || drag) return

  event.preventDefault()
  selected.value = feature
  const size = vector.value ? { width: 1000, height: 1000 } : draft.value
  change(nudge(region.value, event.key, event.shiftKey ? 10 : 1, size))
}

function fieldValue(field: Field) {
  const value = region.value[field.key]
  return field.key === 'angle' ? Math.round(value * 10) / 10 : Math.round(value * 1000) / 10
}

function setNumber(event: Event, field: Field) {
  const input = event.target as HTMLInputElement
  if (Number.isFinite(input.valueAsNumber)) {
    const value = clamp(input.valueAsNumber, field.min, field.max)
    change({ [field.key]: field.key === 'angle' ? value : value / 100 })
  }
  input.value = String(fieldValue(field))
}

function setPivot(event: Event, key: keyof Point) {
  const input = event.target as HTMLInputElement
  const { pivot } = draft.value
  if (Number.isFinite(input.valueAsNumber)) {
    const value = clamp(input.valueAsNumber / 100, 0, 1)
    if (pivot[key] !== value) {
      remember(draft.value)
      draft.value = { ...draft.value, pivot: { ...pivot, [key]: value } }
    }
  }
  input.value = String(pivotValue(key))
}

function pivotValue(key: keyof Point) {
  return Math.round(draft.value.pivot[key] * 1000) / 10
}

function toggleBacking() {
  change({ backing: region.value.backing ? null : '#ffe2b7' })
}

function setColor(event: Event) {
  change({ backing: (event.target as HTMLInputElement).value })
}

function cancel() {
  if (props.busy) return
  if (drag) {
    draft.value = drag.original
    drag = undefined
    return
  }
  emit('close')
}

function apply() {
  if (applyDisabled.value || drag) return

  emit('apply', { ...draft.value, name: name.value.trim() })
}

onMounted(() => modal.value?.showModal())
</script>

<template>
  <dialog ref="modal" class="sheet face-editor" aria-labelledby="face-title"
    @cancel.prevent="cancel" @keydown="shortcuts" @dblclick.stop>
    <fieldset :disabled="busy">
      <div class="section-title">
        <h2 id="face-title">Настройка лица</h2>
        <button class="reset" aria-label="Закрыть редактор" @click="cancel"><X /></button>
      </div>
      <div class="workspace">
        <div class="preview">
          <div class="segments" role="group" aria-label="Разметка и примерка">
            <button v-for="item in modes" :key="item.id" :aria-pressed="item.id === mode"
              @click="mode = item.id">{{ item.label }}</button>
          </div>
          <div class="board">
            <div ref="drawing" class="drawing" :class="{ editing }" :style="{ '--ratio': ratio }">
              <ArtPreview :character="draft" :mode="mode" />
              <template v-if="editing">
                <button v-for="feature in features" :key="feature" :data-feature="feature"
                  class="region" :class="{ inactive: !draft.face[feature].enabled }"
                  :aria-pressed="selected === feature" :aria-label="'Область — ' + labels[feature]"
                  aria-describedby="gesture-hint" :style="position(draft.face[feature])"
                  @pointerdown="begin($event, feature)" @pointermove="move" @pointerup="finish"
                  @pointercancel="finish" @lostpointercapture="finish"
                  @click="selected = feature" @keydown="adjust($event, feature)">
                  <template v-if="selected === feature">
                    <span data-action="rotate" aria-hidden="true" title="Повернуть"><RotateCw /></span>
                    <span data-action="resize" aria-hidden="true" title="Изменить размер"><ArrowDownRight /></span>
                  </template>
                </button>
              </template>
            </div>
          </div>
          <p id="gesture-hint">{{ hint }}</p>
        </div>
        <div class="tools">
          <label>Имя персонажа
            <input v-model="name" type="text" maxlength="40" autocomplete="off" :aria-invalid="invalidName" />
          </label>
          <p v-if="invalidName" class="error">Введите имя от 1 до 40 символов.</p>
          <button class="reflect" aria-label="Реакции" aria-haspopup="dialog" @click="reactions = true">
            <Sparkles />Реакции<span v-if="draft.rules.length"> · {{ draft.rules.length }}</span>
          </button>
          <div class="segments" role="group" aria-label="Черта лица">
            <button v-for="feature in features" :key="feature" :aria-pressed="feature === selected"
              @click="selected = feature">{{ labels[feature] }}</button>
          </div>
          <div class="numbers">
            <label v-for="field in fields" :key="field.key">
              {{ field.label }}
              <input type="number" step="0.1" :min="field.min" :max="field.max" :value="fieldValue(field)"
                @change="setNumber($event, field)" @keydown.enter.prevent="setNumber($event, field)" />
            </label>
          </div>
          <button class="reflect" :disabled="selected === 'mouth'" title="Отразить положение, размер и угол на второй глаз"
            @click="reflect"><FlipHorizontal2 />Симметрия глаз</button>
          <div class="options">
            <label><input type="checkbox" :checked="region.enabled"
              @change="change({ enabled: !region.enabled })" />Показывать слой</label>
            <label><input type="checkbox" :checked="hasBacking" :disabled="!region.enabled"
              @change="toggleBacking" />Подложка</label>
            <input v-if="hasBacking" type="color" aria-label="Цвет подложки" :value="region.backing" @change="setColor" />
          </div>
          <p>Подложка прикрывает нарисованную черту цветом. Сам рисунок не меняется.</p>
          <details>
            <summary>Центр поворота</summary>
            <div class="pivot">
              <label v-for="axis in axes" :key="axis">Центр {{ axis.toUpperCase() }}, %
                <input type="number" min="0" max="100" step="0.1" :value="pivotValue(axis)"
                  @change="setPivot($event, axis)" @keydown.enter.prevent="setPivot($event, axis)" />
              </label>
            </div>
          </details>
        </div>
      </div>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div class="actions">
        <div>
          <button :disabled="!history.length" title="Отменить действие (Ctrl+Z)" @click="undo">
            <Undo2 />Отменить действие
          </button>
          <button @click="reset"><RotateCcw />Сбросить разметку</button>
        </div>
        <div>
          <button class="calibrate" @click="cancel">Отмена</button>
          <button class="device-toggle" :disabled="applyDisabled" @click="apply">
            {{ busy ? 'Сохраняем…' : 'Применить' }}
          </button>
        </div>
      </div>
    </fieldset>
  </dialog>
  <ReactionDialog v-if="reactions" :character="draft" :busy="busy" draft @save="changeRules" @close="reactions = false" />
</template>

<style scoped>
.sheet.face-editor {
  width: min(990px, calc(100vw - 24px));
  font-size: 15px;
  line-height: 1.45;
  overscroll-behavior: contain;
}
fieldset { margin: 0; border: 0; padding: clamp(14px, 2vw, 26px); min-width: 0; }
.face-editor .section-title { margin-bottom: 16px; }
.face-editor button { gap: 7px; }
.face-editor button:disabled { color: #77718d; }
.lucide { height: 1.25em; width: 1.25em; }
.workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) min(37%, 340px);
  gap: clamp(14px, 2vw, 26px);
}
.preview, .tools { min-width: 0; display: flex; flex-direction: column; gap: 11px; }
.segments { display: flex; border-radius: 12px; padding: 4px; background: var(--lilac); }
.segments button {
  flex: 1 1 auto;
  font-size: 14px;
  min-height: 35px;
  border-radius: 9px;
  padding: 6px;
  white-space: normal;
}
.segments button:hover { color: #6822ce; }
.segments button[aria-pressed=true] { color: white; background: var(--active); }
.tools .segments button[aria-pressed=true] {
  color: #6822ce;
  background: white;
  box-shadow: 0 1px 5px #36167121;
}
.board {
  container-type: size;
  flex: 1;
  min-height: clamp(280px, 47dvh, 500px);
  display: grid;
  place-items: center;
  grid-template-columns: minmax(0, 1fr);
  overflow: clip;
  padding: 34px;
  border-radius: 20px;
  background:
    radial-gradient(circle, #fff 1px, transparent 1.3px) center / 20px 20px,
    linear-gradient(140deg, #f1eaff, #d9d4ff);
}
.drawing {
  position: relative;
  width: min(100%, calc(100cqh * var(--ratio)));
  aspect-ratio: var(--ratio);
}
.drawing.editing { outline: 1px dashed #8a7fa9; }
.region {
  position: absolute;
  touch-action: none;
  user-select: none;
  cursor: grab;
  border: 0;
  outline: 2px dashed white;
  border-radius: 4px;
  box-shadow: 0 0 0 2px #5e4d8394;
  background: #ffffff10;
}
.region[aria-pressed=true] { z-index: 1; background: #7726f512; outline: 2px solid #7322e6; box-shadow: 0 0 0 3px white; }
.region:focus-visible { box-shadow: 0 0 0 4px white, 0 0 0 6px #372752; outline-offset: 0; z-index: 2; }
.region.inactive { background: repeating-linear-gradient(-45deg, #aea7ce54 0 4px, #ffffff50 4px 8px); }
.region:active { scale: 1; cursor: grabbing; }
.region span {
  display: grid;
  place-items: center;
  position: absolute;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: var(--active);
  color: white;
  box-shadow: 0 0 0 2px white;
}
.region span[data-action=rotate] { cursor: grab; bottom: calc(100% + 4px); left: calc(50% - 13px); }
.region span[data-action=resize] { cursor: nwse-resize; top: 100%; left: 100%; }
.preview p, .tools p:not(.error) { font-size: 14px; font-weight: 580; color: #625e76; }
.tools label { display: grid; gap: 5px; font-size: 14px; min-width: 0; }
.tools input:is([type=text], [type=number]) {
  width: 100%;
  min-width: 0;
  height: 37px;
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 0 8px;
  font-size: 16px;
  cursor: text;
}
.numbers { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 10px 8px; }
.numbers label { grid-column: span 2; }
.numbers label:nth-child(-n+2) { grid-column: span 3; }
.reflect { color: #6523c8; background: #f3edff; min-height: 38px; }
.reflect:hover:enabled { background: #e8ddff; }
.options, .pivot { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 13px; }
.pivot { margin-top: 8px; }
.pivot label { flex: 1; }
.options label { display: flex; align-items: center; cursor: pointer; min-height: 30px; }
.options input[type=checkbox] { width: 18px; height: 18px; margin: 0; accent-color: var(--active); }
.options input[type=color] { padding: 0; width: 32px; height: 30px; border: 0; background: none; }
summary { cursor: pointer; font-size: 14px; color: #6523c8; }
.error { margin: 8px 0 0; overflow-wrap: anywhere; }
.actions, .actions > div { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 18px; }
.actions { margin-top: 18px; border-top: 1px solid var(--line); padding-top: 16px; justify-content: space-between; }
.actions button { min-height: 40px; }
.actions > div:first-child { font-size: 14px; color: #6523c8; }
.actions > div:last-child { gap: 10px; }
.actions > div:last-child button { width: auto; height: 46px; padding-inline: 22px; font-size: 16px; }

@media (width <= 820px) {
  .sheet.face-editor { width: min(570px, calc(100vw - 20px)); }
  .workspace { grid-template-columns: minmax(0, 1fr); }
  .board { min-height: clamp(245px, 47dvh, 410px); }
  .actions > div { width: 100%; justify-content: space-between; }
  .actions > div:last-child button { flex: 1; padding-inline: 8px; }
}
@media (width <= 470px) {
  .segments { display: grid; grid-template-columns: 1fr 1fr; }
  .tools .segments { grid-template-columns: 1fr 1fr .65fr; }
  .tools .segments button { font-size: 13px; }
  .actions > div:first-child { gap: 2px 6px; justify-content: space-evenly; }
  .actions > div:first-child button { font-size: 13px; }
}
</style>
