<script setup>
import { ref } from 'vue';
import Voxel from './Voxel.vue';
import { hop } from './sound';
import './easter.css';

// On the landing terminal: a bunny sits on a grassy corner. Each click makes it hop and roll out
// an egg of the next color; the seventh clears the grass and starts over.
const EGGS = ['eggMint', 'eggLilac', 'eggButter', 'eggSky', 'eggRose', 'eggPeach'];
const SPOTS = [
  [58, 62],
  [70, 54],
  [64, 74],
  [80, 64],
  [50, 78],
  [76, 78],
];
const eggs = ref([]);
const hopping = ref(false);
let timer = 0;

const poke = () => {
  hop();
  hopping.value = false;
  requestAnimationFrame(() => (hopping.value = true));
  clearTimeout(timer);
  timer = setTimeout(() => (hopping.value = false), 650);
  eggs.value = eggs.value.length === EGGS.length ? [] : [...eggs.value, EGGS[eggs.value.length]];
};
</script>

<template>
  <div class="ea-hero">
    <Voxel name="patch" />
    <span v-for="(name, i) in eggs" :key="name" class="ea-rolled" :style="{ left: SPOTS[i][0] + '%', top: SPOTS[i][1] + '%' }">
      <Voxel :name="name" />
    </span>
    <button type="button" class="ea-hero-bunny" :class="{ 'is-hopping': hopping }" aria-label="Easter bunny" @click="poke">
      <Voxel name="bunny" />
    </button>
  </div>
</template>
