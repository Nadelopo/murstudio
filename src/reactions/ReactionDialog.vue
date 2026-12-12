<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, toRaw, useTemplateRef, watch } from 'vue'
import { Download, FileUp, Play, Plus, Trash2, X } from '@lucide/vue'
import { layerNames } from '../art/vector'
import type { Character } from '../art/model'
import { thresholds } from './engine'
import { actions, changeAction, changeMode, labels, parameters } from './fields'
import { events, maxRules, maxRulesBytes, parseRules, readRules, serializeRules, type ReactionRule } from './rules'
import ReactionPreview from './ReactionPreview.vue'

const props = defineProps<{
  character: Character
  busy: boolean
  error?: string
  draft?: boolean
}>()
const emit = defineEmits<{
  save: [rules: ReactionRule[]]
  close: []
}>()
const modal = useTemplateRef('modal')
const upload = useTemplateRef('upload')
const preview = useTemplateRef('preview')
const layer = props.character.layers[0]
const groups = layer.kind === 'svg' ? layerNames(layer) : []
const rules = shallowRef(readRules(toRaw(props.character.rules), groups))
const index = ref(0)
const current = computed(() => rules.value[index.value])
const fields = computed(() => parameters[current.value.action])
const continuous = computed(() => current.value?.mode === 'continuous')
const placeholder = computed(() => continuous.value ? 'От нуля' : 'Авто ' + thresholds[current.value.on])
const message = ref('')
const loading = ref(false)
const locked = computed(() => props.busy || loading.value)
const applyLabel = computed(() => props.busy ? 'Сохраняем…' : props.draft ? 'В черновик' : 'Применить реакции')
const help = computed(() => {
  if (props.draft) {
    return 'Правила останутся в черновике. Для эфира нажмите «Применить» в настройке лица.'
  }
  return 'В эфире пока действуют сохранённые настройки.'
})
const source = computed(() => {
  switch (current.value?.on) {
    case 'speech':
    case 'shout':
      return 'Срабатывает от микрофона ПК и в демо голоса.'
    case 'wink':
    case 'smile':
      return 'Срабатывает от мимики с камеры ПК или телефона и в демо лица.'
    default:
      return 'Срабатывает во всех режимах, включая демо.'
  }
})

onMounted(() => modal.value?.showModal())
watch(current, () => preview.value?.stop())

function close() {
  if (!locked.value) {
    emit('close')
  }
}

function apply() {
  if (locked.value) return

  emit('save', readRules(rules.value, groups))
}

function add() {
  if (rules.value.length >= maxRules) return

  const rule: ReactionRule = groups.includes('ears') && !rules.value.length
    ? { on: 'shout', target: 'ears', action: 'rotate', degrees: 14, durationMs: 240, cooldownMs: 1200 }
    : { on: 'shout', target: 'hero', action: 'jump', height: 42 }
  rules.value = [...rules.value, rule]
  index.value = rules.value.length - 1
  message.value = ''
}

function remove() {
  rules.value = rules.value.filter((_, n) => n !== index.value)
  index.value = Math.max(0, Math.min(index.value, rules.value.length - 1))
  message.value = ''
}

function replace(next: unknown) {
  const validated = readRules([next], groups)
  rules.value = rules.value.map((rule, n) => n === index.value ? validated[0] : rule)
  message.value = ''
}

function choose(event: Event, field: 'on' | 'action' | 'target') {
  const value = (event.target as HTMLSelectElement).value
  if (field === 'action') {
    replace(changeAction(current.value, value as ReactionRule['action']))
    return
  }
  replace({ ...current.value, [field]: value })
}

function amount(key: string) {
  const settings = current.value as Record<string, unknown>
  return String(settings[key] ?? '')
}

function update(event: Event, key: string) {
  const field = event.target as HTMLInputElement
  const next = { ...current.value } as Record<string, unknown>
  if (!field.value && ['threshold', 'cooldownMs', 'durationMs'].includes(key) && !field.validity.badInput) {
    delete next[key]
  } else {
    next[key] = field.valueAsNumber
  }
  try {
    replace(next)
  } catch (reason) {
    field.value = amount(key)
    message.value = reason instanceof Error ? reason.message : 'Проверьте значение.'
  }
}

function test() {
  if (current.value) {
    preview.value?.test(current.value)
  }
}

