<script setup lang="ts">
import { Smartphone, Wifi } from '@lucide/vue'
import { characters } from '../../src/core/characters'
import { portrait } from '../../src/scene/character'
import { useOwner } from './owner'
import Avatar from './Avatar.vue'
import Panel from './Panel.vue'
import './panel.css'

const owner = useOwner()
const { connected, status, character, waiting, scene, state, choose } = owner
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
      <Panel :owner="owner" />
    </div>
  </main>
</template>
