<script setup>
import { onBeforeUnmount, onMounted } from 'vue';
import './party.css';

// Tints the site; the cake or the logo on the landing page holds the surprise.
onMounted(() => (document.documentElement.dataset.season = 'party'));
onBeforeUnmount(() => delete document.documentElement.dataset.season);
</script>

<template>
  <span hidden />
</template>
