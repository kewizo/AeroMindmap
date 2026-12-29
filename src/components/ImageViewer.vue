<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { t } from '../i18n'

const props = defineProps({
  src: { type: String, default: '' },
})
const emit = defineEmits(['close'])

const MIN_SCALE = 1
const MAX_SCALE = 8

const stage = ref(null)
const scale = ref(1)
const tx = ref(0)
const ty = ref(0)
const pointers = new Map()
let pinchStart = null
let panStart = null
let backdropStart = null

const transform = computed(
  () => `translate(${tx.value.toFixed(2)}px, ${ty.value.toFixed(2)}px) scale(${scale.value})`
)

function stageCenter() {
  const rect = stage.value?.getBoundingClientRect()
  if (!rect) return { x: 0, y: 0 }
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

function clampScale(value) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value))
}

function reset() {
  scale.value = 1
  tx.value = 0
  ty.value = 0
}

// 以某个屏幕点为锚点缩放：锚点下的图像内容保持不动。
function zoomAt(nextScale, clientX, clientY) {
  const center = stageCenter()
  const from = scale.value
  const to = clampScale(nextScale)
  if (Math.abs(to - from) < 0.0001) return
  const qx = (clientX - center.x - tx.value) / from
  const qy = (clientY - center.y - ty.value) / from
  tx.value += qx * (from - to)
  ty.value += qy * (from - to)
  scale.value = to
  if (to === 1) {
    tx.value = 0
    ty.value = 0
  }
}

function zoomBy(factor) {
  const center = stageCenter()
  zoomAt(scale.value * factor, center.x, center.y)
}

function onWheel(event) {
  event.preventDefault()
  const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12
  zoomAt(scale.value * factor, event.clientX, event.clientY)
}

function onPointerDown(event) {
  if (event.pointerType === 'mouse' && event.button !== 0) return
  stage.value?.setPointerCapture?.(event.pointerId)
  // 在空白处按下且没有拖动时才算点击背景，避免缩放后拖动背景被误关。
  backdropStart = event.target === stage.value ? { x: event.clientX, y: event.clientY } : null
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  if (pointers.size >= 2) {
    panStart = null
    const points = [...pointers.values()]
    pinchStart = {
      dist: Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) || 1,
      cx: (points[0].x + points[1].x) / 2,
      cy: (points[0].y + points[1].y) / 2,
      scale: scale.value,
      tx: tx.value,
      ty: ty.value,
    }
    return
  }
  pinchStart = null
  panStart = { x: event.clientX, y: event.clientY, tx: tx.value, ty: ty.value }
}

function onPointerMove(event) {
  if (!pointers.has(event.pointerId)) return
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  if (pointers.size >= 2 && pinchStart) {
    const points = [...pointers.values()]
    const dist = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) || 1
    const next = clampScale(pinchStart.scale * (dist / pinchStart.dist))
    const cx = (points[0].x + points[1].x) / 2
    const cy = (points[0].y + points[1].y) / 2
    const center = stageCenter()
    // 双指手势同时处理缩放与平移：初始中点下的内容跟到新的中点上。
    const qx = (pinchStart.cx - center.x - pinchStart.tx) / pinchStart.scale
    const qy = (pinchStart.cy - center.y - pinchStart.ty) / pinchStart.scale
    scale.value = next
    tx.value = cx - center.x - qx * next
    ty.value = cy - center.y - qy * next
    if (next === 1) {
      tx.value = 0
      ty.value = 0
    }
    return
  }
  if (panStart && pointers.size === 1) {
    tx.value = panStart.tx + (event.clientX - panStart.x)
    ty.value = panStart.ty + (event.clientY - panStart.y)
  }
}

function onPointerUp(event) {
  pointers.delete(event.pointerId)
  if (pointers.size < 2) pinchStart = null
  if (!pointers.size) panStart = null
  if (backdropStart) {
    const moved = Math.hypot(event.clientX - backdropStart.x, event.clientY - backdropStart.y)
    backdropStart = null
    if (moved < 8) emit('close')
  }
}

function onDoubleClick() {
  if (scale.value > 1) reset()
  else {
    const center = stageCenter()
    zoomAt(2.5, center.x, center.y)
  }
}

function onKeyDown(event) {
  if (event.key !== 'Escape') return
  event.stopPropagation()
  emit('close')
}

onMounted(() => {
  document.addEventListener('keydown', onKeyDown, true)
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeyDown, true)
})
</script>

<template>
  <Teleport to="body">
    <div class="image-viewer" role="dialog" aria-modal="true" :aria-label="t('查看图片')">
      <div class="image-viewer-bar">
        <button class="image-viewer-btn" :aria-label="t('缩小')" :title="t('缩小')" @click="zoomBy(1 / 1.4)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M6 12h12" />
          </svg>
        </button>
        <span class="image-viewer-scale">{{ Math.round(scale * 100) }}%</span>
        <button class="image-viewer-btn" :aria-label="t('放大')" :title="t('放大')" @click="zoomBy(1.4)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M12 6v12M6 12h12" />
          </svg>
        </button>
        <button class="image-viewer-btn" :aria-label="t('还原')" :title="t('还原')" @click="reset">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 9a8 8 0 1 1 2 8.5M4 4v5h5" />
          </svg>
        </button>
        <button class="image-viewer-btn close" :aria-label="t('关闭')" :title="t('关闭')" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>

      <div
        ref="stage"
        class="image-viewer-stage"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @wheel="onWheel"
        @dblclick="onDoubleClick"
      >
        <img
          class="image-viewer-img"
          :src="props.src"
          alt=""
          draggable="false"
          :style="{ transform }"
        />
      </div>
    </div>
  </Teleport>
</template>
