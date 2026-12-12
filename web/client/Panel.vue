<script setup lang="ts">
import { ref, watch, useTemplateRef } from 'vue'
import {
  Check, CircleCheck, CirclePlus, Copy, LockKeyhole, MonitorPlay, QrCode,
  RefreshCcw, ShieldCheck, Smartphone, Trash2, Wifi, Unplug,
} from '@lucide/vue'
import { characters, characterById } from '../../src/core/characters'
import { portrait } from '../../src/scene/character'
import { useOwner } from './owner'
import Avatar from './Avatar.vue'
import Invite from './Invite.vue'
import './panel.css'

const { scene, state, source, character, seconds, invitation, connected, waiting, error, storageError,
  status, choose, decide, open, send } = useOwner()
const copied = ref(false)
const manualCopy = ref(false)
const copyField = useTemplateRef('copyField')
const dialog = useTemplateRef('confirm')
const actions = {
  rotate: ['Перевыпустить ссылку?', 'Старый источник отключится. Вставьте новую ссылку в OBS и подтвердите получателя.', 'Перевыпустить'],
  viewer: ['Отозвать ссылку OBS?', 'Текущий вывод отключится. Чтобы показать персонажа снова, создайте новую ссылку.', 'Отозвать'],
  phone: ['Отключить телефон?', 'Мимика остановится. Для нового подключения понадобится другой QR.', 'Отключить'],
  delete: ['Удалить сцену?', 'Ссылка OBS и подключение телефона перестанут работать. Отменить удаление нельзя.', 'Удалить сцену'],
}
const action = ref<keyof typeof actions>('delete')
let copyTimer: number | undefined

function resetCopy() {
  clearTimeout(copyTimer)
  copied.value = false
  manualCopy.value = false
}
watch([source, () => !!state.value], resetCopy)
watch(copyField, input => input?.select())

async function copy() {
  resetCopy()
  const url = source.value
  try {
    await navigator.clipboard.writeText(url)
    if (url !== source.value) return
    copied.value = true
    copyTimer = window.setTimeout(resetCopy, 3500)
  } catch {
    manualCopy.value = url === source.value
  }
}

function ask(value: keyof typeof actions) {
  action.value = value
  dialog.value?.showModal()
}

function confirm() {
  dialog.value?.close()
  const type = action.value
  if (type === 'delete' || type === 'rotate') send({ type })
  else send({ type: 'revoke', role: type })
}
</script>

