<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { Check, ChevronDown, ImagePlus, Pencil, Sparkles, Trash2, X } from '@lucide/vue'
import { characters, characterById, type CharacterId } from '../core/characters'
import { portrait } from '../scene/character'
import { fromPng, fromVector, readCharacter, type ArtAction, type ArtGrant, type ArtNotice, type CustomCharacter, type SvgCharacter } from '../art/model'
import { loadPng } from '../art/loadPng'
import { loadSvg } from '../art/loadSvg'
import { layerNames } from '../art/vector'
import { SvgImportError } from '../svg-face/importErrors'
import { blockedReport, faceReport, type Snapshot, type Report } from '../svg-face/report'
import SvgReport from '../svg-face/SvgReport.vue'
import { artThumbnail } from '../art/vectorView'
import FaceEditor from '../art/FaceEditor.vue'
import { presets } from '../art/geometry'
import type { Character } from '../art/model'
import ReactionDialog from '../reactions/ReactionDialog.vue'
import { maxRules, type ReactionRule } from '../reactions/rules'

const props = defineProps<{
  wardrobe: ArtNotice
  managed: boolean
  access: string
  authorize: (binding?: ArtGrant) => Promise<ArtGrant>
}>()
const character = defineModel<CharacterId>({ required: true })
const current = computed(() => characterById(character.value))
const modal = useTemplateRef('modal')
const upload = useTemplateRef('upload')
const editor = useTemplateRef('editor')
const custom = computed(() => props.wardrobe.character)
const active = computed(() => props.wardrobe.active ? custom.value : null)
const selectedName = computed(() => active.value?.name ?? current.value.name)
const preview = computed(() => custom.value ? artThumbnail(custom.value.layers[0]) : undefined)
const draft = shallowRef<CustomCharacter>()
const draftId = ref(0)
const previous = shallowRef<Snapshot>()
const blocked = shallowRef<{ info: Report; previous?: Snapshot }>()
const dropped = ref(0)
const hovering = ref(false)
const subject = shallowRef<Character>()
const ruleCount = computed(() => active.value?.rules.length ?? props.wardrobe.presetRules?.[character.value]?.length ?? 0)
const busy = ref(false)
const error = ref('')
const removing = ref(false)
let grant: ArtGrant | undefined
let svgRevision: number | undefined
let originalRules: ReactionRule[] = []
let availableRules: ReactionRule[] = []
let generation = 0

watch(() => props.wardrobe, () => { removing.value = false })

function resetImport() {
  previous.value = undefined
  blocked.value = undefined
  originalRules = []
  availableRules = []
  svgRevision = undefined
  dropped.value = 0
}

function open() {
  resetImport()
  grant = undefined
  error.value = ''
  removing.value = false
  modal.value?.showModal()
}

function close() {
  if (busy.value) return

  if (blocked.value && draft.value) {
    blocked.value = undefined
    error.value = ''
    modal.value?.close()
    return
  }
  dismiss()
}

function dismiss() {
  generation++
  resetImport()
  grant = undefined
  removing.value = false
  modal.value?.close()
}

async function run(action: (ticket: number) => Promise<void>) {
  if (busy.value) return

  error.value = ''
  busy.value = true
  const ticket = ++generation
  try {
    await action(ticket)
  } catch (reason) {
    if (ticket === generation) {
      error.value = reason instanceof Error ? reason.message : 'Не удалось сохранить персонажа. Повторите попытку.'
    }
  } finally {
    busy.value = false
  }
}

async function write(action: ArtAction, binding = grant) {
  const { token, expected } = await props.authorize(binding)
  if (action.action === 'save' && svgRevision !== undefined && expected !== svgRevision) {
    throw new Error('Рисунок уже изменился. Откройте настройки заново.')
  }
  const response = await fetch('/_mur/character', {
    method: 'POST',
    headers: {
      'X-Murstudio': 'panel', 'X-Murstudio-Access': token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ...action, expected }),
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  }).catch(() => null)
  if (!response) {
    throw new Error('Проверьте соединение и текущую версию в галерее.')
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new Error(data?.error ?? 'Нет доступа к сцене. Возобновите управление.')
  }
}

function choose(id: CharacterId) {
  if (busy.value) return
  if (!props.managed && !props.wardrobe.active) {
    character.value = id
    close()
    return
  }

  run(async () => {
    await write({ action: 'hide', preset: id })
    character.value = id
    dismiss()
  })
}

