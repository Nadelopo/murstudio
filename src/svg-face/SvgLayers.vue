<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { ArrowUp, Check, ChevronDown, Crosshair, Layers, MousePointer2, X } from '@lucide/vue'
import type { SvgCharacter } from '../art/model'
import { baseRole, geometryFor, isAlternate, isPrimary, primary, roles, type Role } from './bindings'
import { assign, signed, type Choice } from './prepare'
import { describeNode, suggestEyes, suggestMouth } from './suggestions'
import { remedy, roleNames, statuses, type Report } from './report'

const props = defineProps<{
  character: SvgCharacter
  info: Report
}>()
const emit = defineEmits<{
  change: [value: SvgCharacter]
  layout: []
}>()
const picking = defineModel<Role>('picking')
const highlight = defineModel<string[]>('highlight', { required: true })
const precise = defineModel<boolean>('precise', { required: true })

const more = ref(false)
const multiple = ref(false)
const selected = ref('')
const error = ref('')
const parts = shallowRef<string[]>([])
const pairIndex = ref(-1)
const layer = computed(() => props.character.layers[0])
const index = computed(() => geometryFor(layer.value))
const face = computed(() => props.character.svgFace)
const pairs = computed(() => suggestEyes(layer.value, face.value.bindings))
const pair = computed(() => pairs.value[pairIndex.value])
const mouth = computed(() => props.info.roles.mouth === 'missing' &&
  props.info.roles['eye-left'] === 'linked' && props.info.roles['eye-right'] === 'linked'
  ? suggestMouth(layer.value, face.value.bindings) : undefined)
const unsigned = computed(() => props.info.roles['eye-left'] === 'missing' && props.info.roles['eye-right'] === 'missing')
const basic = computed(() => primary.every(role => props.info.roles[role] === 'missing'))
const single = computed(() => [...index.value.values()].filter(item => item.node.tag !== 'g').length === 1)
const visibleRoles = computed(() => roles.filter(role => isPrimary(role) || more.value || props.info.roles[role] === 'conflict'))
const extras = computed(() => roles.filter(role => !isPrimary(role) && props.info.roles[role] === 'linked').length)
const parent = computed(() => selected.value.split('.').slice(0, -1).join('.'))
const candidates = computed(() => picking.value ? signed(layer.value)[picking.value] ?? [] : [])
const available = computed(() => {
  const role = picking.value
  if (!role) {
    return []
  }
  return [...index.value.entries()].filter(([, item]) => isAlternate(role) ? item.alternate : item.bounds)
})
const tip = computed(() => {
  if (single.value) {
    return 'В рисунке одна фигура. Если в ней несколько черт, выделите каждую в отдельную группу в исходнике.'
  }
  if (multiple.value) {
    return 'Нажимайте на детали или добавляйте их из списка. Порядок рисования сохранится.'
  }
  return 'Нажмите на нужную деталь. Перекрытый объект можно выбрать из списка.'
})

function title(role: Role) {
  const status = props.info.roles[role]!
  const parts = face.value.bindings[role]
  if (status === 'linked' && parts) {
    return parts.length === 1 ? describeNode(index.value.get(parts[0].join('.'))!) : 'Деталей в группе — ' + parts.length
  }
  if (status === 'missing' || status === 'conflict') {
    return 'Выбрать на рисунке'
  }
  return statuses[status]
}

function locked(role: Role) {
  const base = baseRole[role]
  return base && (props.info.roles[base] === 'standard' || props.info.roles[base] === 'still')
}

function close() {
  error.value = ''
  picking.value = undefined
  highlight.value = []
  precise.value = false
  multiple.value = false
  selected.value = ''
  parts.value = []
  pairIndex.value = -1
}

function begin(role: Role) {
  close()
  picking.value = role
  const current = face.value.bindings[role]
  parts.value = current?.map(path => path.join('.')) ?? []
  selected.value = parts.value[0] ?? ''
  multiple.value = parts.value.length > 1
  precise.value = multiple.value
  highlight.value = parts.value
}

function change(choices: [Role, Choice][]) {
  let hero = props.character
  for (const [role, choice] of choices) {
    const next = assign(hero, role, choice)
    if (!next.ok) {
      error.value = roleNames[next.role] + ' — ' + remedy[next.reason]
      return
    }
    hero = next.character
  }
  close()
  emit('change', hero)
}

