<script setup>
import Voxel from './Voxel.vue';
import { enabled, toggleSeason } from '../season/season';
import './party.css';
</script>

<template>
  <button type="button" class="pa-toggle" :aria-pressed="enabled" aria-label="Party theme" title="Party theme" @click="toggleSeason">
    <Voxel name="hat" />
  </button>
</template>
