<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { t } from '../i18n'
import { clickStep, pressStep } from '../utils/stepPress'
import { editorActions } from '../editor/bridge'

const props = defineProps({
  node: { type: Object, required: true },
  align: { type: String, default: '' },
  // 当前垂直对齐：表格内取当前单元格，普通节点取节点样式。
  valign: { type: String, default: '' },
  // 垂直对齐只对表格单元格有意义：光标不在单元格内时整组隐藏。
  inTableCell: { type: Boolean, default: false },
  format: { type: Object, default: null },
  hideBg: { type: Boolean, default: false },
})

const emit = defineEmits(['apply'])

const barEl = ref(null)

// 颜色/底色色块在栏的最右侧，选完后主动把格式栏收回最左，
// 用户可以直接继续调字号、对齐，不用再手动拖回来。
function resetBarScroll() {
  if (barEl.value) barEl.value.scrollLeft = 0
}

// nextTick 覆盖本次 DOM patch，再补一帧覆盖 WebView 的尺寸收敛。
function resetBarScrollSoon() {
  nextTick(resetBarScroll)
  requestAnimationFrame(resetBarScroll)
}

const TEXT_COLORS = ['#1F2A44', '#2563EB', '#EAB308', '#DC2626', '#16A34A', '#EC4899']
const BG_COLORS = ['', '#FFFFFF', '#EEF4FF', '#FFF3E0', '#E8FBF3', '#FDE8EE', '#F3EDFF', '#FFF9C4']
const MORE_COLORS = [
  '#171A2B',
  '#4B5170',
  '#FFFFFF',
  '#DC2626',
  '#EA580C',
  '#CA8A04',
  '#16A34A',
  '#0D9488',
  '#0891B2',
  '#2563EB',
  '#4F46E5',
  '#7C3AED',
  '#C026D3',
  '#DB2777',
  '#E11D48',
  '#B45309',
  '#65A30D',
  '#059669',
  '#0284C7',
  '#4338CA',
  '#9333EA',
  '#BE123C',
  '#64748B',
  '#F59E0B',
]

const paletteOpen = ref(false)
const paletteBtn = ref(null)
const palettePanel = ref(null)
const palettePos = ref({ left: 0, top: 0 })

const aligns = computed(() => [
  { value: 'left', label: t('左对齐'), path: 'M4 6h16M4 12h10M4 18h12' },
  { value: 'center', label: t('居中'), path: 'M4 6h16M7 12h10M6 18h12' },
  { value: 'right', label: t('右对齐'), path: 'M4 6h16M10 12h10M8 18h12' },
])

// 垂直对齐沿用 Word 式「箭头 + 基准线」图标，与工具面板里的一致。
const valigns = computed(() => [
  { value: 'top', label: t('顶端对齐'), path: 'M4 4h16M12 20V9M8.5 12.5 12 9l3.5 3.5' },
  {
    value: 'middle',
    label: t('垂直居中'),
    path: 'M4 12h16M12 3v4M9.5 4.5 12 7l2.5-2.5M12 21v-4M9.5 19.5 12 17l2.5 2.5',
  },
  { value: 'bottom', label: t('底端对齐'), path: 'M4 20h16M12 4v11M8.5 11.5 12 15l3.5-3.5' },
])

const size = computed(() => {
  const selectedSize = parseFloat(props.format?.fontSize || '')
  if (Number.isFinite(selectedSize) && selectedSize > 0) return Math.round(selectedSize)
  return Math.round(props.node.fontSize)
})
const activeAlign = computed(() => props.align || props.node.align)
const activeValign = computed(() => {
  const value = props.valign || props.node.vAlign
  return value === 'top' || value === 'bottom' ? value : 'middle'
})
// 编辑中直接读取 ProseMirror 的光标状态；非编辑态回退到节点样式。
const activeBold = computed(() => (props.format ? props.format.bold : props.node.bold))
const activeItalic = computed(() => (props.format ? props.format.italic : props.node.italic))
const activeUnderline = computed(() =>
  props.format ? props.format.underline : props.node.underline
)
const activeTextColor = computed(() => (props.format ? props.format.color : props.node.textColor))

function normalizeColor(value) {
  if (!value) return ''
  const probe = document.createElement('span')
  probe.style.color = value
  return probe.style.color || value
}

function isColorActive(color) {
  return normalizeColor(activeTextColor.value) === normalizeColor(color)
}

function apply(type, value) {
  emit('apply', { type, value })
  // 选完字体颜色/底色后格式栏回到最左。
  if (type === 'color' || type === 'bg') resetBarScrollSoon()
}

// 工具栏按下时告知画布保持编辑态与选区，避免按钮抢焦点导致刚选中的文字丢失。
function onInteract() {
  editorActions.keepEditing?.()
}

function changeSize(delta) {
  const next = Math.min(32, Math.max(10, size.value + delta))
  if (next !== size.value) apply('size', next)
}

function togglePalette() {
  if (paletteOpen.value) {
    paletteOpen.value = false
    return
  }
  const rect = paletteBtn.value?.getBoundingClientRect()
  if (!rect) return
  const width = 200
  const height = 150
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8))
  const top =
    rect.bottom + height + 8 > window.innerHeight ? Math.max(8, rect.top - height - 8) : rect.bottom + 8
  palettePos.value = { left, top }
  paletteOpen.value = true
}

function pickColor(color) {
  apply('color', color)
  paletteOpen.value = false
}

