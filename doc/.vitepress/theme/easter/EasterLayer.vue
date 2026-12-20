<script setup>
import { onBeforeUnmount, onMounted } from 'vue';
import './easter.css';

// Recolors the site; the bunny on the landing page is the only surprise.
onMounted(() => (document.documentElement.dataset.season = 'easter'));
onBeforeUnmount(() => delete document.documentElement.dataset.season);
</script>

<template>
  <span hidden />
</template>
