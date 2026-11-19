<script setup lang="ts">
import { ref, useId } from 'vue'

defineProps<{ label: string; explanation: string }>()
const tooltipId = useId()
const dismissed = ref(false)

function show(event: MouseEvent) {
  dismissed.value = false
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus()
}
</script>

<template>
  <span class="metric-info" :class="{ dismissed }" @mouseleave="dismissed = false">
    <button
      type="button"
      :aria-label="`${label} 설명`"
      :aria-describedby="tooltipId"
      @click="show"
      @blur="dismissed = false"
      @keydown.esc.stop="dismissed = true"
    >i</button>
    <span :id="tooltipId" class="metric-tooltip" role="tooltip">{{ explanation }}</span>
  </span>
</template>

<style scoped>
.metric-info { position: absolute; inset: 0; pointer-events: none; }
.metric-info button {
  position: absolute;
  top: .5rem;
  right: .55rem;
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  min-height: 0;
  padding: 0;
  border-radius: 50%;
  background: #1e3048;
  color: #c8d7ec;
  font-size: .85rem;
  pointer-events: auto;
}
.metric-info button:hover, .metric-info button:focus-visible { color: var(--accent); }
.metric-tooltip {
  position: absolute;
  z-index: 5;
  top: 2.25rem;
  inset-inline: .4rem;
  padding: .6rem .7rem;
  background: #0c1728;
  border: 1px solid #405674;
  border-radius: .5rem;
  color: #eff5ff;
  font-size: .875rem;
  line-height: 1.5;
  box-shadow: 0 4px 12px #050a1280;
  visibility: hidden;
}
.metric-info:not(.dismissed) button:is(:hover, :focus) + .metric-tooltip,
.metric-info:not(.dismissed) .metric-tooltip:hover { visibility: visible; pointer-events: auto; }
</style>