async function load() {
  const input = upload.value!
  const file = input.files?.[0]
  input.value = ''
  if (!file || locked.value) return

  loading.value = true
  message.value = ''
  try {
    if (file.size > maxRulesBytes) {
      throw new Error('Для импорта нужен JSON до 32 КиБ.')
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    rules.value = parseRules(text, groups)
    index.value = 0
  } catch (reason) {
    message.value = reason instanceof Error && !(reason instanceof TypeError)
      ? reason.message : 'Не удалось прочитать файл. Нужен JSON в кодировке UTF-8.'
  } finally {
    loading.value = false
  }
}

function download() {
  const text = serializeRules(rules.value)
  const blob = new Blob([text + '\n'], { type: 'application/json' })
  const link = document.createElement('a')
  link.download = 'reactions.json'
  link.href = URL.createObjectURL(blob)
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
</script>

<template>
  <dialog ref="modal" aria-labelledby="reactions-title" class="sheet reactions" @cancel.prevent="close"
    @dblclick.stop @keydown.stop>
    <fieldset :disabled="locked">
      <div class="section-title">
        <h2 id="reactions-title">Реакции</h2>
        <button class="reset" aria-label="Закрыть реакции" @click="close"><X /></button>
      </div>
      <div class="workspace">
        <section class="demo" aria-label="Примерка реакций">
          <div class="board">
            <span>Демо · {{ character.name }}</span>
            <ReactionPreview ref="preview" :character="character" />
          </div>
          <button class="try" :disabled="!current" @click="test"><Play />Проверить реакцию</button>
          <p>Короткие движения в примерке замедлены. Камера и микрофон не нужны.</p>
        </section>

        <section class="options" aria-label="Настройки реакций">
          <div class="toolbar">
            <label v-if="current" class="selector">
              <select v-model.number="index" aria-label="Правило">
                <option v-for="(item, n) in rules" :key="n" :value="n">
                  {{ n + 1 }} · {{ labels[item.on] }} → {{ item.target === 'hero' ? 'Герой' : item.target }}
                </option>
              </select>
            </label>
            <button v-if="current" class="icon" title="Добавить правило" aria-label="Добавить правило"
              :disabled="rules.length >= maxRules" @click="add"><Plus /></button>
            <button v-if="current" class="icon remove" title="Удалить правило" aria-label="Удалить правило" @click="remove"><Trash2 /></button>
          </div>

          <template v-if="current">
            <div class="row">
              <label>Событие
                <select :value="current.on" aria-label="Событие" @change="choose($event, 'on')">
                  <option v-for="event in events" :key="event" :value="event">{{ labels[event] }}</option>
                </select>
              </label>
              <label>Слой
                <select :value="current.target" aria-label="Слой" @change="choose($event, 'target')">
                  <option value="hero">Весь герой</option>
                  <option v-for="group in groups" :key="group" :value="group">{{ group }}</option>
                </select>
              </label>
            </div>
            <p>{{ source }}</p>
            <div class="segments" role="group" aria-label="Срабатывание">
              <button :aria-pressed="!continuous" @click="continuous && replace(changeMode(current, false))">Разово</button>
              <button :aria-pressed="continuous" @click="!continuous && replace(changeMode(current, true))">По уровню</button>
            </div>
            <div class="row">
              <label>Действие
                <select :value="current.action" aria-label="Действие" @change="choose($event, 'action')">
                  <option v-for="(label, key) in actions" :key="key" :value="key">{{ label }}</option>
                </select>
              </label>
              <label>Порог, 0.05–1
                <input type="number" step="any" min="0.05" max="1" :placeholder="placeholder" :value="current.threshold"
                  @change="update($event, 'threshold')" @keydown.enter.prevent="update($event, 'threshold')" />
              </label>
            </div>
            <div class="row">
              <label v-for="field in fields" :key="field.key">{{ field.title }}
                <input type="number" :step="field.step" :min="field.min" :max="field.max" :value="amount(field.key)"
                  @change="update($event, field.key)" @keydown.enter.prevent="update($event, field.key)" />
              </label>
            </div>
            <div v-if="current.mode !== 'continuous'" class="row">
              <label>Длительность, мс
                <input type="number" min="80" max="2000" placeholder="300" :value="current.durationMs"
                  @change="update($event, 'durationMs')" @keydown.enter.prevent="update($event, 'durationMs')" />
              </label>
              <label>Пауза, мс
                <input type="number" min="100" max="10000" placeholder="800" :value="current.cooldownMs"
                  @change="update($event, 'cooldownMs')" @keydown.enter.prevent="update($event, 'cooldownMs')" />
              </label>
            </div>
            <p v-else>Сила эффекта плавно следует за уровнем события выше порога.</p>
          </template>
          <div v-else class="empty">
            <h3>Как оживить героя</h3>
            <p>Добавьте первое правило. Например, на крик герой подпрыгнет, а при улыбке слегка повернётся.</p>
            <button class="try" @click="add"><Plus />Добавить правило</button>
          </div>
          <div class="files">
            <input ref="upload" type="file" accept=".json,application/json" hidden aria-label="Файл правил" @change="load" />
            <button @click="upload?.click()"><FileUp />Импорт JSON</button>
            <button @click="download"><Download />Экспорт JSON</button>
          </div>
          <p>Импорт заменит список в этом окне. До {{ maxRules }} правил, файл до 32 КиБ.</p>
          <p v-if="message || error" role="alert" class="error">{{ message || error }}</p>
        </section>
      </div>
      <footer>
        <p>{{ help }}</p>
        <button class="calibrate" @click="close">Отмена</button>
        <button class="device-toggle" @click="apply">{{ applyLabel }}</button>
      </footer>
    </fieldset>
  </dialog>
</template>

<style scoped>
.sheet.reactions {
  width: min(940px, calc(100vw - 24px));
  overscroll-behavior: contain;
  font-size: 15px;
  line-height: 1.45;
}
fieldset { min-width: 0; border: 0; padding: clamp(14px, 2vw, 26px); margin: 0; }
.workspace { display: grid; grid-template-columns: minmax(0, 1fr) min(46%, 392px); gap: 24px; }
.demo, .options { min-width: 0; display: flex; flex-direction: column; gap: 12px; }
.board {
  display: grid;
  place-items: center;
  position: relative;
  padding: 46px 12px 12px;
  border-radius: 20px;
  background:
    radial-gradient(circle, #fff 1px, transparent 1.3px) center / 20px 20px,
    linear-gradient(140deg, #f1eaff, #d9d4ff);
}
.board span {
  position: absolute;
  top: 14px;
  left: 16px;
  background: white;
  padding: 6px 12px;
  border-radius: 40px;
  font-weight: 720;
  line-height: 1.3;
  font-size: 14px;
  max-width: calc(100% - 32px);
  text-overflow: ellipsis;
  overflow: hidden;
  white-space: nowrap;
}
p { color: #625e76; font-size: 14px; font-weight: 570; }
.error { color: #a32743; overflow-wrap: anywhere; }
h3 { font-size: 19px; margin: 0; }
.empty { display: grid; gap: 13px; margin-block: auto; }
.reactions button { gap: 7px; }
.lucide { width: 19px; height: 19px; }
.try, .icon, .files button {
  min-height: 40px;
  color: #6021b5;
  background: #f3edff;
  border-radius: 12px;
}
.try { min-height: 45px; font-size: 16px; }
.try:hover:enabled, .icon:hover:enabled, .files button:hover:enabled { background: #e8dcff; }
.try:disabled, .icon:disabled { background: #f5f4fa; color: #77718d; }
.icon { width: 40px; }
.icon.remove { color: #9c2450; background: #fff1f4; }
.row, .files { display: flex; gap: 12px; }
.files { margin-top: 2px; padding-top: 14px; border-top: 1px solid var(--line); }
.files button, .row > *, .selector { flex: 1; min-width: 0; }
.toolbar { display: flex; align-items: center; gap: 8px; }
label { display: grid; gap: 5px; font-size: 14px; font-weight: 700; }
input[type=number], select {
  min-width: 0;
  width: 100%;
  height: 40px;
  padding: 0 9px;
  background: white;
  border: 1px solid var(--line);
  border-radius: 10px;
  font-size: 16px;
  line-height: 1.4;
  font-weight: 600;
  text-overflow: ellipsis;
  color: var(--ink);
}
input[type=number] { cursor: text; }
.selector select { border-color: #cab4f9; color: #5520a8; background: #f9f6ff; font-weight: 750; }
.segments { display: flex; background: var(--lilac); padding: 4px; border-radius: 12px; }
.segments button { flex: 1; font-size: 14px; min-height: 34px; border-radius: 9px; }
.segments button[aria-pressed=true] { color: white; background: var(--active); }
footer { display: flex; align-items: center; gap: 10px; padding-top: 16px; border-top: 1px solid var(--line); margin-top: 18px; }
footer p { flex: 1; }
footer button { width: auto; height: 46px; padding-inline: 20px; font-size: 16px; }
@media (width <= 760px) {
  .sheet.reactions { width: min(520px, calc(100vw - 20px)); }
  .workspace { grid-template-columns: minmax(0, 1fr); gap: 17px; }
  .board { padding: 30px 6px 6px; }
  .board span { top: 8px; left: 8px; padding: 4px 10px; font-size: 13px; }
  .reaction-preview { max-height: 32dvh; }
  footer { flex-wrap: wrap; }
  footer p { flex-basis: 100%; }
  footer button { flex-grow: 1; font-size: 15px; padding-inline: 9px; }
}
@media (width <= 405px) {
  .row, .files { gap: 6px; }
  .files button, label { font-size: 13px; }
  .files button .lucide { width: 16px; }
  .reactions button { gap: 4px; }
}
</style>
