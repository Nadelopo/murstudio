<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { Check, ChevronDown, ImagePlus, Pencil, Sparkles, Trash2, X } from '@lucide/vue'
import { characters, characterById, type CharacterId } from '../core/characters'
import { portrait } from '../scene/character'
import { fromPng, fromVector, readCharacter, type ArtAction, type ArtGrant, type ArtNotice, type CustomCharacter } from '../art/model'
import { loadPng } from '../art/loadPng'
import { loadSvg } from '../art/loadSvg'
import { artThumbnail } from '../art/vectorView'
import FaceEditor from '../art/FaceEditor.vue'
import { presets } from '../art/geometry'
import type { Character } from '../art/model'
import ReactionDialog from '../reactions/ReactionDialog.vue'
import type { ReactionRule } from '../reactions/rules'

const props = defineProps<{
  wardrobe: ArtNotice
  managed: boolean
  authorize: (binding?: ArtGrant) => Promise<ArtGrant>
}>()
const character = defineModel<CharacterId>({ required: true })
const current = computed(() => characterById(character.value))
const modal = useTemplateRef('modal')
const upload = useTemplateRef('upload')
const custom = computed(() => props.wardrobe.character)
const active = computed(() => props.wardrobe.active ? custom.value : null)
const selectedName = computed(() => active.value?.name ?? current.value.name)
const preview = computed(() => custom.value ? artThumbnail(custom.value.layers[0]) : undefined)
const draft = shallowRef<CustomCharacter>()
const subject = shallowRef<Character>()
const ruleCount = computed(() => active.value?.rules.length ?? props.wardrobe.presetRules?.[character.value]?.length ?? 0)
const busy = ref(false)
const error = ref('')
const removing = ref(false)
let grant: ArtGrant | undefined
let generation = 0

watch(() => props.wardrobe, () => { removing.value = false })
onBeforeUnmount(() => { generation++ })

function open() {
  grant = undefined
  error.value = ''
  removing.value = false
  modal.value?.showModal()
}

function close() {
  if (busy.value) return

  dismiss()
}

function dismiss() {
  generation++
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

function begin(file?: File) {
  run(async ticket => {
    let candidate = custom.value
    if (file) {
      const name = file.name.replace(/\.[^.]*$/, '').trim().slice(0, 40) || 'Свой герой'
      if (/\.svg$/i.test(file.name) || file.type === 'image/svg+xml') {
        try {
          candidate = fromVector(await loadSvg(file), name)
        } catch (reason) {
          const message = reason instanceof Error ? reason.message : 'Не удалось прочитать SVG.'
          throw new Error(message + ' Можно экспортировать рисунок в PNG.')
        }
      } else {
        candidate = fromPng(await loadPng(file), name)
      }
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

function apply(value: CustomCharacter) {
  run(async () => {
    await write({ action: 'save', character: readCharacter(value) })
    draft.value = undefined
    grant = undefined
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

  <dialog ref="modal" aria-labelledby="gallery-title" class="sheet gallery"
    @click.self="close" @cancel.prevent="close">
    <div>
      <div class="section-title">
        <h2 id="gallery-title">Персонажи</h2>
        <button class="reset" aria-label="Закрыть" :disabled="busy" @click="close"><X aria-hidden="true" /></button>
      </div>
      <div class="characters">
        <button v-for="item in characters" :key="item.id" :aria-pressed="!active && item.id === character"
          :style="{ '--tint': item.color }" :disabled="busy" @click="choose(item.id)">
          <img alt="" :class="{ tuber: item.id === 'potato' }" :src="portrait(item.id)" />
          <span>{{ item.name }}</span>
          <Check v-if="!active && item.id === character" class="selected" aria-hidden="true" />
        </button>
      </div>
      <section class="personal" aria-label="Свой персонаж">
        <div class="personal-row">
          <h3>Свой персонаж</h3>
          <button v-if="!wardrobe.broken" class="import" :disabled="busy" @click="upload?.click()">
            <ImagePlus /> {{ custom ? 'Заменить' : 'Загрузить' }}
          </button>
          <input ref="upload" type="file" accept=".png,image/png,.svg,image/svg+xml" hidden aria-label="Рисунок персонажа" @change="picked" />
        </div>
        <p v-if="wardrobe.broken" role="alert">Файл персонажа повреждён. Проверьте копию на диске или удалите повреждённый рисунок.</p>
        <p v-else-if="!custom">PNG до 6 МиБ или простой SVG до 512 КиБ. Разметьте глаза и рот после загрузки.</p>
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
        <p v-if="error && !draft && !subject" role="alert">{{ error }}</p>
      </section>
      <button v-if="!wardrobe.broken" class="reactions-toggle" aria-label="Реакции" aria-haspopup="dialog"
        :disabled="busy" @click="reactions">
        <Sparkles /><span>Реакции · {{ selectedName }}</span>
        <strong v-if="ruleCount">{{ ruleCount }}</strong>
      </button>
    </div>
  </dialog>
  <FaceEditor v-if="draft" :character="draft" :busy="busy" :error="error" @apply="apply" @close="cancel" />
  <ReactionDialog v-if="subject" :character="subject" :error="error" :busy="busy" @save="saveRules" @close="cancel" />
</template>

<style scoped>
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