function source(event: Event, role: Role) {
  const select = event.target as HTMLSelectElement
  const value = select.value
  select.value = props.info.roles[role]!
  if (value === 'standard' || value === 'still') {
    change([[role, value]])
  } else {
    const paths = face.value.bindings[role]
    if (paths && props.info.roles[role] === 'standard') {
      change([[role, paths]])
    } else {
      begin(role)
    }
  }
}

function standards() {
  change(primary.map(role => [role, 'standard']))
  emit('layout')
}

function leaveUnresolved() {
  change(props.info.issues.flatMap(issue => issue.role ? [[issue.role, 'still'] as [Role, Choice]] : []))
}

function showPair(i: number) {
  pairIndex.value = pairIndex.value === i ? -1 : i
  const value = pair.value
  highlight.value = value ? [value.left.path.join('.'), value.right.path.join('.')] : []
}

function confirmPair() {
  change([['eye-left', [pair.value.left.path]], ['eye-right', [pair.value.right.path]]])
}

function showMouth() {
  if (!mouth.value) return

  highlight.value = highlight.value.length ? [] : [mouth.value.path.join('.')]
}

function confirmMouth() {
  if (mouth.value) {
    change([['mouth', [mouth.value.path]]])
  }
}

function focus(key: string) {
  selected.value = key
  error.value = ''
  highlight.value = multiple.value ? [...new Set([...parts.value, key])] : [key]
}

function pick(key: string) {
  const item = index.value.get(key)
  if (!picking.value || !item) return

  focus(key)
  if (!multiple.value) {
    change([[picking.value, [item.path]]])
    return
  }

  parts.value = parts.value.includes(key) ? parts.value.filter(part => part !== key) : [...parts.value, key]
  highlight.value = parts.value
}

function group() {
  if (!picking.value || !parts.value.length) return

  change([[picking.value, parts.value.map(key => index.value.get(key)!.path)]])
}

watch(multiple, value => {
  precise.value = value
  highlight.value = value ? parts.value : selected.value ? [selected.value] : []
})

defineExpose({ pick, close })
</script>

<template>
  <section class="layers" aria-label="Слои SVG">
    <div class="top">
      <h3><Layers />Слои SVG</h3>
      <button v-if="picking" aria-label="Завершить выбор" @click="close"><X /></button>
      <button v-else-if="basic" class="soft" @click="standards">Стандартное лицо</button>
    </div>
    <template v-if="picking">
      <p class="target"><MousePointer2 />{{ roleNames[picking] }} · Выбрать на рисунке</p>
      <p>{{ tip }}</p>
      <div v-if="candidates.length" class="candidates">
        <button v-for="candidate in candidates" :key="candidate.path.join('.')" class="soft"
          @focus="focus(candidate.path.join('.'))" @pointerenter="focus(candidate.path.join('.'))"
          @click="pick(candidate.path.join('.'))">{{ candidate.node.name }}</button>
      </div>
      <label class="check"><input v-model="multiple" type="checkbox" />Объединить несколько деталей</label>
      <label v-if="!multiple" class="check"><input v-model="precise" type="checkbox" />Выбирать отдельную фигуру</label>
      <label class="all">Все объекты рисунка
        <select :value="selected" @change="focus(($event.target as HTMLSelectElement).value)">
          <option value="" disabled>Выберите слой</option>
          <option v-for="[key, item] in available" :key="key" :value="key">{{ describeNode(item) }}</option>
        </select>
      </label>
      <div class="actions">
        <button class="soft" :disabled="!parent" @click="focus(parent)"><ArrowUp />К группе</button>
        <button class="apply" :disabled="!selected" @click="pick(selected)">
          {{ multiple ? 'Добавить / убрать' : 'Назначить слой' }}
        </button>
      </div>
      <template v-if="multiple">
        <div class="candidates">
          <button v-for="key in parts" :key="key" class="soft" @click="pick(key)">
            {{ describeNode(index.get(key)!) }} <X />
          </button>
        </div>
        <button class="apply" :disabled="parts.length < 2" @click="group">Объединить и назначить</button>
      </template>
      <button class="plain" @click="close">Вернуться к ролям</button>
    </template>
    <template v-else>
      <p v-if="single && basic">{{ tip }}</p>
      <div v-if="unsigned && pairs.length" class="pair">
        <p>Это глаза? Проверьте, не подсвечены ли очки или узор.</p>
        <div class="candidates">
          <button v-for="(_, i) in pairs" :key="i" :aria-pressed="pairIndex === i" class="suggest" @click="showPair(i)">
            Показать пару {{ i + 1 }}
          </button>
          <button v-if="pair" class="apply" @click="confirmPair"><Check />Подтвердить пару</button>
        </div>
      </div>
      <div v-else-if="mouth" class="pair">
        <p>Под глазами есть деталь, похожая на рот.</p>
        <div class="candidates">
          <button :aria-pressed="!!highlight.length" class="suggest" @click="showMouth">Показать рот</button>
          <button v-if="highlight.length" class="apply" @click="confirmMouth">
            <Check />Подтвердить рот
          </button>
        </div>
      </div>
      <div class="role-list">
        <div v-for="role in visibleRoles" :key="role" class="row" :data-role="role" :data-status="info.roles[role]">
          <button :disabled="locked(role)" :aria-label="'Выбрать на рисунке — ' + roleNames[role]"
            :title="'Выбрать на рисунке — ' + roleNames[role]" @click="begin(role)">
            <Crosshair />
            <span>{{ roleNames[role] }}<small>{{ title(role) }}</small></span>
          </button>
          <select :aria-label="'Источник — ' + roleNames[role]" :value="info.roles[role]"
            :disabled="locked(role)" @change="source($event, role)">
            <option v-if="info.roles[role] === 'missing'" value="missing" disabled>Не выбрано</option>
            <option v-if="info.roles[role] === 'conflict'" value="conflict" disabled>Конфликт</option>
            <option v-if="info.roles[role] === 'optional'" value="optional" disabled>Без слоя</option>
            <option value="linked">Слой рисунка</option>
            <option v-if="isPrimary(role)" value="standard">Стандартная черта</option>
            <option value="still">Оставить как есть</option>
          </select>
        </div>
      </div>
      <button class="plain" :aria-expanded="more" @click="more = !more">
        Голова, брови и другие слои · {{ extras }} <ChevronDown :class="{ up: more }" />
      </button>
      <p>Нажмите на название роли, чтобы выбрать на рисунке. Стороны указаны глазами зрителя.</p>
      <button v-if="info.issues.length" class="soft" @click="leaveUnresolved">Оставить нерешённые черты как есть</button>
    </template>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.layers { display: flex; flex-direction: column; gap: 9px; font-size: 14px; }