function selectCustom() {
  run(async () => {
    if (!active.value) {
      await write({ action: 'activate' })
    }
    dismiss()
  })
}

function remove() {
  run(async () => {
    await write({ action: props.wardrobe.broken ? 'discardBroken' : 'delete' })
    removing.value = false
    grant = undefined
  })
}

function confirmRemoval() {
  run(async () => {
    grant = await props.authorize()
    removing.value = true
  })
}

function isSvg(file: File) {
  return /\.svg$/i.test(file.name) || file.type === 'image/svg+xml'
}

function importSvg(file: File, name: string, before?: SvgCharacter) {
  if (svgRevision === undefined) {
    // Черновик готовится полностью локально. Фиксируем уже выданные права,
    // а создание новой сцены откладываем до явного применения.
    svgRevision = grant?.expected ?? props.wardrobe.revision
    if (!grant && props.access) {
      grant = { token: props.access, expected: svgRevision }
    }
    originalRules = before?.rules ?? (custom.value?.layers[0].kind === 'svg' ? custom.value.rules : [])
    availableRules = originalRules
  }
  if (before && before.rules !== availableRules) {
    // Учитываем изменения в диалоге правил, но не теряем цели, которые
    // отсутствовали только в промежуточной версии SVG.
    const hidden = originalRules.filter(rule => !availableRules.includes(rule))
    availableRules = before.rules
    originalRules = [...before.rules, ...hidden]
  }

  run(async ticket => {
    const older = before ?? (custom.value?.version === 2 ? custom.value : undefined)
    const comparison = blocked.value ? { info: blocked.value.info }
      : older ? { drawing: older, info: faceReport(older) } : undefined
    let candidate: SvgCharacter
    try {
      candidate = fromVector(await loadSvg(file), name)
    } catch (reason) {
      if (ticket !== generation) return
      if (!(reason instanceof SvgImportError)) {
        throw new Error('Не удалось открыть файл на устройстве. Повторите выбор файла.')
      }

      blocked.value = { info: blockedReport(reason), previous: comparison }
      modal.value?.showModal()
      return
    }
    if (ticket !== generation) return

    const targets = new Set(['hero', ...layerNames(candidate.layers[0])])
    candidate.rules = originalRules.filter(rule => targets.has(rule.target)).slice(0, maxRules)
    availableRules = candidate.rules
    dropped.value = originalRules.length - candidate.rules.length
    blocked.value = undefined
    previous.value = comparison
    modal.value?.close()
    draftId.value++
    draft.value = candidate
  })
}

