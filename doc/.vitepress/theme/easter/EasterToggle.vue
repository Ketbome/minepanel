<script setup>
import Voxel from './Voxel.vue';
import { enabled, toggleSeason } from '../season/season';
import './easter.css';
</script>

<template>
  <button type="button" class="ea-toggle" :aria-pressed="enabled" aria-label="Easter theme" title="Easter theme" @click="toggleSeason">
    <Voxel name="eggRose" />
  </button>
</template>