.top, .row, .actions, .candidates, .target, h3, .check { display: flex; align-items: center; gap: 7px; }
.top, .row { justify-content: space-between; }
h3 { margin: 0; font-size: 17px; }
p { font-size: 13px; font-weight: 560; line-height: 1.45; color: #635d76; }
.lucide { width: 18px; height: 18px; color: #7633d9; }
button { min-height: 34px; padding: 5px 8px; border-radius: 9px; gap: 6px; white-space: normal; }
button:disabled, select:disabled { opacity: .58; }
button:enabled:hover { background: #e8ddff; color: #6424c6; }
.soft, .plain { color: #6424c6; font-size: 13px; }
.soft, .pair { background: #f3edff; }
.pair { border-radius: 12px; padding: 10px 12px; }
.pair .suggest { color: white; background: var(--active); font-size: 13px; }
.pair .suggest[aria-pressed=true] { color: #6121bb; background: white; }
.pair .candidates { margin-top: 6px; }
.candidates, .actions { flex-wrap: wrap; }
.actions button { flex: 1; }
.apply { color: white; background: var(--active); }
.apply:enabled:hover, .pair .suggest:hover { color: white; background: #6015c9; }
.apply .lucide { color: white; }
.role-list { border-block: 1px solid #e8e3f1; }
.row { padding: 5px 0; }
.row + .row { border-top: 1px solid #eeeaf5; }
.row button { min-width: 0; text-align: left; padding-left: 3px; flex: 1; justify-content: flex-start; gap: 8px; }
.row span { min-width: 0; overflow-wrap: anywhere; }
small { display: block; font-size: 12px; color: #676078; font-weight: 550; line-height: 1.4; }
.row[data-status=linked] small { color: #116656; }
.row:is([data-status=conflict], [data-status=missing]) small { color: #6121bb; font-weight: 690; }
select {
  padding: 6px;
  min-height: 35px;
  min-width: 0;
  background-color: white;
  border: 1px solid var(--line);
  border-radius: 9px;
  font-size: 13px;
}
.row select { width: min(48%, 163px); }
.up { transform: rotate(180deg); }
.target { font-size: 15px; color: #6121bb; font-weight: 760; }
.all { display: grid; gap: 5px; }
.check { cursor: pointer; min-height: 28px; }
.check input { margin: 0; accent-color: var(--active); width: 17px; height: 17px; }
.error { color: #982342; }
</style>
