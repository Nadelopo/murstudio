<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { CheckCircle2, CircleAlert, Copy, FileUp, ShieldAlert } from '@lucide/vue'
import { artThumbnail } from '../art/vectorView'
import type { SvgCharacter } from '../art/model'
import { roles } from './bindings'
import { roleNames, statuses, type Report, type Snapshot } from './report'

const props = defineProps<{
  info: Report
  previous?: Snapshot
  drawing?: SvgCharacter
}>()
defineEmits<{ replace: [] }>()

const prompt = useTemplateRef('prompt')
const manual = useTemplateRef('manual')
const feedback = ref('')
const ready = computed(() => props.info.status === 'ready')
const blocked = computed(() => props.info.status === 'blocked')
const title = computed(() => {
  if (blocked.value) {
    return 'Импорт заблокирован'
  }
  if (!ready.value) {
    return 'Требуется выбор или доработка'
  }

  const values = Object.values(props.info.roles)
  const count = values.filter(status => status === 'linked').length
  if (!count) {
    const standard = values.filter(status => status === 'standard').length
    if (standard === 3) {
      return 'Готово · Стандартное лицо'
    }
    return standard ? 'Готово · Часть черт без движения' : 'Готово · Черты лица без движения'
  }
  return 'Готово · Привязано слоёв — ' + count
})
const problems = computed(() => {
  const { issues } = props.info
  const missing = issues.filter(issue => issue.code === 'missing')
  if (missing.length < 2) {
    return issues
  }
  const eyes = missing.every(issue => issue.role?.startsWith('eye-'))
  if (!eyes && missing.length !== 3) {
    return issues
  }
  const summary = {
    ...missing[0],
    observation: eyes ? 'Не найдены подписи глаз.' : 'Не найдены подписи глаз и рта.',
    impact: eyes ? 'Подмигивание отключено.' : 'Подмигивание, речь и улыбка отключены.',
    action: 'Выберите детали ниже или подпишите группы в SVG.',
  }
  return [summary, ...issues.filter(issue => issue.code !== 'missing')]
})
const prompts = computed(() => [...new Set(problems.value.map(issue => issue.action))])
const preview = computed(() => {
  const before = props.previous?.drawing?.layers[0]
  const after = props.drawing?.layers[0]
  return before && after ? [artThumbnail(before), artThumbnail(after)] : []
})

function statusOf(info: Report, role: typeof roles[number]) {
  const state = info.roles[role]
  return state ? statuses[state] : 'Не проверено'
}

const differences = computed(() => {
  const before = props.previous?.info
  if (!before) {
    return []
  }
  return roles.filter(role => before.roles[role] !== props.info.roles[role]).map(role =>
    roleNames[role] + ' — ' + statusOf(before, role) + ' → ' + statusOf(props.info, role))
})

const version = ['До замены', 'После замены']
const reports = computed(() => props.previous ? [props.previous.info, props.info] : [])

watch(() => props.info.prompt, () => { feedback.value = '' })

async function copy() {
  const text = props.info.prompt
  try {
    await navigator.clipboard.writeText(text)
    if (text === props.info.prompt) {
      feedback.value = 'Промпт скопирован'
    }
  } catch {
    if (!manual.value || text !== props.info.prompt) return

    manual.value.open = true
    feedback.value = 'Буфер обмена недоступен. Скопируйте выделенный текст вручную.'
    await nextTick()
    prompt.value?.focus()
    prompt.value?.select()
  }
}
</script>

