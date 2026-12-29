<script setup>
import { computed, ref, watch } from 'vue'
import { t } from '../i18n'
import { clickStep, pressStep } from '../utils/stepPress'
import { editorActions } from '../editor/bridge'
import LinkToolBlock from './LinkToolBlock.vue'
import {
  cellSelection,
  findNode,
  removeNodeImage,
  removeNodeTable,
  resizeTable,
  setNodeImageLayout,
  setNodeImageSize,
  state,
  tableFocus,
  updateNodeBranchStyle,
  updateNodeTable,
  updateNodeTableLive,
} from '../store/mindmap'

const emit = defineEmits(['close'])

// 与 normalizeTable 的上下限保持一致，输入与步进都夹在范围内。
const COL_MIN = 36
const COL_MAX = 320
const ROW_MIN = 24
const ROW_MAX = 160

const hit = computed(() => findNode(state.selectedId))
const node = computed(() => hit.value?.node || null)
const image = computed(() => node.value?.image || null)
// 多图：图片工具作用于“当前选中的那张”，没有选中任何图片时作用于节点内全部图片。
const images = computed(() => node.value?.images || (node.value?.image ? [node.value.image] : []))
const imageIndex = computed(() => {
  const focus = state.imageFocus
  if (!node.value || focus.nodeId !== node.value.id) return -1
  return focus.index >= 0 && focus.index < images.value.length ? focus.index : -1
})
const activeImage = computed(() =>
  imageIndex.value >= 0 ? images.value[imageIndex.value] : null
)
const table = computed(() => node.value?.table || null)
// 多图统一尺寸：垂直排列显示统一宽度，水平排列显示统一行高（与布局同一份规则）。
const imageWidth = computed(() => {
  const first = images.value[0]
  if (!first) return 0
  const naturalW = Math.max(1, Number(first.w) || 1)
  const naturalH = Math.max(1, Number(first.h) || 1)
  const stored = Number(node.value?.imageSize)
  if (stored > 0) return Math.round(stored)
  const base = Math.max(24, Math.min(imageCap.value, Number(first.displayW) || naturalW))
  return Math.round(node.value?.imageLayout === 'horizontal' ? (base * naturalH) / naturalW : base)
})
// 与布局一致：根节点图片上限 312，其余 276，滑块不再给出会被布局裁掉的数值。
const imageCap = computed(() => {
  let depth = 0
  let cursor = hit.value?.parent || null
  while (cursor) {
    depth += 1
    cursor = findNode(cursor.id)?.parent || null
  }
  return depth === 0 ? 312 : 276
})
// 水平排列的统一值实际是行高：按各图宽高比反推可用行高，滑块给出的值不会被布局再裁小。
const imageSizeMax = computed(() => {
  const cap = imageCap.value
  if (node.value?.imageLayout !== 'horizontal' || images.value.length < 2) return cap
  const ratioSum = images.value.reduce((sum, item) => {
    const naturalW = Math.max(1, Number(item.w) || 1)
    const naturalH = Math.max(1, Number(item.h) || 1)
    return sum + naturalW / naturalH
  }, 0)
  const available = cap - 2 * (images.value.length - 1)
  return Math.max(24, Math.min(cap, Math.floor(available / Math.max(0.001, ratioSum))))
})
const hasBranch = computed(() => !!hit.value?.parent)
const branchLine = computed(() => node.value?.style?.branchLine || 'solid')
const branchArrow = computed(() => node.value?.style?.branchArrow || 'none')
const hasContent = computed(() => hasBranch.value || !!image.value || !!table.value)

// 面板打开前画布已提交编辑，这里读取最后落定的单元格；只对当前节点的表格生效。
// 大纲里光标单元格记在 cellSelection，画布里落定后记在 tableFocus，两个来源都认。
const activeCell = computed(() => {
  const current = table.value
  if (!current) return { row: 0, col: 0 }
  const nodeId = node.value?.id
  const source =
    cellSelection.id === nodeId && cellSelection.row >= 0 && cellSelection.col >= 0
      ? cellSelection
      : tableFocus.id === nodeId
        ? tableFocus
        : null
  if (!source) return { row: 0, col: 0 }
  return {
    row: Math.max(0, Math.min(current.rows - 1, source.row)),
    col: Math.max(0, Math.min(current.cols - 1, source.col)),
  }
})
const activeRow = computed(() => activeCell.value.row)
const activeCol = computed(() => activeCell.value.col)
const activeRowHeight = computed(() =>
  Math.round(table.value?.rowHeights?.[activeRow.value] || ROW_MIN)
)
const activeColWidth = computed(() =>
  Math.round(table.value?.colWidths?.[activeCol.value] || COL_MIN)
)

