<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { t } from '../i18n'
import { editorActions } from '../editor/bridge'
import {
  RECENT_COLORS_MAX,
  buildColorGrid,
  filterColors,
  isHexColor,
  mergeRecentColor,
  parseColorQuery,
} from '../utils/color'

const props = defineProps({
  // color = 文字颜色，bg = 节点底色；两者共用同一份调色板。
  mode: { type: String, default: 'color' },
  value: { type: String, default: '' },
})
const emit = defineEmits(['confirm', 'close'])

const RECENT_KEY = 'aeromindmap.recentColors'
const GRID = buildColorGrid()

function loadRecent() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]')
    if (!Array.isArray(raw)) return []
    return raw
      .filter(isHexColor)
      .map((item) => String(item).toLowerCase())
      .slice(0, RECENT_COLORS_MAX)
  } catch {
    return []
  }
}

const recent = ref(loadRecent())
const query = ref('')
const selected = ref(isHexColor(props.value) ? String(props.value).toLowerCase() : '')

const title = computed(() =>
  props.mode === 'bg' ? t('节点背景调色板') : t('文字颜色调色板')
)

const parsed = computed(() => parseColorQuery(query.value))
const colors = computed(() => filterColors(GRID, parsed.value))

// 最近使用固定 5 个位置，不足时留占位，避免弹窗高度跳动。
const recentSlots = computed(() =>
  Array.from({ length: RECENT_COLORS_MAX }, (_, index) => recent.value[index] || '')
)

function pick(color) {
  selected.value = color
}

// 回车即可定位：完整色值直接选中，片段取筛选结果里的第一个。
function onEnter() {
  const { exact } = parsed.value
  if (exact) {
    selected.value = exact
    return
  }
  const first = colors.value[0]
  if (first) selected.value = first
}

function remember(color) {
  if (!isHexColor(color)) return
  recent.value = mergeRecentColor(recent.value, color)
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(recent.value))
  } catch {
    /* 隐私模式下写入失败时仍保留本次会话的最近色 */
  }
}

// 弹窗打开期间挂起失焦提交；关闭后把焦点与选区还给编辑器。
let holding = false
let savedRange = null
let savedOwner = null

onMounted(() => {
  if (editorActions.holdEditing) {
    editorActions.holdEditing(true)
    holding = true
  }
  const selection = typeof window === 'undefined' ? null : window.getSelection()
  const owner = typeof document === 'undefined' ? null : document.activeElement
  // 记下编辑区里的选区：输入框抢走焦点后，确定时才能把颜色应用到原来选中的文字上。
  if (selection?.rangeCount && owner?.isContentEditable) {
    savedRange = selection.getRangeAt(0).cloneRange()
    savedOwner = owner
  }
  document.addEventListener('keydown', onKeyDown)
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeyDown)
  if (holding) editorActions.holdEditing(false)
  holding = false
})

// 弹窗内的按钮不一定持有焦点，Esc 统一在文档级监听。
function onKeyDown(event) {
  if (event.key !== 'Escape') return
  event.stopPropagation()
  cancel()
}

function restoreSelection() {
  if (!savedRange || !savedOwner) return
  try {
    savedOwner.focus({ preventScroll: true })
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(savedRange)
  } catch {
    /* 选区所在的节点已被卸载时忽略 */
  }
  savedRange = null
  savedOwner = null
}

function confirm() {
  const color = selected.value
  if (props.mode !== 'bg' && !color) return
  remember(color)
  restoreSelection()
  emit('confirm', color)
  emit('close')
}

function cancel() {
  emit('close')
}
</script>

<template>
  <Teleport to="body">
    <div class="palette-scrim" @pointerdown.self="cancel"></div>
    <div
      class="palette-dialog"
      role="dialog"
      aria-modal="true"
      :aria-label="title"
      @pointerdown.stop
      @keydown.esc.stop.prevent="cancel"
    >
      <div class="palette-head">
        <span class="palette-title">{{ title }}</span>
        <button class="palette-close" :aria-label="t('关闭')" :title="t('关闭')" @click="cancel">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>

      <input
        v-model="query"
        class="palette-search"
        type="text"
        inputmode="text"
        autocapitalize="off"
        autocorrect="off"
        spellcheck="false"
        :placeholder="t('搜索色值，如 #2563EB、2563 或 rgb(37,99,235)')"
        :aria-label="t('搜索色值')"
        @keydown.enter.stop.prevent="onEnter"
      />

      <div v-if="colors.length" class="palette-grid">
        <button
          v-for="color in colors"
          :key="color"
          class="palette-swatch"
          :class="{ active: color === selected }"
          :style="{ background: color }"
          :title="color"
          :aria-label="t('颜色 {color}', { color })"
          :aria-pressed="color === selected"
          @click="pick(color)"
        ></button>
      </div>
      <div v-else class="palette-empty">{{ t('没有匹配的颜色') }}</div>

      <div class="palette-recent">
        <span class="palette-recent-label">{{ t('最近使用') }}</span>
        <div class="palette-recent-slots">
          <button
            v-for="(color, index) in recentSlots"
            :key="index"
            class="palette-swatch recent"
            :class="{ empty: !color, active: !!color && color === selected }"
            :style="color ? { background: color } : {}"
            :disabled="!color"
            :title="color || t('暂无最近使用')"
            :aria-label="color ? t('颜色 {color}', { color }) : t('暂无最近使用')"
            @click="color && pick(color)"
          ></button>
        </div>
      </div>

      <div class="palette-foot">
        <span
          class="palette-preview"
          :style="{ background: selected || 'transparent' }"
          aria-hidden="true"
        ></span>
        <span class="palette-value">{{ selected || t('未选择') }}</span>
        <button v-if="mode === 'bg'" class="palette-none" @click="pick('')">
          {{ t('无底色') }}
        </button>
        <button class="palette-cancel" @click="cancel">{{ t('取消') }}</button>
        <button class="palette-ok" :disabled="!selected && mode !== 'bg'" @click="confirm">
          {{ t('确定') }}
        </button>
      </div>
    </div>
  </Teleport>
</template>