<template>
  <div class="svg-report" :class="{ ready, blocked }">
    <div :role="blocked ? 'alert' : 'status'">
      <strong class="status-title">
        <ShieldAlert v-if="blocked" aria-hidden="true" />
        <CheckCircle2 v-else-if="ready" aria-hidden="true" />
        <CircleAlert v-else aria-hidden="true" />
        {{ title }}
      </strong>
      <p v-if="blocked">{{ info.issues[0].impact }}</p>
      <ul v-if="!ready" class="problems">
        <li v-for="issue in problems" :key="issue.role || issue.code" :data-issue="issue.code">
          {{ issue.observation }} <span v-if="!blocked">{{ issue.impact }}</span>
        </li>
      </ul>
      <p v-for="action in prompts" :key="action">{{ action }}</p>
    </div>
    <details v-if="previous" class="comparison">
      <summary>Сравнить версии · проблем {{ previous.info.issues.length }} → {{ info.issues.length }}</summary>
      <div v-if="preview.length" class="pictures">
        <figure v-for="(image, index) in preview" :key="index">
          <img :src="image" :alt="version[index]" />
          <figcaption>{{ version[index] }}</figcaption>
        </figure>
      </div>
      <ul v-if="differences.length">
        <li v-for="text in differences" :key="text">{{ text }}</li>
      </ul>
      <p v-else>Статусы ролей не изменились.</p>
      <template v-for="(item, index) in reports" :key="index">
        <strong>{{ version[index] }}</strong>
        <p v-if="!item.issues.length">Замечаний нет.</p>
        <ul v-else>
          <li v-for="issue in item.issues" :key="issue.role || issue.code">{{ issue.observation }}</li>
        </ul>
      </template>
    </details>
    <template v-if="!ready">
      <div class="commands">
        <button class="copy" @click="copy"><Copy />Скопировать промпт</button>
        <button @click="$emit('replace')"><FileUp />Загрузить исправленный SVG</button>
      </div>
      <details ref="manual">
        <summary>Посмотреть промпт</summary>
        <textarea ref="prompt" readonly :value="info.prompt" aria-label="Промпт для агента" rows="7"
          @keydown.stop @click="prompt?.select()" />
      </details>
      <p v-if="feedback" role="status">{{ feedback }}</p>
      <p class="note">Исходник агенту вы прикладываете сами. Автоотправки нет.</p>
    </template>
  </div>
</template>

<style scoped>
.svg-report {
  padding: 12px 14px;
  border-radius: 14px;
  background: #fff6e6;
  color: #563712;
  font-size: 13px;
  line-height: 1.45;
  letter-spacing: 0;
  font-weight: 550;
  overflow-wrap: anywhere;
}
.svg-report.ready { color: #135c4f; background: #e5f7ef; }
.svg-report.blocked { color: #761c36; background: #fff0f3; font-size: 14px; }
.status-title { display: flex; gap: 7px; align-items: center; font-size: 15px; font-weight: 800; }
.lucide { width: 18px; height: 18px; }
p, ul, details { margin: 6px 0 0; }
ul { padding-left: 17px; }
.problems:has(> :only-child) { list-style: none; padding-left: 0; }
li + li { margin-top: 4px; }
summary { color: #6021b5; font-weight: 750; cursor: pointer; }
.note { font-size: 12px; }
.commands { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0; }
.commands button {
  flex: 1 1 145px;
  gap: 6px;
  background: white;
  color: #6523c8;
  border: 1px solid #e4d7f8;
  border-radius: 10px;
  min-height: 36px;
  padding: 6px 8px;
  white-space: normal;
  font-size: 13px;
}
.blocked .commands button.copy { color: white; background: var(--active); border-color: var(--active); }
.svg-report:not(.blocked) .commands { margin-block: 8px; }
.commands button:hover { box-shadow: inset 0 0 0 2px #a987e4; }
textarea {
  display: block;
  width: 100%;
  margin-top: 6px;
  resize: vertical;
  font: inherit;
  background: white;
  color: var(--ink);
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 8px;
}
.pictures { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin: 8px 0; }
figure { margin: 0; padding: 6px; background: white; border-radius: 10px; text-align: center; }
img { width: 100%; height: 90px; object-fit: contain; }
.comparison strong { display: block; margin-top: 6px; }
</style>
