<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { phase } from '../season/season';
import { jingle } from './sound';
import './christmas.css';

// Recolors the site, lets the snow fall, and listens for "snow" typed anywhere outside a text
// field: the northern lights come out over a short flurry. From December 28 to January 5 it
// is fireworks instead.
const FLURRY_MS = 7000;
const COLORS = ['#ffd34d', '#ff4a5c', '#5dff8a', '#4aa8ff', '#ff7ab6'];
// two rings of square sparks drawn as box-shadows; the burst scales them out from the center
const ring = (count, radius) =>
  Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * Math.PI * 2;
    return `${Math.round(Math.cos(angle) * radius)}px ${Math.round(Math.sin(angle) * radius)}px 0 0 var(--c)`;
  });
const SPARKS = [...ring(20, 70), ...ring(12, 38)].join(', ');
const bursts = Array.from({ length: 7 }, (_, i) => ({
  left: `${12 + ((i * 37) % 76)}%`,
  top: `${14 + ((i * 23) % 34)}%`,
  '--c': COLORS[i % COLORS.length],
  boxShadow: SPARKS,
  animationDelay: `${(i * 0.85).toFixed(2)}s`,
}));
const flurry = ref(false);
let typed = '';
let timer = 0;

const onKey = (e) => {
  if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
  typed = (typed + e.key.toLowerCase()).slice(-4);
  if (typed !== 'snow' || flurry.value) return;
  typed = '';
  jingle();
  flurry.value = true;
  timer = setTimeout(() => (flurry.value = false), FLURRY_MS);
};

onMounted(() => {
  document.documentElement.dataset.season = 'christmas';
  window.addEventListener('keydown', onKey);
});

onBeforeUnmount(() => {
  delete document.documentElement.dataset.season;
  window.removeEventListener('keydown', onKey);
  clearTimeout(timer);
});
</script>

<template>
  <div class="xm-snow" aria-hidden="true"><i /><i /><i /></div>
  <div v-if="flurry && phase === 'newYear'" class="xm-flurry xm-flurry--fireworks" aria-hidden="true">
    <i v-for="(style, i) in bursts" :key="i" class="xm-burst" :style="style" />
  </div>
  <div v-else-if="flurry" class="xm-flurry" aria-hidden="true">
    <div class="xm-aurora"><i /><i /><i /></div>
    <div class="xm-snow xm-snow--storm"><i /><i /><i /></div>
  </div>
</template>
