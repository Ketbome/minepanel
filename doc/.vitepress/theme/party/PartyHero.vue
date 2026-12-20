<script setup>
import { ref } from 'vue';
import Voxel from './Voxel.vue';
import { date, phase } from '../season/season';
import { horn } from './sound';
import './party.css';

// On the landing terminal: a table with the cake (Minecraft's week) or Minepanel's logo in a
// party hat (Minepanel's week). A click blows out the candles or bounces the hat, and confetti falls.
const PARTY_MS = 4200;
const COLORS = ['#9dff3f', '#4aa8ff', '#ffd34d', '#ff6b6b', '#c3a6f2', '#f7a8c8'];
const pieces = Array.from({ length: 60 }, (_, i) => ({
  left: `${(i * 37) % 100}%`,
  '--t': `${(i * 53) % 90}%`,
  background: COLORS[i % COLORS.length],
  animationDelay: `${((i * 13) % 20) / 10}s`,
  animationDuration: `${2.2 + ((i * 7) % 10) / 10}s`,
}));
const party = ref(false);
const year = date.value.getFullYear();
let timer = 0;

const celebrate = () => {
  horn();
  party.value = false;
  requestAnimationFrame(() => (party.value = true));
  clearTimeout(timer);
  timer = setTimeout(() => (party.value = false), PARTY_MS);
};
</script>

<template>
  <div class="pa-hero">
    <Voxel name="table" />
    <button v-if="phase === 'minepanel'" type="button" class="pa-hero-piece pa-hero-logo" :class="{ 'is-party': party }" :aria-label="`Minepanel, ${year - 2025} years`" @click="celebrate">
      <Voxel name="hat" class="pa-hat" />
      <img src="/cubo.svg" alt="" />
    </button>
    <button v-else type="button" class="pa-hero-piece pa-hero-cake" :class="{ 'is-party': party }" :aria-label="`Birthday cake: Minecraft turns ${year - 2009}`" @click="celebrate">
      <Voxel name="cake" />
    </button>
  </div>
  <div v-if="party" class="pa-rain" aria-hidden="true">
    <i v-for="(style, i) in pieces" :key="i" :style="style" />
  </div>
</template>
