<script setup>
import { nextTick, onBeforeUnmount, ref } from 'vue';
import Voxel from './Voxel.vue';
import { confetti } from '../season/fx/confetti';
import { date, phase } from '../season/season';
import { horn } from './sound';
import './party.css';

// On the landing terminal: a table with the cake (Minecraft's week) or Minepanel's logo in a
// party hat (Minepanel's week). A click blows out the candles or tosses the hat, and the
// corners of the window shoot confetti.
const party = ref(false);
const year = date.value.getFullYear();
const canvas = ref(null);
const flying = ref(false);
let paper = null;
let timer = 0;

const swept = () => {
  paper?.stop();
  paper = null;
  flying.value = false;
};

const celebrate = async () => {
  horn();
  party.value = false;
  requestAnimationFrame(() => (party.value = true));
  clearTimeout(timer);
  timer = setTimeout(() => (party.value = false), 4200);
  flying.value = true;
  await nextTick();
  paper ??= confetti(canvas.value, { onDone: swept });
  paper.fire();
};

onBeforeUnmount(() => {
  clearTimeout(timer);
  paper?.stop();
});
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
  <!-- out of the tilted terminal, whose transform would trap a fixed canvas -->
  <Teleport v-if="flying" to="body">
    <canvas ref="canvas" class="pa-confetti" aria-hidden="true" />
  </Teleport>
</template>
