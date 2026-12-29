<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import NodeAdjustSheet from './NodeAdjustSheet.vue'
import NodeSearchPanel from './NodeSearchPanel.vue'
import { t } from '../i18n'
import { clickStep, pressStep } from '../utils/stepPress'
import { editorActions, editorState } from '../editor/bridge'
import {
  addChild,
  addSibling,
  beginEdit,
  findNode,
  editorSelection,
  insertTable,
  addNodeImages,
  setNodeLink,
  state,
  toggleCollapse,
  toggleHighlight as applyHighlight,
  updateNodeStyle,
} from '../store/mindmap'

const emit = defineEmits(['fit', 'focus-node'])

const moreOpen = ref(false)
const morePanel = ref(null)
const moreBtn = ref(null)
const fileInput = ref(null)
const linkEditing = ref(false)
const linkDraft = ref('')
const adjustOpen = ref(false)
const searchOpen = ref(false)
const tablePickerOpen = ref(false)
const tableRows = ref(3)
const tableCols = ref(3)

// 键盘高度：iOS Safari 只缩 visualViewport 不缩布局视口，用差值把底部栏顶到键盘上方。
const keyboardInset = ref(0)
let viewportRaf = 0

function measureKeyboardInset() {
  viewportRaf = 0
  if (typeof window === 'undefined') return
  const viewport = window.visualViewport
  const layoutHeight = window.innerHeight || document.documentElement.clientHeight || 0
  const visibleHeight = viewport?.height || layoutHeight
  const offsetTop = viewport?.offsetTop || 0
  const raw = layoutHeight - visibleHeight - offsetTop
  // 小于 90px 的多为地址栏收缩等浏览器 UI 变化，不当作键盘，避免底部栏抖动。
  const inset = raw > 90 ? Math.round(raw) : 0
  if (Math.abs(inset - keyboardInset.value) > 1) keyboardInset.value = inset
}

function scheduleViewportMeasure() {
  if (viewportRaf) return
  viewportRaf = requestAnimationFrame(measureKeyboardInset)
}

const dockStyle = computed(() =>
  keyboardInset.value > 0
    ? { bottom: `calc(${keyboardInset.value + 14}px + env(safe-area-inset-bottom))` }
    : null
)

onMounted(() => {
  window.visualViewport?.addEventListener('resize', scheduleViewportMeasure)
  window.visualViewport?.addEventListener('scroll', scheduleViewportMeasure)
  window.addEventListener('resize', scheduleViewportMeasure)
  window.addEventListener('orientationchange', scheduleViewportMeasure)
  scheduleViewportMeasure()
})

const selectedHit = computed(() => findNode(state.selectedId))
const selected = computed(() => selectedHit.value?.node || null)
const canSibling = computed(() => !!selectedHit.value?.parent)
const hasChildren = computed(() => !!selected.value?.children?.length)
const highlighted = computed(() =>
  state.editingId && editorState.active
    ? editorState.highlight
    : !!selected.value?.style?.highlightRanges?.length
)

const canAdjust = computed(() => !!selected.value)
// 换行按钮只要“按下时闪一下”：pointerdown.prevent 会抑制浏览器原生的 :active，
// 所以用本地状态自己给按下反馈，松手/移出立刻恢复常态。
const breakPressed = ref(false)

function pressLineBreak(event) {
  event?.preventDefault?.()
  breakPressed.value = true
  insertLineBreak(event)
}

function releaseLineBreak() {
  breakPressed.value = false
}

// “工具”（四宫格）按钮不代表任何持续状态：只在按下瞬间高亮，松手立即恢复，
// 打开工具面板期间也不保持高亮。
const toolPressed = ref(false)
// “居中显示”也不代表任何持续状态：与换行、工具按钮一样只在按下瞬间高亮。
const fitPressed = ref(false)
// “收起/展开”同理：只在按下时闪一下，松开后由节点真实折叠状态决定图标，不再常亮。
const collapsePressed = ref(false)

// 打开工具面板不结束编辑：面板调整实时写回节点，关闭后光标与选区仍在原处。
function openAdjust() {
  if (!canAdjust.value) return
  editorActions.holdEditing?.(true)
  closeMore()
  adjustOpen.value = true
}

