<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, toRaw, useTemplateRef, watch } from 'vue'
import { ArrowDownRight, FileUp, FlipHorizontal2, RotateCcw, RotateCw, Sparkles, Undo2, X } from '@lucide/vue'
import ArtPreview from './ArtPreview.vue'
import ReactionDialog from '../reactions/ReactionDialog.vue'
import type { ReactionRule } from '../reactions/rules'
import { defaultFace, features, fromVector, type CustomCharacter, type Feature, type Point, type Region, type SvgCharacter } from './model'
import { clamp, dragRegion, nudge, symmetricEye, type Gesture } from './faceEditing'
import SvgReport from '../svg-face/SvgReport.vue'
import SvgLayers from '../svg-face/SvgLayers.vue'
import MovementSettings from '../svg-face/MovementSettings.vue'
import { faceReport, roleNames, type Snapshot } from '../svg-face/report'
import { poseNames, type Pose } from '../svg-face/poses'
import type { Role, SvgFace } from '../svg-face/bindings'
import { resetRegions } from '../svg-face/prepare'

const props = defineProps<{
  character: CustomCharacter
  busy: boolean
  error: string
  previous?: Snapshot
  dropped: number
  suspended: boolean
  hovering: boolean
}>()
const emit = defineEmits<{
  apply: [value: CustomCharacter]
  close: []
  replace: [file: File, before: SvgCharacter]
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
const tools = useTemplateRef('tools')
const layers = useTemplateRef('layers')
const upload = useTemplateRef('upload')
type Mode = typeof modes[number]['id']
const mode = ref<Mode>(props.character.version === 2 ? 'avatar' : 'edit')
const editing = computed(() => mode.value === 'edit')
const tests = poseNames.slice(1, 5)
const poses = [poseNames[0], ...poseNames.slice(5)]
const pose = ref<Pose>()
const picking = ref<Role>()
const precise = ref(false)
const highlight = shallowRef<string[]>([])
const previewPose = computed(() => highlight.value.length ? 'В покое' : pose.value)
const otherPose = computed(() => pose.value && !tests.includes(pose.value) ? pose.value : '')
const selected = ref<Feature>('left')
const name = ref(props.character.name)
const axes = ['x', 'y'] as const
// Снимки неизменяемы. Перетаскивание не копирует рисунок в историю на каждом кадре.
const draft = shallowRef(toRaw(props.character))
const svg = computed(() => draft.value.version === 2 ? draft.value : undefined)
const report = computed(() => svg.value && faceReport(svg.value))
const pending = computed(() => report.value?.status === 'choice')
const author = computed(() => svg.value && !svg.value.svgFace.standard.includes(selected.value))
const reactions = ref(false)
const history = shallowRef<CustomCharacter[]>([])
const region = computed(() => draft.value.face[selected.value])
const hasBacking = computed(() => region.value.enabled && !!region.value.backing)
const ratio = computed(() => editing.value ? draft.value.width / draft.value.height : 1)
const invalidName = computed(() => !name.value.trim() || name.value.length > 40 || /[\u0000-\u001f\u007f]/.test(name.value))
const applyDisabled = computed(() => props.busy || props.suspended || invalidName.value || pending.value || !!picking.value)
const vector = computed(() => draft.value.layers[0].kind === 'svg')
const editingHint = computed(() => vector.value
  ? 'Перетаскивайте мышью. Стрелки сдвигают область на 0,1%, с Shift на 1%.'
  : 'Перетащите область или подвиньте её стрелками. С Shift шаг равен 10 пикселям.')
const demoHint = 'Демо без камеры и микрофона. Изменения появятся в эфире после применения.'
const hint = computed(() => {
  if (picking.value) {
    return roleNames[picking.value] + ' · Нажмите на подсвеченный объект или выберите слой в списке.'
  }
  return editing.value ? editingHint.value : demoHint
})

function currentSvg() {
  return svg.value
}

defineExpose({ currentSvg })

function replaceFile() {
  const field = upload.value!
  const file = field.files?.[0]
  field.value = ''
  if (file && svg.value) {
    emit('replace', file, svg.value)
  }
}

function selectMode(value: Mode) {
  layers.value?.close()
  pose.value = undefined
  mode.value = value
}

function testPose(value?: Pose) {
  selectMode('avatar')
  pose.value = value
}

function switchPose(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  testPose(poses.find(item => item === value))
}

function updateSvg(value: SvgCharacter) {
  remember(draft.value)
  draft.value = value
  testPose()
}

function adjustMotion(value: SvgFace, test: Pose) {
  const original = svg.value
  if (!original) return

  remember(original)
  draft.value = { ...original, svgFace: value }
  testPose(test)
}

function enableLayers() {
  const original = draft.value
  const layer = original.layers[0]
  if (layer.kind === 'svg') {
    updateSvg({ ...fromVector(layer, original.name), rules: original.rules, revision: original.revision })
  }
}

watch(picking, async value => {
  if (!value) return

  await nextTick()
  tools.value?.scrollTo(0, 0)
  if (window.matchMedia('(width <= 820px)').matches) {
    drawing.value?.scrollIntoView({ block: 'center' })
  }
})

watch(highlight, async value => {
  if (picking.value || !value.length || !window.matchMedia('(width <= 820px)').matches) return

  await nextTick()
  drawing.value?.scrollIntoView({ block: 'center' })
})

watch(pending, async value => {
  if (value) return

  await nextTick()
  tools.value?.scrollTo(0, 0)
})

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
  layers.value?.close()
  draft.value = previous
  if (previous.version === 1 && vector.value) {
    selectMode('edit')
  }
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
  if (svg.value && !editing.value) {
    enableLayers()
    return
  }

  const { width, height } = draft.value
  remember(draft.value)
  const face = defaultFace(width, height)
  draft.value = svg.value ? resetRegions(svg.value, face) : { ...draft.value, face, pivot: { x: .5, y: .5 } }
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
  if (picking.value) {
    layers.value?.close()
    return
  }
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

onMounted(async () => {
  modal.value?.showModal()
  if (svg.value) {
    await nextTick()
    modal.value?.scrollTo(0, 0)
  }
})
watch(() => props.suspended, value => {
  if (value) {
    modal.value?.close()
  } else {
    modal.value?.showModal()
  }
})
</script>

<template>
  <dialog ref="modal" class="sheet face-editor" :class="{ svg: !!svg, hovering }" aria-labelledby="face-title"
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
              @click="selectMode(item.id)">{{ item.label }}</button>
          </div>
          <div class="board">
            <div ref="drawing" class="drawing" :class="{ editing }" :style="{ '--ratio': ratio }">
              <ArtPreview v-if="!suspended" :character="draft" :mode="mode" :picking="picking" :highlight="highlight"
                :precise="precise" :pose="previewPose" @pick="layers?.pick($event)" />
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
          <div v-if="svg && !editing" class="test-poses" :inert="!!picking" role="group" aria-label="Контрольные позы">
            <button v-for="test in tests" :key="test" :aria-pressed="pose === test"
              @click="testPose(test)">{{ test }}</button>
            <select :value="otherPose" aria-label="Другие позы" @change="switchPose">
              <option value="">{{ pose && !otherPose ? 'Другие позы' : 'Демо' }}</option>
              <option v-for="item in poses" :key="item">{{ item }}</option>
            </select>
            <button v-if="pose" class="play" @click="testPose()">Вернуть демо</button>
          </div>
          <p id="gesture-hint">{{ hint }}</p>
        </div>
        <div ref="tools" class="tools" :class="{ resolving: pending && !editing }">
          <div v-show="!picking" class="identity">
            <label>Имя персонажа
              <input v-model="name" type="text" maxlength="40" autocomplete="off" :aria-invalid="invalidName" />
            </label>
            <button class="reflect" aria-label="Реакции" aria-haspopup="dialog" @click="reactions = true">
              <Sparkles />Реакции<span v-if="draft.rules.length"> · {{ draft.rules.length }}</span>
            </button>
          </div>
          <p v-if="invalidName" class="error">Введите имя от 1 до 40 символов.</p>
          <p v-if="dropped" class="error">Нет прежних групп или достигнут лимит. При применении будет пропущено правил — {{ dropped }}.</p>
          <template v-if="svg && report && !editing">
            <SvgReport v-if="!picking" :drawing="svg" :info="report" :previous="previous" @replace="upload?.click()" />
            <SvgLayers ref="layers" v-model:picking="picking" v-model:precise="precise" v-model:highlight="highlight"
              :character="svg" :info="report" @change="updateSvg" @layout="selectMode('edit')" />
            <MovementSettings v-if="!picking" :face="svg.svgFace" @change="adjustMotion" />
            <button v-if="!picking && !pending" class="reflect replace" @click="upload?.click()"><FileUp />Заменить SVG</button>
            <input ref="upload" type="file" accept=".svg,image/svg+xml" aria-label="Новая версия SVG" hidden @change="replaceFile" />
          </template>
          <template v-else>
            <button v-if="vector && !svg" class="reflect" @click="enableLayers">Слои SVG · Подготовить мимику</button>
            <button v-if="svg" class="reflect" @click="selectMode('avatar')">К слоям SVG</button>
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
                @change="change({ enabled: !region.enabled })" />{{ author ? 'Живая вставка' : 'Показывать слой' }}</label>
              <label v-if="!author"><input type="checkbox" :checked="hasBacking" :disabled="!region.enabled"
                @change="toggleBacking" />Подложка</label>
              <input v-if="hasBacking && !author" type="color" aria-label="Цвет подложки" :value="region.backing" @change="setColor" />
            </div>
            <p v-if="author">Рамка задаёт положение вставки в «Живом лице». Авторская черта двигается вокруг своего центра.</p>
            <p v-else>Подложка прикрывает нарисованную черту цветом. Сам рисунок не меняется.</p>
            <details>
              <summary>Центр поворота</summary>
              <div class="pivot">
                <label v-for="axis in axes" :key="axis">Центр {{ axis.toUpperCase() }}, %
                  <input type="number" min="0" max="100" step="0.1" :value="pivotValue(axis)"
                    @change="setPivot($event, axis)" @keydown.enter.prevent="setPivot($event, axis)" />
                </label>
              </div>
            </details>
          </template>
        </div>
      </div>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div class="actions">
        <div>
          <button :disabled="!history.length" title="Отменить действие (Ctrl+Z)" @click="undo">
            <Undo2 />Отменить действие
          </button>
          <button @click="reset"><RotateCcw />{{ svg && !editing ? 'Сбросить привязки' : 'Сбросить разметку' }}</button>
        </div>
        <div>
          <span v-if="pending" class="pending">Осталось решить · {{ report?.issues.length }}</span>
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
.sheet.face-editor.svg { width: min(1120px, calc(100vw - 24px)); }
.face-editor.hovering { outline: 4px dashed var(--active); }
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
.identity { display: grid; gap: 11px; }
.resolving .identity { order: 1; }
.svg .identity { grid-template-columns: minmax(0, 1fr) max-content; align-items: end; }
.svg .identity button { padding-inline: 12px; }
.test-poses { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px; }
.test-poses[inert] { opacity: .46; }
.test-poses button, .test-poses select {
  border: 1px solid #e1d8f6;
  border-radius: 10px;
  padding: 6px;
  white-space: normal;
  min-width: 0;
  min-height: 36px;
  font-size: 13px;
  color: #6121bb;
  background: white;
  font-weight: 710;
}
.test-poses button:hover, .test-poses select:hover { background: #f3edff; }
.test-poses button[aria-pressed=true] { border-color: var(--active); color: var(--active); background: #f0e5ff; }
.test-poses button.play { border-color: transparent; }
.pending { color: #835122; font-size: 13px; }
.tools .replace { font-size: 14px; }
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
.actions .device-toggle:disabled { background: var(--lilac); color: #605679; }

@media (width > 820px) {
  .svg .workspace {
    grid-template-columns: minmax(0, 1fr) min(44%, 438px);
    height: clamp(473px, calc(100dvh - 220px), 685px);
    grid-template-rows: minmax(0, 1fr);
  }
  .svg .board { min-height: 195px; padding: 12px; }
  .svg .editing { max-width: calc(100% - 48px); }
  .svg .board:has(.editing) { padding: 33px 12px; }
  .svg .tools { overflow-y: auto; scrollbar-gutter: stable; overscroll-behavior: contain; padding: 0 7px 8px; }
  .svg .tools > * { flex-shrink: 0; }
}
@media (width <= 820px) {
  .sheet.face-editor, .sheet.face-editor.svg { width: min(570px, calc(100vw - 20px)); }
  .workspace { grid-template-columns: minmax(0, 1fr); }
  .board { min-height: clamp(245px, 47dvh, 410px); }
  .actions > div { width: 100%; justify-content: space-between; }
  .actions > div:last-child button { flex: 1; padding-inline: 8px; }
  .pending { flex-basis: 100%; text-align: center; }
  .svg .board:not(:has(.editing)) { padding: 8px; min-height: clamp(240px, 37dvh, 360px); }
}
@media (width <= 470px) {
  .test-poses { grid-template-columns: 1fr 1fr; }
  .svg .identity { gap: 8px; }
  .segments { display: grid; grid-template-columns: 1fr 1fr; }
  .tools .segments { grid-template-columns: 1fr 1fr .65fr; }
  .tools .segments button { font-size: 13px; }
  .actions > div:first-child { gap: 2px 6px; justify-content: space-evenly; }
  .actions > div:first-child button { font-size: 13px; }
}
</style>