function begin(file?: File, before?: SvgCharacter) {
  if (busy.value) return

  const name = file?.name.replace(/\.[^.]*$/, '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40) || 'Свой герой'
  if (file && isSvg(file)) {
    importSvg(file, name, before)
    return
  }
  if (file && (blocked.value || before)) {
    error.value = 'Выберите один исправленный файл SVG.'
    return
  }

  run(async ticket => {
    let candidate = custom.value
    if (file) {
      candidate = fromPng(await loadPng(file), name)
    }
    if (!candidate || ticket !== generation) return

    const binding = await props.authorize()
    if (ticket !== generation) return

    grant = binding
    modal.value?.close()
    draft.value = candidate
  })
}

function picked() {
  const field = upload.value!
  const file = field.files?.[0]
  field.value = ''
  if (file) {
    begin(file)
  }
}

function allowDrop(event: DragEvent) {
  if (!event.dataTransfer?.types.includes('Files')) {
    return false
  }
  event.preventDefault()
  const dialog = document.querySelectorAll('dialog[open]')
  return !busy.value && !props.wardrobe.broken && !subject.value && !removing.value &&
    (!dialog.length || (dialog.length === 1 && (modal.value?.open || !!editor.value?.currentSvg())))
}

function dragOver(event: DragEvent) {
  hovering.value = allowDrop(event)
  if (hovering.value && event.dataTransfer) {
    event.dataTransfer.dropEffect = 'copy'
  }
}

function dragLeave(event: DragEvent) {
  if (!event.relatedTarget) {
    hovering.value = false
  }
}

function drop(event: DragEvent) {
  hovering.value = false
  if (!allowDrop(event)) return

  const files = event.dataTransfer!.files
  const before = blocked.value ? undefined : editor.value?.currentSvg()
  if (!before && !modal.value?.open) {
    open()
  }
  if (files.length !== 1 || !isSvg(files[0])) {
    error.value = 'Перетащите один файл SVG.'
    return
  }
  begin(files[0], before)
}

onMounted(() => {
  window.addEventListener('dragover', dragOver)
  window.addEventListener('dragleave', dragLeave)
  window.addEventListener('drop', drop)
})

onBeforeUnmount(() => {
  generation++
  window.removeEventListener('dragover', dragOver)
  window.removeEventListener('dragleave', dragLeave)
  window.removeEventListener('drop', drop)
})

function apply(value: CustomCharacter) {
  run(async () => {
    await write({ action: 'save', character: readCharacter(value) })
    draft.value = undefined
    grant = undefined
    resetImport()
  })
}

function cancel() {
  if (busy.value) return
  draft.value = undefined
  subject.value = undefined
  grant = undefined
  open()
}

function reactions() {
  run(async ticket => {
    const binding = await props.authorize()
    if (ticket !== generation) return

    const id = character.value
    grant = binding
    modal.value?.close()
    subject.value = active.value ?? { ...presets.get(id)!, rules: props.wardrobe.presetRules?.[id] ?? [] }
  })
}

function saveRules(rules: ReactionRule[]) {
  const hero = subject.value
  if (!hero) return

  run(async () => {
    if (hero.id === 'custom') {
      await write({ action: 'save', character: readCharacter({ ...hero, rules }) })
    } else {
      if (hero.id !== character.value) {
        throw new Error('Персонаж изменился. Откройте настройки заново.')
      }
      await write({ action: 'rules', preset: hero.id, rules })
    }
    subject.value = undefined
    grant = undefined
  })
}
</script>

<template>
  <button class="character-toggle" aria-label="Выбрать персонажа" title="Выбрать персонажа"
    aria-haspopup="dialog" @click="open">
    <img v-show="!active" alt="" :src="portrait(current.id)" :style="{ backgroundColor: current.color }" />
    <img v-if="active" class="user-portrait" alt="" :src="preview" />
    <span>{{ selectedName }}</span>
    <ChevronDown aria-hidden="true" />
  </button>
  <div v-if="hovering" class="drop-target">Отпустите один SVG для примерки</div>

  <dialog ref="modal" aria-labelledby="gallery-title" class="sheet gallery"
    :class="{ hovering }"
    @click.self="close" @cancel.prevent="close">
    <div>
      <div class="section-title">
        <h2 id="gallery-title">{{ blocked ? 'Проверка SVG' : 'Персонажи' }}</h2>
        <button class="reset" aria-label="Закрыть" :disabled="busy" @click="close"><X aria-hidden="true" /></button>
      </div>
      <input ref="upload" type="file" :accept="blocked ? '.svg,image/svg+xml' : '.png,image/png,.svg,image/svg+xml'"
        hidden aria-label="Рисунок персонажа" @change="picked" />
      <template v-if="blocked">
        <SvgReport :info="blocked.info" :previous="blocked.previous" @replace="upload?.click()" />
        <button v-if="draft" class="reactions-toggle" :disabled="busy" @click="close">Вернуться к черновику</button>
      </template>
      <div v-else class="characters">
        <button v-for="item in characters" :key="item.id" :aria-pressed="!active && item.id === character"
          :style="{ '--tint': item.color }" :disabled="busy" @click="choose(item.id)">
          <img alt="" :class="{ tuber: item.id === 'potato' }" :src="portrait(item.id)" />
          <span>{{ item.name }}</span>
          <Check v-if="!active && item.id === character" class="selected" aria-hidden="true" />
        </button>
      </div>
      <section v-if="!blocked" class="personal" aria-label="Свой персонаж">
        <div class="personal-row">
          <h3>Свой персонаж</h3>
          <button v-if="!wardrobe.broken" class="import" :disabled="busy" @click="upload?.click()">
            <ImagePlus /> {{ custom ? 'Заменить' : 'Загрузить' }}
          </button>
        </div>
        <p v-if="wardrobe.broken" role="alert">Файл персонажа повреждён. Проверьте копию на диске или удалите повреждённый рисунок.</p>
        <p v-else>PNG до 6 МиБ или SVG до 512 КиБ. Можно перетащить SVG в студию. Группы eye-left, eye-right и mouth оживут автоматически.</p>
        <div v-if="removing" class="personal-row confirm">
          <strong>Удалить рисунок и разметку? Это действие нельзя отменить.</strong>
          <button :disabled="busy" @click="removing = false; grant = undefined">Отмена</button>
          <button class="remove" :disabled="busy" @click="remove">Удалить навсегда</button>
        </div>
        <div v-else-if="custom || wardrobe.broken" class="personal-row saved">
          <button v-if="custom" class="select-art" :aria-pressed="!!active" :disabled="busy" @click="selectCustom">
            <img :src="preview" alt="" />
            <span>{{ custom.name }}</span>
            <Check v-if="active" />
          </button>
          <button v-if="custom" :disabled="busy" @click="begin()"><Pencil /> Настроить лицо</button>
          <button class="remove" aria-label="Удалить рисунок" title="Удалить рисунок" :disabled="busy" @click="confirmRemoval">
            <Trash2 /><span v-if="wardrobe.broken">Удалить рисунок</span>
          </button>
        </div>
      </section>
      <p v-if="error && (blocked || !draft) && !subject" class="error" role="alert">{{ error }}</p>
      <button v-if="!wardrobe.broken && !blocked" class="reactions-toggle" aria-label="Реакции" aria-haspopup="dialog"
        :disabled="busy" @click="reactions">
        <Sparkles /><span>Реакции · {{ selectedName }}</span>
        <strong v-if="ruleCount">{{ ruleCount }}</strong>
      </button>
    </div>
  </dialog>
  <FaceEditor v-if="draft" ref="editor" :key="draftId" :character="draft" :busy="busy" :error="error"
    :previous="previous" :dropped="dropped" :suspended="!!blocked" :hovering="hovering"
    @apply="apply" @close="cancel" @replace="begin" />
  <ReactionDialog v-if="subject" :character="subject" :error="error" :busy="busy" @save="saveRules" @close="cancel" />
</template>

<style scoped>
.drop-target {
  position: fixed;
  inset: 14px;
  z-index: 20;
  pointer-events: none;
  display: grid;
  place-items: center;
  border: 3px dashed var(--active);
  border-radius: 30px;
  background: #f5efffe8;
  color: #6021b5;
  font-size: 24px;
}
.gallery.hovering { outline: 3px dashed var(--active); }
.gallery .error { margin-top: 10px; font-size: 15px; }
.character-toggle span, .select-art span {
  max-width: min(9em, 28vw);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.character-toggle .user-portrait { object-fit: contain; background: #ede6ff; }
.personal {
  border-top: 1px solid #e6e3f2;
  margin-top: 18px;
  padding-top: 16px;
  color: var(--ink);
  font-size: 15px;
}
.personal-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: space-between; }
.personal-row h3 { font-weight: 800; font-size: 18px; }
.personal-row button {
  gap: 6px;
  background: #f2ecff;
  color: #6121bb;
  font-weight: 750;
  border-radius: 12px;
  padding: 9px 12px;
  min-height: 40px;
}
.personal-row button:hover { background: #e9deff; }
.personal-row .import { background: #7027e8; color: white; }
.personal-row .import:hover { background: #621ad5; }
.personal-row .remove { color: #a32743; background: #fff0f2; }
.personal-row .lucide { height: 18px; width: 18px; }
.personal p { color: #5f5873; line-height: 1.5; margin-top: 9px; }
.personal p[role=alert] { color: #a32743; }
.saved, .confirm { margin-top: 12px; }
.saved .select-art { flex: 1; background: #f6f4fb; justify-content: flex-start; }
.select-art[aria-pressed=true] { box-shadow: inset 0 0 0 2px var(--purple); }
.select-art img { width: 44px; height: 44px; object-fit: contain; }
.confirm { justify-content: flex-end; white-space: normal; }
.confirm strong { width: 100%; }
.reactions-toggle {
  width: 100%;
  margin-top: 16px;
  min-height: 44px;
  padding: 8px 13px;
  color: #6121bb;
  background: #f2ecff;
  border-radius: 12px;
  font-size: 15px;
  gap: 7px;
}
.reactions-toggle:hover { background: #e9deff; }
.reactions-toggle span { overflow: hidden; text-overflow: ellipsis; }
.reactions-toggle strong { background: white; border-radius: 12px; padding: 2px 7px; }
.reactions-toggle .lucide { height: 18px; width: 18px; flex-shrink: 0; }
@media (width <= 460px) {
  .personal-row h3 { font-size: 16px; }
  .personal-row button { font-size: 14px; padding: 8px; }
  .saved .select-art { flex-basis: 100%; }
}
</style>