function closeAdjust() {
  if (!adjustOpen.value) return
  adjustOpen.value = false
  editorActions.holdEditing?.(false)
}

function insertBreakIntoCell() {
  const el = document.querySelector('.cell-editor-input')
  if (!el || el.tagName !== 'TEXTAREA') return false
  el.focus()
  const start = typeof el.selectionStart === 'number' ? el.selectionStart : el.value.length
  const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : start
  el.setRangeText('\n', start, end, 'end')
  el.dispatchEvent(new Event('input', { bubbles: true }))
  return true
}

function insertBreakIntoEditor() {
  const el = document.querySelector('.node-editor-content')
  if (!el) return false
  el.focus()
  const selection = window.getSelection()
  let range = null
  if (selection?.rangeCount) {
    const current = selection.getRangeAt(0)
    if (el.contains(current.startContainer)) range = current
  }
  if (!range) {
    range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
  }
  range.deleteContents()
  const br = document.createElement('br')
  range.insertNode(br)
  const tail = document.createTextNode('')
  br.parentNode.insertBefore(tail, br.nextSibling)
  range.setStart(tail, 0)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  return true
}

function insertLineBreak(event) {
  event?.preventDefault?.()
  if (insertBreakIntoCell()) return
  if (!selected.value) return
  const id = state.selectedId
  // 编辑中直接交给 ProseMirror 插入硬换行，内容与工具栏状态同步。
  if (state.editingId === id && editorState.active && editorActions.lineBreak) {
    editorActions.lineBreak()
    return
  }
  beginEdit(id)
  setTimeout(() => editorActions.lineBreak?.(), 60)
}
const letterSpacing = computed(() => Number(selected.value?.style?.letterSpacing) || 0)
const lineSpacing = computed(() => {
  const value = Number(selected.value?.style?.lineSpacing) || 1.42
  return Math.round(value * 10) / 10
})

// 编辑中改字间距/行间距：走编辑会话的实时样式，节点与编辑层立刻同步；
// 非编辑态直接写节点样式并记一条历史。
function applySpacing(patch) {
  if (!selected.value) return
  if (state.editingId === state.selectedId && editorActions.applyNodeStyle) {
    editorActions.applyNodeStyle(patch)
    return
  }
  updateNodeStyle(patch)
}

function stepLetter(delta) {
  if (!selected.value) return
  const next = Math.min(8, Math.max(-2, letterSpacing.value + delta))
  applySpacing({ letterSpacing: next })
}

function stepLine(delta) {
  if (!selected.value) return
  const next = Math.round(Math.min(2.4, Math.max(1, lineSpacing.value + delta)) * 10) / 10
  applySpacing({ lineSpacing: next })
}

function captureLiveSelection() {
  const id = state.selectedId
  if (!id || state.editingId !== id) return
  const el = document.querySelector('.node-editor-content')
  if (!el) return
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount) return
  const range = selection.getRangeAt(0)
  if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return
  const prefix = document.createRange()
  prefix.selectNodeContents(el)
  prefix.setEnd(range.startContainer, range.startOffset)
  const start = prefix.toString().length
  const end = start + range.toString().length
  editorSelection.id = id
  editorSelection.start = Math.min(start, end)
  editorSelection.end = Math.max(start, end)
}

function toggleHighlight() {
  if (!selected.value) return
  // 编辑中交给 ProseMirror，让荧光进入编辑器自己的撤销栈。
  if (state.editingId && editorState.active && editorActions.toggleHighlight) {
    editorActions.toggleHighlight()
    return
  }
  const editing = !!state.editingId && state.editingId === state.selectedId
  const range =
    editing && editorSelection.id === state.selectedId
      ? { start: editorSelection.start, end: editorSelection.end }
      : null
  applyHighlight(range)
}

function openTablePicker() {
  closeMore()
  tableRows.value = 3
  tableCols.value = 3
  tablePickerOpen.value = true
}

function clampTableCount(value) {
  const number = Math.round(Number(value))
  if (!Number.isFinite(number)) return 3
  return Math.min(10, Math.max(1, number))
}

function confirmTablePick() {
  if (!selected.value) return
  tableRows.value = clampTableCount(tableRows.value)
  tableCols.value = clampTableCount(tableCols.value)
  insertTable(tableRows.value, tableCols.value)
  tablePickerOpen.value = false
}