// 整表统一值：各行/各列不一致时返回 null，面板显示“混合”而不是随便取第一行/列。
function uniformValue(list) {
  const values = (Array.isArray(list) ? list : []).map((value) => Math.round(Number(value) || 0))
  if (!values.length) return 0
  return values.every((value) => value === values[0]) ? values[0] : null
}
const allRowHeight = computed(() => uniformValue(table.value?.rowHeights))
const allColWidth = computed(() => uniformValue(table.value?.colWidths))

function sizeText(value) {
  return value === null ? t('混合') : String(value)
}

const lineOptions = computed(() => [
  { value: 'solid', label: t('实线'), path: 'M3 12h18' },
  { value: 'dashed', label: t('虚线'), path: 'M3 12h18', dash: '5 4' },
  { value: 'dotted', label: t('点线'), path: 'M3 12h18', dash: '1.6 3.4' },
])

const arrowOptions = computed(() => [
  { value: 'none', label: t('无箭头') },
  { value: 'end', label: t('指向子节点') },
  { value: 'start', label: t('指向父节点') },
  { value: 'both', label: t('双向箭头') },
])

// 面板改完表格后同步给编辑器：编辑态下编辑器才是眼前的渲染方，
// 不推回去的话它下次输入会用旧表格覆盖面板刚改的尺寸。
function syncTableToEditor() {
  editorActions.refreshTable?.()
}

function setImageWidth(event) {
  setNodeImageSize(state.selectedId, Number(event.target.value))
}

// 排列方式只对「节点内多张图且未单独选中某张」生效：单张图没有排列概念。
const canArrange = computed(() => images.value.length > 1 && imageIndex.value < 0)
const imageLayout = computed(() =>
  node.value?.imageLayout === 'horizontal' ? 'horizontal' : 'vertical'
)

function setImageLayout(value) {
  setNodeImageLayout(state.selectedId, value)
}

function setBranchLine(value) {
  updateNodeBranchStyle({ line: value })
}

function setBranchArrow(value) {
  updateNodeBranchStyle({ arrow: value })
}

function clampSize(value, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return null
  return Math.max(min, Math.min(max, Math.round(number)))
}

/** 只改当前列宽；live=true 时实时写入不落历史，用于输入过程中的即时反馈。 */
function setColumnWidth(value, live = false) {
  const current = table.value
  const width = clampSize(value, COL_MIN, COL_MAX)
  if (!current || width === null) return activeColWidth.value
  const colWidths = [...current.colWidths]
  colWidths[activeCol.value] = width
  if (live) updateNodeTableLive({ colWidths })
  else {
    updateNodeTable({ colWidths })
    syncTableToEditor()
  }
  return width
}

/** 只改当前行高。 */
function setRowHeight(value, live = false) {
  const current = table.value
  const height = clampSize(value, ROW_MIN, ROW_MAX)
  if (!current || height === null) return activeRowHeight.value
  const rowHeights = [...current.rowHeights]
  rowHeights[activeRow.value] = height
  if (live) updateNodeTableLive({ rowHeights })
  else {
    updateNodeTable({ rowHeights })
    syncTableToEditor()
  }
  return height
}

function onColWidthInput(event) {
  const width = Number(event.target.value)
  // 输入过程中只接受范围内的值，避免把未输完的数字夹成边界值打断输入。
  if (!Number.isFinite(width) || width < COL_MIN || width > COL_MAX) return
  setColumnWidth(width, true)
}

function onColWidthChange(event) {
  event.target.value = String(setColumnWidth(event.target.value))
}

function onRowHeightInput(event) {
  const height = Number(event.target.value)
  if (!Number.isFinite(height) || height < ROW_MIN || height > ROW_MAX) return
  setRowHeight(height, true)
}

function onRowHeightChange(event) {
  event.target.value = String(setRowHeight(event.target.value))
}

function stepColumnWidth(delta) {
  setColumnWidth(activeColWidth.value + delta)
}

function stepRowHeight(delta) {
  setRowHeight(activeRowHeight.value + delta)
}

