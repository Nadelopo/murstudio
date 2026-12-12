<script setup lang="ts">
import type { Owner } from './owner'

const props = defineProps<{ owner: Owner }>()
const { state, decide } = props.owner
</script>

<template>
  <div v-if="state?.pendingViewer" class="approval">
    <strong>Разрешить просмотр в OBS?</strong>
    <p>Подтвердите, только если вы сейчас добавили свой источник.</p>
    <div>
      <button class="primary" @click="decide('viewer', state.pendingViewer.id, true)">Подтвердить OBS</button>
      <button class="soft" @click="decide('viewer', state.pendingViewer.id, false)">Отказать</button>
    </div>
  </div>
  <div v-if="state?.pendingPhone" class="approval">
    <p>Сверьте фразу на телефоне. Подтверждение переключит эфир на телефон.</p>
    <strong class="phrase">{{ state.pendingPhone.phrase }}</strong>
    <div>
      <button class="primary" @click="decide('phone', state.pendingPhone.id, true)">Подтвердить телефон</button>
      <button class="soft" @click="decide('phone', state.pendingPhone.id, false)">Отказать</button>
    </div>
  </div>
</template>

<style scoped>
.approval {
  margin: 12px 0;
  padding: 14px;
  border-radius: 16px;
  background: #f3edff;
  color: #2e2252;
  font-size: 15px;
}
.approval p { margin: 4px 0; font-size: 14px; line-height: 1.4; }
.approval div { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
.approval button { padding: 10px 12px; font-size: 14px; border-radius: 12px; }
.approval .primary { background: #7429ed; color: white; }
.approval .soft { background: white; color: #5820af; }
.phrase { font-size: 22px; color: #6523c8; }
</style>