function pickImage() {
  if (!selected.value) return
  fileInput.value?.click()
}

function closeMore() {
  moreOpen.value = false
  linkEditing.value = false
}

function toggleMore() {
  if (state.readOnly) return
  moreOpen.value = !moreOpen.value
  if (!moreOpen.value) linkEditing.value = false
}

// 只读模式的搜索：列出所有命中节点，点一条就关闭面板、选中并居中该节点。
function openSearch() {
  closeMore()
  searchOpen.value = true
}

function onSearchSelect(id) {
  searchOpen.value = false
  emit('focus-node', id)
}

function onDocPointerDown(event) {
  if (!moreOpen.value) return
  if (morePanel.value?.contains(event.target)) return
  if (moreBtn.value?.contains(event.target)) return
  closeMore()
}

watch(moreOpen, (open) => {
  if (open) document.addEventListener('pointerdown', onDocPointerDown, true)
  else document.removeEventListener('pointerdown', onDocPointerDown, true)
})

// 切到只读时收起所有编辑类浮层。
watch(
  () => state.readOnly,
  (readOnly) => {
    if (!readOnly) return
    closeMore()
    tablePickerOpen.value = false
    searchOpen.value = false
    closeAdjust()
  }
)

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  window.visualViewport?.removeEventListener('resize', scheduleViewportMeasure)
  window.visualViewport?.removeEventListener('scroll', scheduleViewportMeasure)
  window.removeEventListener('resize', scheduleViewportMeasure)
  window.removeEventListener('orientationchange', scheduleViewportMeasure)
  if (viewportRaf) cancelAnimationFrame(viewportRaf)
})

function readImageFile(file) {
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => {
      const image = new Image()
      image.onload = () =>
        resolve({ src: String(reader.result), w: image.naturalWidth, h: image.naturalHeight })
      image.onerror = () => resolve(null)
      image.src = String(reader.result)
    }
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(file)
  })
}

// 多选插入：一次选多张按选择顺序追加到当前节点，已有图片保持不动。
async function onImageChange(event) {
  const files = Array.from(event.target.files || [])
  event.target.value = ''
  if (!files.length || !selected.value) return
  const targetId = state.selectedId
  const list = (await Promise.all(files.map(readImageFile))).filter(Boolean)
  if (!list.length) return
  addNodeImages(targetId, list)
  closeMore()
}

function insertLink() {
  if (!selected.value) return
  linkDraft.value = selected.value.link || ''
  linkEditing.value = true
}

function applyLink() {
  setNodeLink(state.selectedId, linkDraft.value.trim())
  linkEditing.value = false
  closeMore()
}

function removeLink() {
  setNodeLink(state.selectedId, '')
  linkEditing.value = false
  closeMore()
}
</script>

