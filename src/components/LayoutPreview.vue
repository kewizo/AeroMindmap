<script setup>
import { computed } from 'vue'
import { horizontalEdgePath } from '../model/layout'

const props = defineProps({
  value: { type: String, default: 'both' },
  edge: { type: Boolean, default: false },
})

const edgePaths = computed(() => {
  if (!props.edge) return []
  const parent = { x: 24, y: 32, w: 20, h: 14 }
  const children = [
    { x: 70, y: 16, w: 18, h: 10 },
    { x: 70, y: 48, w: 18, h: 10 },
  ]
  return children.map((child) => horizontalEdgePath(parent, child, props.value, 1))
})
</script>

<template>
  <svg
    class="layout-preview-svg"
    viewBox="0 0 96 64"
    fill="none"
    stroke="currentColor"
    stroke-width="1.4"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <template v-if="edge">
      <path v-for="(d, index) in edgePaths" :key="index" :d="d" />
      <rect class="preview-root" x="14" y="25" width="20" height="14" rx="3.5" />
      <rect class="preview-node" x="61" y="11" width="18" height="10" rx="3" />
      <rect class="preview-node" x="61" y="43" width="18" height="10" rx="3" />
    </template>

    <template v-else-if="value === 'both'">
      <path d="M39 32H30M30 20V44M30 20H24M30 44H24" />
      <path d="M57 32H66M66 20V44M66 20H72M66 44H72" />
      <rect class="preview-node" x="8" y="15" width="16" height="10" rx="3" />
      <rect class="preview-node" x="8" y="39" width="16" height="10" rx="3" />
      <rect class="preview-node" x="72" y="15" width="16" height="10" rx="3" />
      <rect class="preview-node" x="72" y="39" width="16" height="10" rx="3" />
      <rect class="preview-root" x="39" y="26" width="18" height="12" rx="3.5" />
    </template>

    <template v-else-if="value === 'right'">
      <path d="M28 32H34M34 20V44M34 20H40M34 44H40M56 20H70" />
      <rect class="preview-root" x="10" y="26" width="18" height="12" rx="3.5" />
      <rect class="preview-node" x="40" y="15" width="16" height="10" rx="3" />
      <rect class="preview-node" x="40" y="39" width="16" height="10" rx="3" />
      <rect class="preview-node" x="70" y="15" width="16" height="10" rx="3" />
    </template>

    <template v-else-if="value === 'left'">
      <path d="M68 32H62M62 20V44M62 20H56M62 44H56M40 20H26" />
      <rect class="preview-root" x="68" y="26" width="18" height="12" rx="3.5" />
      <rect class="preview-node" x="40" y="15" width="16" height="10" rx="3" />
      <rect class="preview-node" x="40" y="39" width="16" height="10" rx="3" />
      <rect class="preview-node" x="10" y="15" width="16" height="10" rx="3" />
    </template>

    <template v-else-if="value === 'org'">
      <path d="M48 17V30M18 30H78M18 30V44M48 30V44M78 30V44" />
      <rect class="preview-root" x="39" y="5" width="18" height="12" rx="3.5" />
      <rect class="preview-node" x="10" y="44" width="16" height="10" rx="3" />
      <rect class="preview-node" x="40" y="44" width="16" height="10" rx="3" />
      <rect class="preview-node" x="70" y="44" width="16" height="10" rx="3" />
    </template>

    <template v-else-if="value === 'flowchart'">
      <path d="M48 16V22M26 22H70M26 22V28M70 22V28M26 40V50M70 40V50" />
      <rect class="preview-root" x="39" y="4" width="18" height="12" rx="3.5" />
      <rect class="preview-node" x="18" y="28" width="16" height="12" rx="3" />
      <rect class="preview-node" x="62" y="28" width="16" height="12" rx="3" />
      <rect class="preview-node" x="18" y="50" width="16" height="10" rx="3" />
      <rect class="preview-node" x="62" y="50" width="16" height="10" rx="3" />
    </template>

    <template v-else-if="value === 'timeline-h'">
      <path d="M8 42H88" opacity="0.7" />
      <path d="M20 42V28M48 42V28M76 42V28" />
      <circle class="preview-dot" cx="20" cy="42" r="2.8" />
      <circle class="preview-dot" cx="48" cy="42" r="2.8" />
      <circle class="preview-dot" cx="76" cy="42" r="2.8" />
      <rect class="preview-node" x="12" y="16" width="16" height="12" rx="3" />
      <rect class="preview-node" x="40" y="16" width="16" height="12" rx="3" />
      <rect class="preview-node" x="68" y="16" width="16" height="12" rx="3" />
    </template>

    <template v-else-if="value === 'timeline-v'">
      <path d="M18 8V56" opacity="0.7" />
      <path d="M18 16H30M18 32H30M18 48H30" />
      <circle class="preview-dot" cx="18" cy="16" r="2.8" />
      <circle class="preview-dot" cx="18" cy="32" r="2.8" />
      <circle class="preview-dot" cx="18" cy="48" r="2.8" />
      <rect class="preview-node" x="30" y="10" width="22" height="12" rx="3" />
      <rect class="preview-node" x="30" y="26" width="22" height="12" rx="3" />
      <rect class="preview-node" x="30" y="42" width="22" height="12" rx="3" />
    </template>

    <template v-else-if="value === 'bubble'">
      <path d="M48 26V16M48 38V48M39 32H24M57 32H72" />
      <rect class="preview-node" x="41" y="6" width="14" height="10" rx="3" />
      <rect class="preview-node" x="41" y="48" width="14" height="10" rx="3" />
      <rect class="preview-node" x="8" y="27" width="16" height="10" rx="3" />
      <rect class="preview-node" x="72" y="27" width="16" height="10" rx="3" />
      <rect class="preview-root" x="39" y="26" width="18" height="12" rx="3.5" />
    </template>

    <template v-else-if="value === 'logic'">
      <path d="M24 32H32M32 16V48M32 16H60M32 32H60M32 48H60" />
      <rect class="preview-root" x="6" y="26" width="18" height="12" rx="3.5" />
      <rect class="preview-node" x="60" y="11" width="20" height="10" rx="3" />
      <rect class="preview-node" x="60" y="27" width="20" height="10" rx="3" />
      <rect class="preview-node" x="60" y="43" width="20" height="10" rx="3" />
    </template>

    <template v-else-if="value === 'fishbone'">
      <path d="M20 32H92" />
      <path d="M34 32L24 18M66 32L56 18M50 32L40 46M82 32L72 46" />
      <rect class="preview-root" x="2" y="26" width="18" height="12" rx="3.5" />
      <rect class="preview-node" x="16" y="8" width="16" height="10" rx="3" />
      <rect class="preview-node" x="48" y="8" width="16" height="10" rx="3" />
      <rect class="preview-node" x="32" y="46" width="16" height="10" rx="3" />
      <rect class="preview-node" x="64" y="46" width="16" height="10" rx="3" />
    </template>

    <template v-else>
      <path d="M39 32H30M30 20V44M30 20H24M30 44H24" />
      <path d="M57 32H66M66 20V44M66 20H72M66 44H72" />
      <rect class="preview-node" x="8" y="15" width="16" height="10" rx="3" />
      <rect class="preview-node" x="8" y="39" width="16" height="10" rx="3" />
      <rect class="preview-node" x="72" y="15" width="16" height="10" rx="3" />
      <rect class="preview-node" x="72" y="39" width="16" height="10" rx="3" />
      <rect class="preview-root" x="39" y="26" width="18" height="12" rx="3.5" />
    </template>
  </svg>
</template>
