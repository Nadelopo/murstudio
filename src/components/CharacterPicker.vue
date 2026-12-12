<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { Check, ChevronDown, X } from '@lucide/vue'
import { characters, characterById, type CharacterId } from '../core/characters'
import { portrait } from '../scene/character'

const character = defineModel<CharacterId>({ required: true })
const current = computed(() => characterById(character.value))
const modal = useTemplateRef('modal')

function choose(id: CharacterId) {
  character.value = id
  modal.value?.close()
}
</script>

<template>
  <button class="character-toggle" aria-label="Выбрать персонажа" title="Выбрать персонажа"
    aria-haspopup="dialog" @click="modal?.showModal()">
    <img alt="" :src="portrait(current.id)" :style="{ backgroundColor: current.color }" />
    {{ current.name }}
    <ChevronDown aria-hidden="true" />
  </button>

  <dialog ref="modal" aria-labelledby="gallery-title" class="sheet gallery" @click.self="modal?.close()">
    <div>
      <div class="section-title">
        <h2 id="gallery-title">Персонажи</h2>
        <button class="reset" aria-label="Закрыть" @click="modal?.close()"><X aria-hidden="true" /></button>
      </div>
      <div class="characters">
        <button v-for="item in characters" :key="item.id" :aria-pressed="item.id === character"
          :style="{ '--tint': item.color }" @click="choose(item.id)">
          <img alt="" :class="{ tuber: item.id === 'potato' }" :src="portrait(item.id)" />
          <span>{{ item.name }}</span>
          <Check v-if="item.id === character" class="selected" aria-hidden="true" />
        </button>
      </div>
    </div>
  </dialog>
</template>