<template>
  <div class="bottom-dock" :style="dockStyle">
    <div v-if="moreOpen" class="more-mask" @pointerdown="closeMore"></div>

    <div v-if="moreOpen" ref="morePanel" class="more-popover" @pointerdown.stop>
      <div class="more-row">
        <span>{{ t('字间距') }}</span>
        <div class="stepper">
          <button :disabled="!selected" :aria-label="t('减小字间距')" @pointerdown.prevent="pressStep($event, () => stepLetter(-1))" @click="clickStep($event, () => stepLetter(-1))">−</button>
          <em>{{ letterSpacing }}</em>
          <button :disabled="!selected" :aria-label="t('增大字间距')" @pointerdown.prevent="pressStep($event, () => stepLetter(1))" @click="clickStep($event, () => stepLetter(1))">+</button>
        </div>
      </div>
      <div class="more-row">
        <span>{{ t('行间距') }}</span>
        <div class="stepper">
          <button :disabled="!selected" :aria-label="t('减小行间距')" @pointerdown.prevent="pressStep($event, () => stepLine(-0.1))" @click="clickStep($event, () => stepLine(-0.1))">−</button>
          <em>{{ lineSpacing.toFixed(1) }}</em>
          <button :disabled="!selected" :aria-label="t('增大行间距')" @pointerdown.prevent="pressStep($event, () => stepLine(0.1))" @click="clickStep($event, () => stepLine(0.1))">+</button>
        </div>
      </div>
      <div class="more-sep"></div>
      <template v-if="!linkEditing">
        <button class="more-action" :disabled="!selected" @click="pickImage">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="3" width="18" height="18" rx="3" />
            <circle cx="8.5" cy="8.5" r="1.6" />
            <path d="M21 15.5l-4.5-4.5L7 20" />
          </svg>
          {{ t('插入图片') }}
        </button>
        <button class="more-action" :disabled="!selected" @click="openTablePicker">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
            <path d="M3.5 9.5h17M3.5 14.5h17M9 4.5v15M15 4.5v15" />
          </svg>
          {{ t('插入表格') }}
        </button>
        <button class="more-action" :disabled="!selected" @click="insertLink">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
            <path d="M10 13a4.5 4.5 0 0 0 6.4 0l2.6-2.6a4.5 4.5 0 0 0-6.4-6.4L11.4 5.2" />
            <path d="M14 11a4.5 4.5 0 0 0-6.4 0L5 13.6a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2" />
          </svg>
          {{ t('插入链接') }}
        </button>
      </template>
      <template v-else>
        <input
          v-model="linkDraft"
          class="more-link-input"
          placeholder="https://"
          spellcheck="false"
          @keydown.enter.prevent="applyLink"
        />
        <div class="more-link-actions">
          <button class="ghost-btn" @click="linkEditing = false">{{ t('取消') }}</button>
          <button class="ghost-btn danger" @click="removeLink">{{ t('移除') }}</button>
          <button class="ghost-btn primary" @click="applyLink">{{ t('确定') }}</button>
        </div>
      </template>
      <input ref="fileInput" type="file" accept="image/*" multiple hidden @change="onImageChange" />
    </div>

    <div
      class="bottom-toolbar"
      :class="{ 'is-readonly': state.readOnly }"
      role="toolbar"
      :aria-label="t('节点操作')"
      @pointerdown="editorActions.keepEditing?.()"
    >
      <button
        v-if="!state.readOnly"
        class="tool-btn"
        :title="t('新增分支')"
        :aria-label="t('新增分支')"
        @mousedown.prevent
        @click="addChild()"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <rect x="2.5" y="8.5" width="7" height="7" rx="2" />
          <path d="M9.5 12h4.2M13.7 12l4.3-4.6M13.7 12l4.3 4.6" />
          <circle cx="19.5" cy="6.6" r="1.5" />
          <circle cx="19.5" cy="17.4" r="1.5" />
        </svg>
      </button>

      <button
        v-if="!state.readOnly"
        class="tool-btn"
        :title="t('新增同类节点')"
        :aria-label="t('新增同类节点')"
        :disabled="!canSibling"
        @mousedown.prevent
        @click="addSibling()"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <rect x="2.5" y="5" width="8" height="6" rx="2" />
          <rect x="13.5" y="5" width="8" height="6" rx="2" opacity="0.45" />
          <path d="M12 14v6M9 17h6" />
        </svg>
      </button>

      <button
        v-if="!state.readOnly"
        class="tool-btn"
        :class="{ active: breakPressed }"
        :title="t('节点内换行')"
        :aria-label="t('节点内换行')"
        :disabled="!selected"
        @pointerdown.prevent="pressLineBreak"
        @pointerup="releaseLineBreak"
        @pointercancel="releaseLineBreak"
        @pointerleave="releaseLineBreak"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <path d="M20 4v7a4 4 0 0 1-4 4H5" />
          <path d="M9 10l-5 5 5 5" />
        </svg>
      </button>

      <button
        v-if="!state.readOnly"
        class="tool-btn highlight-btn"
        :class="{ active: highlighted }"
        :title="highlighted ? t('取消荧光标记') : t('荧光标记')"
        :aria-label="highlighted ? t('取消荧光标记') : t('荧光标记')"
        :aria-pressed="highlighted"
        :disabled="!selected"
        @pointerdown.prevent="captureLiveSelection"
        @click="toggleHighlight"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 20h16" stroke="#EAB308" />
          <path d="M8.2 16.2 16.5 8a2.1 2.1 0 0 1 3 3l-8.3 8.2H8.2Z" />
          <path d="M7 13h4" />
        </svg>
      </button>

      <button
        v-if="!state.readOnly"
        class="tool-btn tool-char-btn"
        :class="{ active: toolPressed }"
        :title="t('工具')"
        :aria-label="t('工具')"
        :disabled="!canAdjust"
        @pointerdown="toolPressed = true"
        @pointerup="toolPressed = false"
        @pointercancel="toolPressed = false"
        @pointerleave="toolPressed = false"
        @click="openAdjust"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <rect x="4" y="4" width="6.6" height="6.6" rx="1.8" />
          <rect x="13.4" y="4" width="6.6" height="6.6" rx="1.8" />
          <rect x="4" y="13.4" width="6.6" height="6.6" rx="1.8" />
          <rect x="13.4" y="13.4" width="6.6" height="6.6" rx="1.8" />
        </svg>
      </button>

      <button
        class="tool-btn collapse-btn"
        :class="{ active: collapsePressed }"
        :title="selected?.collapsed ? t('展开分支') : t('收起分支')"
        :aria-label="t('收起或展开')"
        :disabled="!hasChildren"
        @pointerdown="collapsePressed = true"
        @pointerup="collapsePressed = false"
        @pointercancel="collapsePressed = false"
        @pointerleave="collapsePressed = false"
        @click="toggleCollapse()"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="8.5" />
          <path v-if="selected?.collapsed" d="M8 12h8M12 8v8" />
          <path v-else d="M8 12h8" />
        </svg>
      </button>

      <button
        v-if="state.readOnly"
        class="tool-btn"
        :title="t('搜索节点')"
        :aria-label="t('搜索节点')"
        :aria-expanded="searchOpen"
        @click="openSearch"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="11" cy="11" r="6.5" />
          <path d="M16 16l4 4" />
        </svg>
      </button>

      <button
        class="tool-btn fit-btn"
        :class="{ active: fitPressed }"
        :title="t('居中显示')"
        :aria-label="t('居中显示')"
        @pointerdown="fitPressed = true"
        @pointerup="fitPressed = false"
        @pointercancel="fitPressed = false"
        @pointerleave="fitPressed = false"
        @click="emit('fit')"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <path d="M8 3.5H5.5a2 2 0 0 0-2 2V8M16 3.5h2.5a2 2 0 0 1 2 2V8M8 20.5H5.5a2 2 0 0 1-2-2V16M16 20.5h2.5a2 2 0 0 0 2-2V16" />
          <circle cx="12" cy="12" r="2.2" />
        </svg>
      </button>

      <button
        v-if="!state.readOnly"
        ref="moreBtn"
        class="tool-btn more-btn"
        :class="{ active: moreOpen }"
        :title="t('更多')"
        :aria-label="t('更多')"
        @click="toggleMore"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
          <path d="M12 5v14M5 12h14" />
        </svg>
      </button>
    </div>

    <Teleport to=".app">
      <div v-if="tablePickerOpen" class="table-picker-mask" @click.self="tablePickerOpen = false">
        <section class="table-picker" role="dialog" aria-modal="true" :aria-label="t('插入表格')">
          <header>
            <strong>{{ t('插入表格') }}</strong>
          </header>
          <div class="table-picker-fields">
            <label>
              <span>{{ t('行数') }}</span>
              <input
                v-model.number="tableRows"
                type="number"
                min="1"
                max="10"
                inputmode="numeric"
                @change="tableRows = clampTableCount(tableRows)"
              />
            </label>
            <label>
              <span>{{ t('列数') }}</span>
              <input
                v-model.number="tableCols"
                type="number"
                min="1"
                max="10"
                inputmode="numeric"
                @change="tableCols = clampTableCount(tableCols)"
              />
            </label>
          </div>
          <p class="table-picker-note">{{ t('最多 10 × 10') }}</p>
          <footer>
            <button class="ghost-btn" @click="tablePickerOpen = false">{{ t('取消') }}</button>
            <button class="ghost-btn primary" :disabled="!selected" @click="confirmTablePick">{{ t('插入') }}</button>
          </footer>
        </section>
      </div>
    </Teleport>

    <Teleport to=".app">
      <NodeSearchPanel v-if="searchOpen" @close="searchOpen = false" @select="onSearchSelect" />
    </Teleport>

    <Teleport to=".app">
      <NodeAdjustSheet v-if="adjustOpen" @close="closeAdjust" />
    </Teleport>
  </div>
</template>
