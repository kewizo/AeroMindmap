<script setup>
import { computed } from 'vue'
import { computeLayout } from '../model/layout'
import { settings, THEMES } from '../store/mindmap'

const props = defineProps({
  doc: { type: Object, required: true },
})

const theme = computed(() => THEMES.find((item) => item.name === settings.theme) || THEMES[0])
const docSettings = computed(() => props.doc.settings || {})

const layout = computed(() =>
  computeLayout(props.doc.root, {
    mode: docSettings.value.layout || 'both',
    edge: docSettings.value.edge || 'curve',
    colorMode: docSettings.value.colorMode || 'color',
    primary: theme.value.primary,
    palette: theme.value.palette,
  })
)

const viewBox = computed(() => {
  const { minX, minY, maxX, maxY } = layout.value.bounds
  const pad = 34
  const width = Math.max(1, maxX - minX + pad * 2)
  const height = Math.max(1, maxY - minY + pad * 2)
  return `${(minX - pad).toFixed(1)} ${(minY - pad).toFixed(1)} ${width.toFixed(1)} ${height.toFixed(1)}`
})

function nodeFill(node) {
  if (node.depth === 0) return node.bg || theme.value.primary
  if (node.depth === 1) return node.bg || node.color
  return node.bg || 'var(--node-fill)'
}

function nodeStroke(node) {
  if (node.depth === 0) return theme.value.primary
  return node.color
}

function nodeTextFill(node) {
  if (node.textColor) return node.textColor
  if (node.depth <= 1) return '#FFFFFF'
  return 'var(--ink)'
}

function textAnchor(node, line) {
  const align = line?.align || node.align
  return align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle'
}

function textX(node, line) {
  const align = line?.align || node.align
  if (align === 'left') return -node.w / 2 + 14
  if (align === 'right') return node.w / 2 - 14
  return 0
}
</script>

<template>
  <svg class="thumb-svg" :viewBox="viewBox" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
    <path
      v-for="edge in layout.edges"
      :key="edge.id"
      :d="edge.path"
      fill="none"
      :stroke="edge.color || 'var(--primary)'"
      :stroke-width="edge.depth === 1 ? 2.2 : 1.5"
      stroke-linecap="round"
      :opacity="edge.depth === 1 ? 0.45 : 0.3"
    />
    <g v-for="node in layout.nodes" :key="node.id" :transform="`translate(${node.x} ${node.y})`">
      <rect
        :x="-node.w / 2"
        :y="-node.h / 2"
        :width="node.w"
        :height="node.h"
        :rx="node.depth === 0 ? 14 : node.depth === 1 ? 11 : 9"
        :fill="nodeFill(node)"
        :stroke="nodeStroke(node)"
        :stroke-width="node.depth === 0 ? 2 : node.depth === 1 ? 1.5 : 1.2"
      />
      <image
        v-for="(image, imageIndex) in node.images"
        :key="`img-${imageIndex}`"
        :href="image.src"
        :x="image.x"
        :y="image.y"
        :width="image.w"
        :height="image.h"
        preserveAspectRatio="xMidYMid meet"
      />
      <template v-for="(block, blockIndex) in node.textBlocks" :key="`tb-${blockIndex}`">
        <text
          v-for="(line, lineIndex) in block.lines"
          :key="`line-${blockIndex}-${lineIndex}`"
          :x="textX(node, line)"
          :y="block.textOffsetY + (lineIndex - (block.lines.length - 1) / 2) * node.lineHeight"
          :text-anchor="textAnchor(node, line)"
          dominant-baseline="central"
          :font-size="node.fontSize"
          :font-weight="node.bold ? 700 : 500"
          :fill="nodeTextFill(node)"
        >
          <tspan
            v-for="(segment, segmentIndex) in line.segments"
            :key="segmentIndex"
            :fill="segment.color || nodeTextFill(node)"
          >{{ segment.text }}</tspan>
        </text>
      </template>
    </g>
  </svg>
</template>