function onDocPointerDown(event) {
  if (!paletteOpen.value) return
  if (paletteBtn.value?.contains(event.target)) return
  if (palettePanel.value?.contains(event.target)) return
  paletteOpen.value = false
}

function onKeyDown(event) {
  if (event.key === 'Escape') paletteOpen.value = false
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocPointerDown, true)
  document.addEventListener('keydown', onKeyDown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  document.removeEventListener('keydown', onKeyDown)
})
</script>

<template>
  <div
    ref="barEl"
    class="format-bar"
    data-format-bar
    role="toolbar"
    :aria-label="t('节点格式')"
    @pointerdown="onInteract"
  >
    <slot name="leading"></slot>
    <button
      class="fmt-btn strong"
      :class="{ active: activeBold }"
      :title="t('加粗')"
      :aria-label="t('加粗')"
      @mousedown.prevent
      @click="apply('bold')"
    >
      B
    </button>
    <button
      class="fmt-btn italic"
      :class="{ active: activeItalic }"
      :title="t('斜体')"
      :aria-label="t('斜体')"
      @mousedown.prevent
      @click="apply('italic')"
    >
      I
    </button>
    <button
      class="fmt-btn underline"
      :class="{ active: activeUnderline }"
      :title="t('下划线')"
      :aria-label="t('下划线')"
      @mousedown.prevent
      @click="apply('underline')"
    >
      U
    </button>

    <span class="fmt-sep"></span>

    <div class="fmt-size">
      <button :title="t('减小字号')" :aria-label="t('减小字号')" @pointerdown.prevent="pressStep($event, () => changeSize(-1))" @click="clickStep($event, () => changeSize(-1))">−</button>
      <span>{{ size }}</span>
      <button :title="t('增大字号')" :aria-label="t('增大字号')" @pointerdown.prevent="pressStep($event, () => changeSize(1))" @click="clickStep($event, () => changeSize(1))">+</button>
    </div>

    <span class="fmt-sep"></span>

    <div class="fmt-align">
      <button
        v-for="item in aligns"
        :key="item.value"
        :class="{ active: activeAlign === item.value }"
        :title="item.label"
        :aria-label="item.label"
        @mousedown.prevent
        @click="apply('align', item.value)"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
          <path :d="item.path" />
        </svg>
      </button>
      <template v-if="inTableCell">
        <span class="fmt-sep"></span>
        <button
          v-for="item in valigns"
          :key="item.value"
          :class="{ active: activeValign === item.value }"
          :title="item.label"
          :aria-label="item.label"
          @mousedown.prevent
          @click="apply('valign', item.value)"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
            <path :d="item.path" />
          </svg>
        </button>
      </template>
    </div>
    <span class="fmt-sep"></span>

    <div class="fmt-swatches" :aria-label="t('文字颜色')">
      <span class="swatch-label">{{ t('字') }}</span>
      <button
        v-for="color in TEXT_COLORS"
        :key="color"
        class="swatch"
        :class="{ active: isColorActive(color) }"
        :style="{ background: color }"
        :title="t('文字颜色 {color}', { color })"
        :aria-label="t('文字颜色 {color}', { color })"
        @mousedown.prevent
        @click="apply('color', color)"
      ></button>
      <button
        ref="paletteBtn"
        class="swatch palette"
        :title="t('更多文字颜色')"
        :aria-label="t('更多文字颜色')"
        :aria-expanded="paletteOpen"
        @mousedown.prevent
        @click="togglePalette"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 3a9 9 0 1 0 0 18h1.4a1.8 1.8 0 0 0 1.2-3.1 1.8 1.8 0 0 1 1.2-3.1h1.6A3.6 3.6 0 0 0 21 11.2 8.2 8.2 0 0 0 12 3Z" />
          <circle cx="7.5" cy="10" r="1" fill="currentColor" stroke="none" />
          <circle cx="10.5" cy="6.8" r="1" fill="currentColor" stroke="none" />
          <circle cx="15" cy="7.2" r="1" fill="currentColor" stroke="none" />
        </svg>
      </button>
    </div>

    <Teleport to="body">
      <div
        v-if="paletteOpen"
        ref="palettePanel"
        class="color-popover"
        :style="{ left: `${palettePos.left}px`, top: `${palettePos.top}px` }"
        @pointerdown.stop="onInteract"
      >
        <button
          v-for="color in MORE_COLORS"
          :key="color"
          class="color-dot"
          :class="{ active: isColorActive(color) }"
          :style="{ background: color }"
          :title="color"
          :aria-label="t('文字颜色 {color}', { color })"
          @mousedown.prevent
          @click="pickColor(color)"
        ></button>
      </div>
    </Teleport>

    <template v-if="!hideBg">
      <span class="fmt-sep"></span>

      <div class="fmt-swatches" :aria-label="t('节点背景')">
        <span class="swatch-label">{{ t('底') }}</span>
        <button
          v-for="color in BG_COLORS"
          :key="color || 'none'"
          class="swatch"
          :class="{ active: node.bg === color, none: !color }"
          :style="color ? { background: color } : {}"
          :title="color ? t('节点背景 {color}', { color }) : t('默认背景')"
          :aria-label="color ? t('节点背景 {color}', { color }) : t('默认背景')"
          @mousedown.prevent
          @click="apply('bg', color)"
        ></button>
      </div>
    </template>
  </div>
</template>