<template>
  <main class="panel">
    <header class="top">
      <div class="brand"><img src="/mark.svg" alt="" />Мурстудия</div>
      <span class="place"><Smartphone /> Телефон <span aria-hidden="true">→</span> OBS</span>
      <span class="network"><Wifi /> Одна сеть Wi-Fi</span>
    </header>
    <div class="workspace">
      <section class="canvas" aria-label="Предпросмотр персонажа">
        <span class="pill" :class="{ online: connected }" role="status">{{ status }}</span>
        <Avatar :character="character" />
        <div class="strip" role="group" aria-label="Персонаж">
          <button v-for="item of characters" :key="item.id" class="pick" :title="item.name"
            :disabled="waiting || (!!scene && !state)" :aria-pressed="character === item.id"
            :aria-label="item.name" :style="{ '--tile': item.color }" @click="choose(item.id)">
            <img :src="portrait(item.id)" alt="" />
          </button>
        </div>
      </section>

      <section class="controls">
        <div v-if="!state" class="intro">
          <div class="eyebrow"><MonitorPlay /> Мимика</div>
          <h1>{{ scene ? 'Ваша сцена' : 'Новая сцена' }}</h1>
          <p>Выбран персонаж «{{ characterById(character).name }}». Его движениями будет управлять камера телефона.</p>
          <ol class="guide">
            <li><span><MonitorPlay /></span><div><strong>Добавьте источник в OBS</strong><p>Скопируйте приватную ссылку в источник «Браузер».</p></div></li>
            <li><span><QrCode /></span><div><strong>Подключите телефон</strong><p>Сканируйте QR-код и сверьте фразу на двух экранах.</p></div></li>
          </ol>
          <button class="primary" :disabled="waiting" @click="open">
            <RefreshCcw v-if="scene" /><CirclePlus v-else />
            {{ waiting ? 'Подключаемся…' : scene ? 'Возобновить управление' : 'Создать сцену' }}
          </button>
        </div>
        <template v-else>
          <div class="title-line">
            <h1>Моя сцена</h1>
            <button type="button" class="icon-button" title="Удалить сцену" aria-label="Удалить сцену" @click="ask('delete')"><Trash2 /></button>
          </div>
          <section class="step">
            <h2><MonitorPlay /> Источник OBS <CircleCheck v-if="state.viewer" class="success" /></h2>
            <template v-if="state.pendingViewer">
              <strong>Подтвердите OBS</strong>
              <p>Разрешите просмотр, только если вы только что добавили источник.</p>
              <div class="row">
                <button class="primary" @click="decide('viewer', state.pendingViewer.id, true)">Подтвердить OBS</button>
                <button class="soft" @click="decide('viewer', state.pendingViewer.id, false)">Отказать</button>
              </div>
            </template>
            <template v-else-if="source">
              <p v-if="state.viewer">Источник подключён. Ссылка закреплена за этим браузером OBS.</p>
              <p v-else-if="state.bound">Откройте тот же источник «Браузер» в OBS. Для замены перевыпустите ссылку.</p>
              <p v-else>В OBS добавьте «Браузер», вставьте ссылку в URL и подтвердите источник здесь.</p>
              <button v-if="!state.viewer" class="primary" @click="copy">
                <Check v-if="copied" /><Copy v-else /> {{ copied ? 'Ссылка скопирована' : 'Скопировать ссылку OBS' }}
              </button>
              <label v-if="manualCopy && !state.viewer" class="manual">Скопируйте вручную. Не показывайте ссылку в эфире.
                <input ref="copyField" :value="source" readonly aria-label="Приватная ссылка" @focus="copyField?.select()" />
              </label>
              <div class="links">
                <button class="text-action" @click="ask('rotate')"><RefreshCcw /> Перевыпустить</button>
                <button class="text-action" @click="ask('viewer')"><Unplug /> Отозвать ссылку</button>
              </div>
            </template>
            <template v-else-if="state.hasLink">
              <p>Нет сохранённой копии ссылки. Если нужно подключить другой источник, перевыпустите её.</p>
              <button class="soft" @click="ask('rotate')"><RefreshCcw /> Перевыпустить</button>
              <button class="text-action" @click="ask('viewer')"><Unplug /> Отозвать ссылку</button>
            </template>
            <button v-else class="primary" @click="send({ type: 'rotate' })">Создать ссылку OBS</button>
          </section>
          <section class="step">
            <h2><Smartphone /> Телефон <CircleCheck v-if="state.phone" class="success" /></h2>
            <template v-if="state.pendingPhone">
              <p>Фраза на телефоне совпадает?</p>
              <strong class="phrase">{{ state.pendingPhone.phrase }}</strong>
              <div class="row">
                <button class="primary" @click="decide('phone', state.pendingPhone.id, true)">Подтвердить телефон</button>
                <button class="soft" @click="decide('phone', state.pendingPhone.id, false)">Отказать</button>
              </div>
            </template>
            <template v-else-if="state.phone">
              <p v-if="state.failed">Связь потеряна. Проверьте общую сеть Wi-Fi и нажмите «Повторить» на телефоне.</p>
              <p v-else-if="connected">Можно закрыть эту вкладку. На телефоне оставьте страницу открытой.</p>
              <p v-else>{{ state.viewer ? 'Если связь не появится, проверьте общую сеть Wi-Fi и повторите на телефоне.' : 'Телефон готов. Ждём источник OBS.' }}</p>
              <button class="soft" @click="ask('phone')"><Unplug /> Отключить телефон</button>
            </template>
            <template v-else-if="state.resumable">
              <p>Телефон может вернуться в течение двух минут. Если нужен новый QR или другой телефон, сначала отзовите доступ.</p>
              <button class="soft" @click="ask('phone')"><Unplug /> Отозвать доступ телефона</button>
            </template>
            <Invite v-else-if="invitation" :url="invitation" :seconds="seconds" @cancel="send({ type: 'revoke', role: 'phone' })" />
            <template v-else>
              <p>Подключите телефон к той же сети Wi-Fi. Одноразовый QR действует 90 секунд.</p>
              <button :class="state.viewer ? 'primary' : 'soft'" @click="send({ type: 'invite' })"><QrCode /> Подключить телефон</button>
            </template>
          </section>
        </template>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <p v-if="storageError" class="error" role="alert">Хранилище браузера недоступно. После закрытия вкладки управление сценой будет потеряно.</p>
        <p class="safety">
          <LockKeyhole v-if="scene" /><ShieldCheck v-else />
          {{ scene ? 'Не показывайте QR и ссылку OBS в эфире.' : 'Камера остаётся на телефоне. В OBS идут только параметры мимики.' }}
        </p>
      </section>
    </div>
    <dialog ref="confirm" aria-labelledby="confirm-title">
      <h2 id="confirm-title">{{ actions[action][0] }}</h2>
      <p>{{ actions[action][1] }}</p>
      <div class="row">
        <button class="soft" autofocus @click="dialog?.close()">Отмена</button>
        <button class="danger" @click="confirm">{{ actions[action][2] }}</button>
      </div>
    </dialog>
  </main>
</template>