function stepRows(delta) {
  const current = table.value
  if (!current) return
  resizeTable(current.rows + delta, current.cols, state.selectedId)
  syncTableToEditor()
}

function stepCols(delta) {
  const current = table.value
  if (!current) return
  resizeTable(current.rows, current.cols + delta, state.selectedId)
  syncTableToEditor()
}

function stepAllColWidths(delta) {
  const current = table.value
  if (!current) return
  const colWidths = current.colWidths.map((width) =>
    Math.max(COL_MIN, Math.min(COL_MAX, Math.round(width + delta)))
  )
  updateNodeTable({ colWidths })
  syncTableToEditor()
}

function stepAllRowHeights(delta) {
  const current = table.value
  if (!current) return
  const rowHeights = current.rowHeights.map((height) =>
    Math.max(ROW_MIN, Math.min(ROW_MAX, Math.round(height + delta)))
  )
  updateNodeTable({ rowHeights })
  syncTableToEditor()
}

/* ---------------------- 整表尺寸：统一 / 混合 ---------------------- */

// 全表行高与列宽都一致时才有“统一值”可言。
const uniformAll = computed(() => allRowHeight.value !== null && allColWidth.value !== null)
const sizeMode = ref('uniform')
const unifyConfirm = ref(false)

// 打开面板或表格数据变化后按实际数据落状态：不一致一律回到“混合”，避免“统一”开着但数值是混合的。
watch(
  () => [
    node.value?.id,
    table.value?.rows,
    table.value?.cols,
    (table.value?.rowHeights || []).join(','),
    (table.value?.colWidths || []).join(','),
  ],
  () => {
    if (!uniformAll.value) sizeMode.value = 'mixed'
  },
  { immediate: true }
)

function selectSizeMode(mode) {
  if (mode === sizeMode.value) return
  if (mode === 'mixed') {
    sizeMode.value = 'mixed'
    return
  }
  if (uniformAll.value) {
    sizeMode.value = 'uniform'
    return
  }
  // 各行/列尺寸不一致时要落到“统一”，必须先确认会覆盖成当前行/列的值。
  unifyConfirm.value = true
}

/** 统一：把全部行高刷成当前行高、全部列宽刷成当前列宽，整段只落一条撤销记录。 */
function confirmUnify() {
  const current = table.value
  unifyConfirm.value = false
  if (!current) return
  const height = activeRowHeight.value
  const width = activeColWidth.value
  updateNodeTable({
    rowHeights: current.rowHeights.map(() => height),
    colWidths: current.colWidths.map(() => width),
  })
  syncTableToEditor()
  sizeMode.value = 'uniform'
}

function removeImage() {
  removeNodeImage(state.selectedId, imageIndex.value)
}

function removeTable() {
  removeNodeTable(state.selectedId)
  syncTableToEditor()
}
</script>

