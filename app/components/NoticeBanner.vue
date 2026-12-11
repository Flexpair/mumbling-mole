<template>
  <Teleport to="body">
    <Transition name="notice-fade">
      <div v-if="notice" class="notice-banner">
        <p class="notice-banner-message" role="alert">{{ notice }}</p>
        <button
          type="button"
          class="notice-banner-dismiss"
          aria-label="Dismiss notice"
          @click="uiStore.dismissNotice()"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup>
import { Teleport, Transition } from 'vue';
import { storeToRefs } from 'pinia';
import { useUIStore } from '../stores/uiStore';

const uiStore = useUIStore();
const { notice } = storeToRefs(uiStore);
</script>

<style scoped>
.notice-fade-enter-active,
.notice-fade-leave-active {
  transition: opacity 0.2s ease;
}

.notice-fade-enter-from,
.notice-fade-leave-to {
  opacity: 0;
}
</style>
