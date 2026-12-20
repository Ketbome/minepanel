<script setup>
import { defineAsyncComponent, onMounted, onUnmounted } from 'vue';
import { enabled, initSeason, season } from './season';

// The seasons cost nothing the rest of the year: art, styles and sounds sit in async chunks.
const props = defineProps({ part: { type: String, required: true } });

const parts = {
  halloween: {
    layer: defineAsyncComponent(() => import('../halloween/HalloweenLayer.vue')),
    toggle: defineAsyncComponent(() => import('../halloween/HalloweenToggle.vue')),
    hero: defineAsyncComponent(() => import('../halloween/HalloweenHero.vue')),
  },
  christmas: {
    layer: defineAsyncComponent(() => import('../christmas/ChristmasLayer.vue')),
    toggle: defineAsyncComponent(() => import('../christmas/ChristmasToggle.vue')),
    hero: defineAsyncComponent(() => import('../christmas/ChristmasHero.vue')),
  },
  easter: {
    layer: defineAsyncComponent(() => import('../easter/EasterLayer.vue')),
    toggle: defineAsyncComponent(() => import('../easter/EasterToggle.vue')),
    hero: defineAsyncComponent(() => import('../easter/EasterHero.vue')),
  },
  party: {
    layer: defineAsyncComponent(() => import('../party/PartyLayer.vue')),
    toggle: defineAsyncComponent(() => import('../party/PartyToggle.vue')),
    hero: defineAsyncComponent(() => import('../party/PartyHero.vue')),
  },
};

// again after each local midnight, so the season and its phase follow the day
let timer;
const schedule = () => {
  const now = new Date();
  timer = setTimeout(() => {
    initSeason();
    schedule();
  }, new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime() + 1000);
};

onMounted(() => {
  if (props.part !== 'layer') return;
  initSeason();
  schedule();
});
onUnmounted(() => clearTimeout(timer));
</script>

<template>
  <component :is="parts[season][part]" v-if="season && (part === 'toggle' || enabled)" />
</template>