<template>
  <div class="sheet-mask" @click.self="emit('close')">
    <section class="settings-sheet" role="dialog" :aria-label="t('工具')">
      <div class="sheet-grabber"></div>
      <header class="sheet-head">
        <h2>{{ t('工具') }}</h2>
        <button class="icon-btn" :aria-label="t('关闭工具面板')" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </header>
      <div class="sheet-body">
        <div v-if="hasBranch" class="settings-group">
          <div class="settings-label">{{ t('分支线') }}</div>
          <!-- 线型与箭头压缩成一行，用图案代替文字，省出面板空间 -->
          <div class="icon-row" role="group" :aria-label="t('分支线')">
            <button
              v-for="item in lineOptions"
              :key="item.value"
              class="style-icon-btn"
              :class="{ active: branchLine === item.value }"
              :title="item.label"
              :aria-label="item.label"
              @click="setBranchLine(item.value)"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                <path :d="item.path" :stroke-dasharray="item.dash || undefined" />
              </svg>
            </button>
            <span class="branch-style-sep"></span>
            <button
              v-for="item in arrowOptions"
              :key="item.value"
              class="style-icon-btn"
              :class="{ active: branchArrow === item.value }"
              :title="item.label"
              :aria-label="item.label"
              @click="setBranchArrow(item.value)"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <path d="M3 12h18" />
                <path v-if="item.value === 'end' || item.value === 'both'" d="M16 7.5 20.5 12 16 16.5" />
                <path v-if="item.value === 'start' || item.value === 'both'" d="M8 7.5 3.5 12 8 16.5" />
              </svg>
            </button>
          </div>
        </div>

        <div v-if="image" class="settings-group">
          <div class="settings-label">
            <span>{{ t('图片大小') }}</span>
            <small>
              {{ imageWidth }}px ·
              {{ activeImage ? t('第 {index} / {total} 张', { index: imageIndex + 1, total: images.length }) : t('全部 {total} 张', { total: images.length }) }}
            </small>
          </div>
          <input
            class="adjust-range"
            type="range"
            min="24"
            :max="imageSizeMax"
            step="2"
            :value="imageWidth"
            :aria-label="imageLayout === 'horizontal' ? t('图片显示高度') : t('图片显示宽度')"
            @input="setImageWidth"
          />
          <div v-if="canArrange" class="adjust-field">
            <span class="adjust-field-label">{{ t('排列方式') }}</span>
            <div class="segmented adjust-segmented" role="group" :aria-label="t('排列方式')">
              <button
                :class="{ active: imageLayout === 'vertical' }"
                :aria-pressed="imageLayout === 'vertical'"
                @click="setImageLayout('vertical')"
              >{{ t('垂直') }}</button>
              <button
                :class="{ active: imageLayout === 'horizontal' }"
                :aria-pressed="imageLayout === 'horizontal'"
                @click="setImageLayout('horizontal')"
              >{{ t('水平') }}</button>
            </div>
          </div>
          <button class="adjust-remove" @click="removeImage">
            {{ activeImage ? t('删除这张图片') : t('删除全部图片') }}
          </button>
        </div>

        <div v-if="table" class="settings-group">
          <div class="settings-label">{{ t('表格') }}</div>
          <div class="adjust-grid">
            <div class="adjust-cell">
              <span class="adjust-cell-label">{{ t('行数') }}</span>
              <div class="stepper">
                <button
                  :aria-label="t('减少行数')"
                  @pointerdown.prevent="pressStep($event, () => stepRows(-1))"
                  @click="clickStep($event, () => stepRows(-1))"
                >−</button>
                <em>{{ table.rows }}</em>
                <button
                  :aria-label="t('增加行数')"
                  @pointerdown.prevent="pressStep($event, () => stepRows(1))"
                  @click="clickStep($event, () => stepRows(1))"
                >+</button>
              </div>
            </div>
            <div class="adjust-cell">
              <span class="adjust-cell-label">{{ t('列数') }}</span>
              <div class="stepper">
                <button
                  :aria-label="t('减少列数')"
                  @pointerdown.prevent="pressStep($event, () => stepCols(-1))"
                  @click="clickStep($event, () => stepCols(-1))"
                >−</button>
                <em>{{ table.cols }}</em>
                <button
                  :aria-label="t('增加列数')"
                  @pointerdown.prevent="pressStep($event, () => stepCols(1))"
                  @click="clickStep($event, () => stepCols(1))"
                >+</button>
              </div>
            </div>
          </div>

          <div class="settings-label adjust-sub">
            <span>{{ t('当前行与当前列') }}</span>
            <small>{{ t('第 {row} 行 · 第 {col} 列', { row: activeRow + 1, col: activeCol + 1 }) }}</small>
          </div>
          <div class="adjust-grid">
            <div class="adjust-cell adjust-cell-stack">
              <span class="adjust-cell-label">{{ t('当前行高') }}</span>
              <div class="stepper">
                <button
                  :aria-label="t('减小当前行高')"
                  @pointerdown.prevent="pressStep($event, () => stepRowHeight(-4))"
                  @click="clickStep($event, () => stepRowHeight(-4))"
                >−</button>
                <input
                  class="size-input"
                  type="number"
                  inputmode="numeric"
                  :min="ROW_MIN"
                  :max="ROW_MAX"
                  :value="activeRowHeight"
                  :aria-label="t('当前行高')"
                  @input="onRowHeightInput"
                  @change="onRowHeightChange"
                />
                <button
                  :aria-label="t('增大当前行高')"
                  @pointerdown.prevent="pressStep($event, () => stepRowHeight(4))"
                  @click="clickStep($event, () => stepRowHeight(4))"
                >+</button>
              </div>
            </div>
            <div class="adjust-cell adjust-cell-stack">
              <span class="adjust-cell-label">{{ t('当前列宽') }}</span>
              <div class="stepper">
                <button
                  :aria-label="t('减小当前列宽')"
                  @pointerdown.prevent="pressStep($event, () => stepColumnWidth(-6))"
                  @click="clickStep($event, () => stepColumnWidth(-6))"
                >−</button>
                <input
                  class="size-input"
                  type="number"
                  inputmode="numeric"
                  :min="COL_MIN"
                  :max="COL_MAX"
                  :value="activeColWidth"
                  :aria-label="t('当前列宽')"
                  @input="onColWidthInput"
                  @change="onColWidthChange"
                />
                <button
                  :aria-label="t('增大当前列宽')"
                  @pointerdown.prevent="pressStep($event, () => stepColumnWidth(6))"
                  @click="clickStep($event, () => stepColumnWidth(6))"
                >+</button>
              </div>
            </div>
          </div>

          <div class="adjust-field">
            <span class="adjust-field-label">{{ t('整表尺寸') }}</span>
            <div
              class="segmented adjust-segmented size-mode-segmented"
              role="group"
              :aria-label="t('整表尺寸')"
            >
              <button
                :class="{ active: sizeMode === 'uniform' }"
                @click="selectSizeMode('uniform')"
              >{{ t('统一') }}</button>
              <button
                :class="{ active: sizeMode === 'mixed' }"
                @click="selectSizeMode('mixed')"
              >{{ t('混合') }}</button>
            </div>
          </div>

          <div class="adjust-field" :class="{ 'is-disabled': sizeMode === 'mixed' }">
            <span class="adjust-field-label">{{ t('全部行高') }}</span>
            <div class="stepper">
              <button
                :disabled="sizeMode === 'mixed'"
                :aria-label="t('减小行高')"
                @pointerdown.prevent="pressStep($event, () => stepAllRowHeights(-4))"
                @click="clickStep($event, () => stepAllRowHeights(-4))"
              >−</button>
              <em>{{ sizeText(allRowHeight) }}</em>
              <button
                :disabled="sizeMode === 'mixed'"
                :aria-label="t('增大行高')"
                @pointerdown.prevent="pressStep($event, () => stepAllRowHeights(4))"
                @click="clickStep($event, () => stepAllRowHeights(4))"
              >+</button>
            </div>
          </div>
          <div class="adjust-field" :class="{ 'is-disabled': sizeMode === 'mixed' }">
            <span class="adjust-field-label">{{ t('全部列宽') }}</span>
            <div class="stepper">
              <button
                :disabled="sizeMode === 'mixed'"
                :aria-label="t('减小列宽')"
                @pointerdown.prevent="pressStep($event, () => stepAllColWidths(-6))"
                @click="clickStep($event, () => stepAllColWidths(-6))"
              >−</button>
              <em>{{ sizeText(allColWidth) }}</em>
              <button
                :disabled="sizeMode === 'mixed'"
                :aria-label="t('增大列宽')"
                @pointerdown.prevent="pressStep($event, () => stepAllColWidths(6))"
                @click="clickStep($event, () => stepAllColWidths(6))"
              >+</button>
            </div>
          </div>
          <!-- 对齐已移到顶部格式栏常驻显示，面板里不再重复一份 -->
          <button class="adjust-remove" @click="removeTable">{{ t('删除表格') }}</button>
        </div>

        <LinkToolBlock />

        <p v-if="!hasContent && !node?.link" class="adjust-empty">{{ t('该节点暂无可调整的内容') }}</p>
      </div>
    </section>

    <Teleport to=".app">
      <div v-if="unifyConfirm" class="table-picker-mask" @click.self="unifyConfirm = false">
        <section class="table-picker" role="dialog" aria-modal="true" :aria-label="t('统一为当前值')">
          <header>
            <strong>{{ t('统一为当前值') }}</strong>
          </header>
          <p class="table-picker-note">
            {{
              t('把全部行高与列宽统一为当前值（行高 {row}px · 列宽 {col}px）？', {
                row: activeRowHeight,
                col: activeColWidth,
              })
            }}
          </p>
          <footer>
            <button class="ghost-btn" @click="unifyConfirm = false">{{ t('取消') }}</button>
            <button class="ghost-btn primary" @click="confirmUnify">{{ t('统一') }}</button>
          </footer>
        </section>
      </div>
    </Teleport>
  </div>
</template>
