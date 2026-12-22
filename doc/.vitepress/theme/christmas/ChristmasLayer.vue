<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { aurora } from '../season/fx/aurora';
import { fireworks } from '../season/fx/fireworks';
import { snow } from '../season/fx/snow';
import { prefersStill } from '../season/fx/stage';
import { date, phase } from '../season/season';
import { jingle } from './sound';
import './christmas.css';

// Recolors the site, lets the snow fall, and listens for "snow" typed anywhere outside a text
// field: the northern lights come out over a short flurry. From December 28 to January 5 it
// is fireworks instead, ending with the year in gold.
const FLURRY_MS = 7000;
const SHOW_MS = 4500;
const flurry = ref(false);
const lights = ref(null);
const flakes = ref(null);
const show = ref(null);
let stops = [];
let typed = '';
let timer = 0;

const end = () => (flurry.value = false);
const stopAll = () => {
  for (const stop of stops) stop();
  stops = [];
};

const start = async () => {
  stopAll();
  jingle();
  flurry.value = true;
  await nextTick();
  // the fireworks end by themselves, except the still frame of reduced motion
  if (!show.value || prefersStill()) timer = setTimeout(end, FLURRY_MS);
  if (show.value) {
    const year = date.value.getFullYear() + (date.value.getMonth() === 11 ? 1 : 0);
    stops = [fireworks(show.value, { year, showMs: SHOW_MS, onDone: end }).stop];
  } else {
    stops = [aurora(lights.value), snow(flakes.value).stop];
  }
};

const onKey = (e) => {
  if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
  typed = (typed + e.key.toLowerCase()).slice(-4);
  if (typed !== 'snow' || flurry.value || stops.length) return;
  typed = '';
  clearTimeout(timer);
  start();
};

onMounted(() => {
  document.documentElement.dataset.season = 'christmas';
  window.addEventListener('keydown', onKey);
});

onBeforeUnmount(() => {
  delete document.documentElement.dataset.season;
  window.removeEventListener('keydown', onKey);
  clearTimeout(timer);
  stopAll();
});
</script>

<template>
  <div class="xm-snow" aria-hidden="true"><i /><i /><i /></div>
  <Transition name="xm-flurry" @after-leave="stopAll">
    <div v-if="flurry" class="xm-flurry" aria-hidden="true">
      <canvas v-if="phase === 'newYear'" ref="show" />
      <template v-else>
        <canvas ref="lights" class="xm-aurora" />
        <canvas ref="flakes" />
      </template>
    </div>
  </Transition>
</template>
