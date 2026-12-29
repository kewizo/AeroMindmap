<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import FormatBar from './FormatBar.vue'
import LinkToolBlock from './LinkToolBlock.vue'
import NodeAdjustSheet from './NodeAdjustSheet.vue'
import OutlineRichEditor from './OutlineRichEditor.vue'
import OutlineTableSheet from './OutlineTableSheet.vue'
import { t } from '../i18n'
import { readVisibleBottom } from '../utils/viewport'
import {
  addChild,
  addSibling,
  cellSelection,
  findNode,
  indentNode,
  insertTable,
  outdentNode,
  removeNode,
  select,
  setNodeAlignAll,
  addNodeImages,
  setNodeLineAlign,
  setNodeLink,
  setTableCellAlign,
  setTableCellVAlign,
  state,
  toggleCollapse,
  redo,
  undo,
  updateNodeStyle,
} from '../store/mindmap'

const GUIDE_START = 10
const GUIDE_UNIT = 14
const GUIDE_TICK = 12.5

function flatten(
  node,
  depth = 0,
  parentId = null,
  ancestors = [],
  hasNext = false,
  hasPrev = false,
  output = []
) {
  output.push({ node, depth, parentId, ancestors, hasNext, hasPrev })
  // 收起状态与导图侧共用 node.collapsed：收起时大纲只显示当前节点。
  const children = node.collapsed ? [] : node.children || []
  children.forEach((child, index) => {
    flatten(
      child,
      depth + 1,
      node.id,
      [...ancestors, { id: node.id, hasNext }],
      index < children.length - 1,
      index > 0,
      output
    )
  })
  return output
}

const rows = computed(() => {
  if (!state.doc) return []
  const list = flatten(state.doc.root)
  const ends = new Array(list.length)
  const stack = []
  for (let index = 0; index < list.length; index += 1) {
    while (stack.length && list[stack[stack.length - 1]].depth >= list[index].depth) {
      ends[stack.pop()] = index - 1
    }
    stack.push(index)
  }
  while (stack.length) ends[stack.pop()] = list.length - 1

  const indexById = new Map()
  list.forEach((row, index) => {
    row.index = index
    row.subtreeEnd = ends[index]
    indexById.set(row.node.id, index)
  })
  list.forEach((row) => {
    row.ancestorRows = row.ancestors.map((ancestor) => indexById.get(ancestor.id))
    // 每个祖先最后一个直接子级所在行，用于让竖向连接线在正确的位置收束。
    row.ancestorLastChildRows = row.ancestors.map((ancestor) => {
      const ancestorIndex = indexById.get(ancestor.id)
      const ancestorRow = list[ancestorIndex]
      if (!ancestorRow) return -1
      const childDepth = ancestorRow.depth + 1
      for (let index = ancestorRow.subtreeEnd; index > ancestorRow.index; index -= 1) {
        if (list[index].depth === childDepth) return index
      }
      return -1
    })
  })
  return list
})

const selectedRow = computed(
  () => rows.value.find((row) => row.node.id === state.selectedId) || null
)

// 缩进/层级指引线横向占用达到半屏时，整块大纲改为横向滚动、内容不换行。
const viewportWidth = ref(typeof window === 'undefined' ? 0 : window.innerWidth || 0)
const maxDepth = computed(() => rows.value.reduce((max, row) => Math.max(max, row.depth), 0))
const indentWidth = computed(() => GUIDE_START + maxDepth.value * GUIDE_UNIT)
const horizontalOutline = computed(
  () => viewportWidth.value > 0 && indentWidth.value >= viewportWidth.value / 2
)

function syncViewportWidth() {
  viewportWidth.value = (typeof window === 'undefined' ? 0 : window.innerWidth) || 0
}

const selectedNode = computed(() => {
  const row = selectedRow.value
  if (!row) return null
  const style = row.node.style || {}
  return {
    fontSize: Math.min(
      36,
      Math.max(10, Number(style.fontSize) || (row.depth === 0 ? 17 : 14))
    ),
    bold: typeof style.bold === 'boolean' ? style.bold : row.depth <= 1,
    italic: !!style.italic,
    underline: !!style.underline,
    // 大纲默认左对齐，只有段落被显式设置过才继承导图的 center/right。
    align: (() => {
      const paragraph = row.node.paragraphs?.[0]
      if (paragraph?.alignExplicit === true) {
        return paragraph.align === 'center' || paragraph.align === 'right'
          ? paragraph.align
          : 'left'
      }
      return 'left'
    })(),
    textColor: style.color || '',
    bg: style.bg || '',
    // 节点文字的垂直对齐：上/中/下，与导图共用节点样式。
    vAlign: style.vAlign === 'top' || style.vAlign === 'bottom' ? style.vAlign : 'middle',
  }
})

const canAddRow = computed(() => !!selectedRow.value)

// 光标所在行的格式状态，用于格式栏显示/操作当前行。
const caretFormat = ref(null)
// 大纲正文滚动容器：键盘弹起时只压缩它的高度，光标进入安全区时滚动内容本身。
const listEl = ref(null)
let caretScrollRaf = 0
const rowEditors = new Map()

function setRowEditor(id, editor) {
  if (editor) rowEditors.set(id, editor)
  else rowEditors.delete(id)
}

function activeRowEditor() {
  const active = document.activeElement
  if (!active?.classList?.contains('outline-rich-editor')) return null
  if (active.dataset.nodeId !== state.selectedId) return null
  return rowEditors.get(state.selectedId) || null
}

function syncCaretState() {
  const active = document.activeElement
  if (!active?.classList?.contains('outline-rich-editor')) {
    caretFormat.value = null
    return
  }
  if (active.dataset.nodeId !== state.selectedId) return
  scheduleCaretScroll()
  const anchor = window.getSelection()?.anchorNode
  const element = anchor?.nodeType === 1 ? anchor : anchor?.parentElement
  const lineEl = element?.closest?.('.outline-line')
  const computed = element ? getComputedStyle(element) : null
  let bold = false
  let italic = false
  let underline = false
  try {
    bold = document.queryCommandState('bold')
    italic = document.queryCommandState('italic')
    underline = document.queryCommandState('underline')
  } catch {
    /* queryCommandState 在部分 WebView 中不可用时保持节点级状态 */
  }
  caretFormat.value = {
    bold,
    italic,
    underline,
    color: computed?.color || '',
    fontSize: computed?.fontSize || '',
    align: lineEl?.style?.textAlign || '',
  }
}

// 键盘遮住正文下沿时，只滚动大纲列表，让光标停在距底 24px 的安全区内。
function scheduleCaretScroll() {
  if (caretScrollRaf) return
  caretScrollRaf = requestAnimationFrame(() => {
    caretScrollRaf = 0
    keepCaretInList()
  })
}

function keepCaretInList() {
  const list = listEl.value
  const active = document.activeElement
  if (!list || !active?.isContentEditable) return
  const selection = window.getSelection()
  if (!selection?.rangeCount) return
  const range = selection.getRangeAt(0)
  const rect = range.getClientRects?.()[0] || range.getBoundingClientRect()
  if (!rect || (!rect.height && !rect.width)) return
  const listRect = list.getBoundingClientRect()
  const safeBottom = Math.min(listRect.bottom, readVisibleBottom()) - 24
  const safeTop = listRect.top + 12
  let delta = 0
  if (rect.bottom > safeBottom) delta = rect.bottom - safeBottom
  else if (rect.top < safeTop) delta = rect.top - safeTop
  if (Math.abs(delta) < 0.5) return
  list.scrollTop += delta
}

// 未在输入时，Ctrl/Cmd+Z 与导图一样走文件级撤销/重做。
function onGlobalKeyDown(event) {
  const active = document.activeElement
  if (active?.isContentEditable || active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA') {
    return
  }
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return
  const key = event.key.toLowerCase()
  if (key === 'z') {
    event.preventDefault()
    if (event.shiftKey) redo()
    else undo()
  } else if (key === 'y') {
    event.preventDefault()
    redo()
  }
}

onMounted(() => {
  document.addEventListener('selectionchange', syncCaretState)
  window.addEventListener('keydown', onGlobalKeyDown)
  window.addEventListener('resize', syncViewportWidth)
  window.addEventListener('orientationchange', syncViewportWidth)
  window.visualViewport?.addEventListener('resize', scheduleCaretScroll)
  window.visualViewport?.addEventListener('scroll', scheduleCaretScroll)
  syncViewportWidth()
})
onBeforeUnmount(() => {
  document.removeEventListener('selectionchange', syncCaretState)
  window.removeEventListener('keydown', onGlobalKeyDown)
  window.removeEventListener('resize', syncViewportWidth)
  window.removeEventListener('orientationchange', syncViewportWidth)
  window.visualViewport?.removeEventListener('resize', scheduleCaretScroll)
  window.visualViewport?.removeEventListener('scroll', scheduleCaretScroll)
  if (caretScrollRaf) cancelAnimationFrame(caretScrollRaf)
  caretScrollRaf = 0
})

// 提交或行数变化后，让其它行按最新宽度重新测量，避免同字号显示大小不一致。
function scheduleReflow() {
  nextTick(() => {
    requestAnimationFrame(() => {
      rowEditors.forEach((editor, id) => {
        if (id !== state.selectedId) editor?.remeasure?.()
      })
    })
  })
}

function focusRow(id) {
  nextTick(() => {
    const el = document.querySelector(`.outline-rich-editor[data-node-id="${id}"]`)
    if (!el) return
    el.focus()
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
  })
}

function onFocus(row) {
  select(row.node.id)
  nextTick(syncCaretState)
}

function addRow() {
  const row = selectedRow.value
  if (row) addRowChild(row)
}

function addRowChild(row) {
  if (!row) return
  select(row.node.id)
  const id = addChild(row.node.id, true)
  if (id) focusRow(id)
}

function addRowSibling(row) {
  if (!row) return
  select(row.node.id)
  const id = addSibling(row.node.id, false) || addChild(row.node.id, false)
  if (id) focusRow(id)
}

function onTabRow(row, backward) {
  if (!row) return
  select(row.node.id)
  if (backward) {
    if (outdentNode(row.node.id)) focusRow(row.node.id)
  } else if (indentNode(row.node.id)) {
    focusRow(row.node.id)
  }
}

function onEmptyBackspace(row) {
  if (!row || !row.parentId) return
  const list = rows.value
  const index = list.findIndex((item) => item.node.id === row.node.id)
  const previous = index > 0 ? list[index - 1] : null
  removeNode(row.node.id)
  if (previous) focusRow(previous.node.id)
}

function insertSoftBreak(row = selectedRow.value) {
  const cellEl = document.querySelector('.outline-cell-editor')
  if (cellEl) {
    cellEl.focus()
    const start = cellEl.selectionStart ?? cellEl.value.length
    const end = cellEl.selectionEnd ?? start
    cellEl.setRangeText('\n', start, end, 'end')
    cellEl.dispatchEvent(new Event('input', { bubbles: true }))
    return
  }
  if (!row) return
  select(row.node.id)
  const el = document.querySelector(`.outline-rich-editor[data-node-id="${row.node.id}"]`)
  if (!el) return
  el.focus()
  const selection = window.getSelection()
  let range = selection?.rangeCount ? selection.getRangeAt(0) : null
  if (!range || !el.contains(range.startContainer)) {
    range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
  }
  range.deleteContents()
  const br = document.createElement('br')
  range.insertNode(br)
  const spacer = document.createTextNode('\u200b')
  br.after(spacer)
  range.setStartAfter(spacer)
  range.collapse(true)
  if (selection) {
    selection.removeAllRanges()
    selection.addRange(range)
  }
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function activeCellAlign() {
  if (cellSelection.id !== state.selectedId || cellSelection.row < 0) return ''
  const table = findNode(cellSelection.id)?.node?.table
  const value = table?.aligns?.[cellSelection.row]?.[cellSelection.col]
  return value === 'left' || value === 'right' ? value : 'center'
}

function activeCellVAlign() {
  if (cellSelection.id !== state.selectedId || cellSelection.row < 0) return ''
  const table = findNode(cellSelection.id)?.node?.table
  const value = table?.valigns?.[cellSelection.row]?.[cellSelection.col]
  return value === 'top' || value === 'bottom' ? value : 'middle'
}

// 垂直对齐只对单元格有意义：光标不在当前节点的表格单元格内时整组隐藏。
const inTableCell = computed(
  () => cellSelection.id === state.selectedId && cellSelection.row >= 0 && cellSelection.col >= 0
)

function raiseRow(row) {
  if (!row) return
  select(row.node.id)
  if (outdentNode(row.node.id)) focusRow(row.node.id)
}

function lowerRow(row) {
  if (!row) return
  select(row.node.id)
  if (indentNode(row.node.id)) focusRow(row.node.id)
}

const fileInput = ref(null)
const imageTargetId = ref('')
const tablePickerOpen = ref(false)
const tableTargetId = ref('')
const tableRows = ref(3)
const tableCols = ref(3)

function pickImage(row) {
  if (!row) return
  select(row.node.id)
  imageTargetId.value = row.node.id
  fileInput.value?.click()
}

function onImageChange(event) {
  const files = Array.from(event.target.files || [])
  event.target.value = ''
  const targetId = imageTargetId.value
  if (!files.length || !targetId) return
  // 与画布一致：大纲里插入图片同样是追加，不清掉节点已有的图片。
  Promise.all(
    files.map(
      (file) =>
        new Promise((resolve) => {
          const reader = new FileReader()
          reader.onload = () => {
            const image = new Image()
            image.onload = () =>
              resolve({
                src: String(reader.result),
                w: image.naturalWidth,
                h: image.naturalHeight,
              })
            image.onerror = () => resolve(null)
            image.src = String(reader.result)
          }
          reader.onerror = () => resolve(null)
          reader.readAsDataURL(file)
        })
    )
  ).then((list) => {
    const valid = list.filter(Boolean)
    if (valid.length) addNodeImages(targetId, valid)
  })
}

function clampTableCount(value) {
  const number = Math.round(Number(value))
  if (!Number.isFinite(number)) return 3
  return Math.min(10, Math.max(1, number))
}

function openTablePicker(row) {
  if (!row) return
  select(row.node.id)
  tableTargetId.value = row.node.id
  tableRows.value = 3
  tableCols.value = 3
  tablePickerOpen.value = true
}

function confirmTablePick() {
  tableRows.value = clampTableCount(tableRows.value)
  tableCols.value = clampTableCount(tableCols.value)
  insertTable(tableRows.value, tableCols.value, tableTargetId.value)
  tablePickerOpen.value = false
}

const mediaMenuOpen = ref(false)
// 九宫格按钮：只有自己的菜单/弹层打开期间才保持高亮，其余时候仅按下瞬间反馈。
const mediaPressed = ref(false)
const mediaMenuPos = ref({ left: 0, top: 0 })
// 九宫格按钮的菜单：根层（插入 / 表格工具 / 图片工具）与插入次级菜单两层。
const menuView = ref('root')
const linkDialogOpen = ref(false)
const linkDraft = ref('')
// 表格工具用大纲专用精简版（只有表格区块），图片工具仍用导图那份。
const adjustOpen = ref(false)
const imageToolsOpen = ref(false)
const linkToolOpen = ref(false)

// 菜单或由它打开的工具弹层还在，按钮就保持高亮；全部关闭后回到常态。
const mediaBtnActive = computed(
  () =>
    mediaMenuOpen.value ||
    mediaPressed.value ||
    adjustOpen.value ||
    imageToolsOpen.value ||
    linkToolOpen.value
)

const selectedTable = computed(() => selectedRow.value?.node?.table || null)
const selectedImage = computed(() => selectedRow.value?.node?.image || null)
const selectedLink = computed(() => selectedRow.value?.node?.link || '')

function openMediaMenu(event) {
  if (!selectedRow.value) return
  const rect = event?.currentTarget?.getBoundingClientRect()
  if (rect) {
    mediaMenuPos.value = {
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 156)),
      top: Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 160)),
    }
  }
  menuView.value = 'root'
  mediaMenuOpen.value = true
}

function closeMediaMenu() {
  mediaMenuOpen.value = false
  menuView.value = 'root'
}

function openInsertView() {
  menuView.value = 'insert'
}

function chooseImage() {
  const row = selectedRow.value
  closeMediaMenu()
  if (row) pickImage(row)
}

function chooseTable() {
  const row = selectedRow.value
  closeMediaMenu()
  if (row) openTablePicker(row)
}

/** 链接与导图一致：写入节点 link，画布与大纲都按同一字段渲染徽标。 */
function chooseLink() {
  const row = selectedRow.value
  closeMediaMenu()
  if (!row) return
  select(row.node.id)
  linkDraft.value = row.node.link || ''
  linkDialogOpen.value = true
}

function applyLink() {
  setNodeLink(state.selectedId, linkDraft.value.trim())
  linkDialogOpen.value = false
}

function removeLink() {
  setNodeLink(state.selectedId, '')
  linkDialogOpen.value = false
}

function openTableTools() {
  if (!selectedTable.value) return
  closeMediaMenu()
  adjustOpen.value = true
}

function openImageTools() {
  if (!selectedImage.value) return
  closeMediaMenu()
  imageToolsOpen.value = true
}

function openLinkTools() {
  if (!selectedLink.value) return
  closeMediaMenu()
  linkToolOpen.value = true
}

// 当前聚焦的大纲编辑器光标所在行；未聚焦时返回 null，回退为节点整体对齐。
function focusedLineIndex() {
  const active = document.activeElement
  if (!active?.classList?.contains('outline-rich-editor')) return null
  if (active.dataset.nodeId !== state.selectedId) return null
  const selection = window.getSelection()
  const anchor = selection?.anchorNode
  const element = anchor?.nodeType === 1 ? anchor : anchor?.parentElement
  const lineEl = element?.closest?.('.outline-line')
  const line = Number(lineEl?.dataset.line)
  return Number.isFinite(line) ? line : 0
}

function toggleRow(row) {
  if (!row?.node?.children?.length) return
  select(row.node.id)
  toggleCollapse(row.node.id)
}

function applyFormat({ type, value }) {
  const node = selectedNode.value
  if (!node) return
  // 光标在富文本行内且有选区时，B/I/U/颜色/字号作用在选区上，与导图节点编辑一致。
  if (type !== 'align' && type !== 'bg') {
    const editor = activeRowEditor()
    if (editor?.applyInlineFormat?.(type, value)) {
      syncCaretState()
      scheduleReflow()
      return
    }
  }
  if (type === 'size') updateNodeStyle({ fontSize: value })
  else if (type === 'valign') {
    // 表格里作用于当前单元格，普通节点作用于节点文字（与导图共用节点样式）。
    if (cellSelection.id === state.selectedId && cellSelection.row >= 0 && cellSelection.col >= 0) {
      setTableCellVAlign(cellSelection.row, cellSelection.col, value, cellSelection.id)
    } else {
      updateNodeStyle({ vAlign: value })
    }
  } else if (type === 'align') {
    if (cellSelection.id === state.selectedId && cellSelection.row >= 0 && cellSelection.col >= 0) {
      setTableCellAlign(cellSelection.row, cellSelection.col, value, cellSelection.id)
    } else {
      const line = focusedLineIndex()
      if (line === null) setNodeAlignAll(value, state.selectedId)
      else setNodeLineAlign(value, line, state.selectedId)
    }
  } else if (type === 'bold') updateNodeStyle({ bold: !node.bold })
  else if (type === 'italic') updateNodeStyle({ italic: !node.italic })
  else if (type === 'underline') updateNodeStyle({ underline: !node.underline })
  else if (type === 'color') updateNodeStyle({ color: value })
  else if (type === 'bg') updateNodeStyle({ bg: value })
  scheduleReflow()
}

function rowStyle(row) {
  return { paddingLeft: `${GUIDE_START + row.depth * GUIDE_UNIT}px` }
}

function guides(row) {
  const cols = []
  const hasChildren = !!row.node.children?.length
  for (let level = 0; level <= row.depth; level++) {
    const left = GUIDE_START + level * GUIDE_UNIT + 2
    if (level === row.depth) {
      if (!row.hasPrev && !row.hasNext && !hasChildren) continue
      cols.push({ left, upper: row.hasPrev, lower: row.hasNext || hasChildren })
      continue
    }
    const ancestorIndex = row.ancestorRows[level]
    if (ancestorIndex === undefined) continue
    const ancestor = rows.value[ancestorIndex]
    if (!ancestor) continue
    if (ancestor.hasNext) {
      // 祖先还有后续兄弟时，竖线要贯穿其整棵子树，避免层级线断裂。
      cols.push({ left, full: true })
      continue
    }
    const lastChildRow = row.ancestorLastChildRows[level]
    if (lastChildRow === undefined || lastChildRow < 0 || row.index > lastChildRow) continue
    if (row.index === lastChildRow) {
      cols.push({ left, upper: true })
    } else {
      cols.push({ left, full: true })
    }
  }
  return cols
}

function linkStyle(row) {
  return {
    left: `${GUIDE_START + (row.depth - 1) * GUIDE_UNIT + 2}px`,
    top: `${GUIDE_TICK}px`,
    // 连接段从上一层竖线一直连到当前行内容起点（bullet 5px + 间距 6px），
    // 大纲内容统一左对齐，因此这个终点对同一层级是固定的。
    width: `${GUIDE_UNIT + 9}px`,
  }
}
</script>

<template>
  <div class="outline-view">
    <FormatBar
      v-if="selectedNode && !state.readOnly"
      class="outline-format"
      :node="selectedNode"
      :align="activeCellAlign() || caretFormat?.align || selectedNode.align"
      :valign="activeCellVAlign() || selectedNode.vAlign"
      :in-table-cell="inTableCell"
      :format="caretFormat"
      hide-bg
      @apply="applyFormat"
    >
      <template #leading>
        <button
          class="fmt-btn"
          :disabled="!canAddRow"
          :title="t('新增次级目录')"
          :aria-label="t('新增次级目录')"
          @mousedown.prevent
          @click="addRow"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <path d="M4 6h9M4 12h6M4 18h9M18 13v7M14.5 16.5h7" />
          </svg>
        </button>
        <button
          class="fmt-btn"
          :title="t('行内换行')"
          :aria-label="t('行内换行')"
          @mousedown.prevent
          @click="insertSoftBreak()"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M20 6v5.5a3 3 0 0 1-3 3H5.5" />
            <path d="M9 10.5L5 14l4 3.5" />
          </svg>
        </button>
        <button
          class="fmt-btn"
          :title="t('提升该节点目录')"
          :aria-label="t('提升该节点目录')"
          :disabled="!selectedRow || selectedRow.depth < 2"
          @mousedown.prevent
          @click="raiseRow(selectedRow)"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 6h16M8 12h12M4 18h16" />
            <path d="M8 15l-4-3 4-3" />
          </svg>
        </button>
        <button
          class="fmt-btn"
          :title="t('降低该节点目录')"
          :aria-label="t('降低该节点目录')"
          :disabled="!selectedRow || !selectedRow.hasPrev"
          @mousedown.prevent
          @click="lowerRow(selectedRow)"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 6h16M4 12h12M4 18h16" />
            <path d="M16 9l4 3-4 3" />
          </svg>
        </button>
        <button
          class="fmt-btn media-btn"
          :class="{ active: mediaBtnActive }"
          :title="t('插入与工具')"
          :aria-label="t('插入与工具')"
          :aria-haspopup="'menu'"
          :aria-expanded="mediaMenuOpen ? 'true' : 'false'"
          :disabled="!selectedRow"
          @mousedown.prevent
          @pointerdown="mediaPressed = true"
          @pointerup="mediaPressed = false"
          @pointercancel="mediaPressed = false"
          @pointerleave="mediaPressed = false"
          @click="openMediaMenu"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
            <rect x="4" y="4" width="6.6" height="6.6" rx="1.8" />
            <rect x="13.4" y="4" width="6.6" height="6.6" rx="1.8" />
            <rect x="4" y="13.4" width="6.6" height="6.6" rx="1.8" />
            <rect x="13.4" y="13.4" width="6.6" height="6.6" rx="1.8" />
          </svg>
        </button>
        <span class="fmt-sep"></span>
      </template>
    </FormatBar>

    <div ref="listEl" class="outline-list" :class="{ 'outline-horizontal': horizontalOutline }">
      <div
        v-for="row in rows"
        :key="row.node.id"
        class="outline-row"
        :class="{ root: row.depth === 0, selected: row.node.id === state.selectedId }"
        :style="rowStyle(row)"
      >
        <span class="outline-guides" aria-hidden="true">
          <span
            v-for="(guide, index) in guides(row)"
            :key="index"
            class="guide-col"
            :class="{ full: guide.full, upper: guide.upper, lower: guide.lower }"
            :style="{ left: `${guide.left}px` }"
          ></span>
          <span v-if="row.depth > 0" class="guide-link" :style="linkStyle(row)"></span>
        </span>
        <span class="outline-bullet" :class="{ root: row.depth === 0 }"></span>
        <div class="outline-main">
          <div class="outline-title-line">
            <OutlineRichEditor
              :ref="(el) => setRowEditor(row.node.id, el)"
              :node="row.node"
              :depth="row.depth"
              :readonly="state.readOnly"
              @focus="onFocus(row)"
              @enter="addRowSibling(row)"
              @tab="onTabRow(row, $event)"
              @remove-empty="onEmptyBackspace(row)"
              @reflow="scheduleReflow"
            />
            <span v-if="row.node.link" class="outline-tag">{{ t('链接') }}</span>
          </div>
        </div>
        <button
          v-if="row.node.children?.length"
          class="outline-toggle"
          :class="{ collapsed: row.node.collapsed }"
          :title="row.node.collapsed ? t('展开子级') : t('收起子级')"
          :aria-label="row.node.collapsed ? t('展开子级') : t('收起子级')"
          :aria-expanded="row.node.collapsed ? 'false' : 'true'"
          @mousedown.prevent
          @click.stop="toggleRow(row)"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </div>
    </div>

    <input ref="fileInput" type="file" accept="image/*" multiple hidden @change="onImageChange" />

    <Teleport to=".app">
      <div v-if="mediaMenuOpen" class="outline-media-layer" @click.self="closeMediaMenu">
        <div
          class="outline-media-menu"
          role="menu"
          :style="{ left: `${mediaMenuPos.left}px`, top: `${mediaMenuPos.top}px` }"
        >
          <template v-if="menuView === 'root'">
            <button class="more-action" role="menuitem" @click="openInsertView">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 5v14M5 12h14" />
              </svg>
              <span>{{ t('插入') }}</span>
              <svg class="menu-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <path d="M9 5l7 7-7 7" />
              </svg>
            </button>
            <!-- 只有当前节点带表格 / 图片时才出现对应工具入口 -->
            <button
              v-if="selectedTable"
              class="more-action"
              role="menuitem"
              @click="openTableTools"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
                <path d="M3.5 9.5h17M3.5 14.5h17M9 4.5v15M15 4.5v15" />
              </svg>
              <span>{{ t('表格工具') }}</span>
            </button>
            <button
              v-if="selectedImage"
              class="more-action"
              role="menuitem"
              @click="openImageTools"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="3" />
                <circle cx="8.5" cy="8.5" r="1.6" />
                <path d="M21 15.5l-4.5-4.5L7 20" />
              </svg>
              <span>{{ t('图片工具') }}</span>
            </button>
            <button
              v-if="selectedLink"
              class="more-action"
              role="menuitem"
              @click="openLinkTools"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <path d="M10 13a4.5 4.5 0 0 0 6.4 0l2.6-2.6a4.5 4.5 0 0 0-6.4-6.4L11.4 5.2" />
                <path d="M14 11a4.5 4.5 0 0 0-6.4 0L5 13.6a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2" />
              </svg>
              <span>{{ t('链接工具') }}</span>
            </button>
          </template>
          <template v-else>
            <button class="more-action" role="menuitem" @click="menuView = 'root'">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <path d="M15 5l-7 7 7 7" />
              </svg>
              <span>{{ t('返回') }}</span>
            </button>
            <button class="more-action" role="menuitem" @click="chooseTable">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
                <path d="M3.5 9.5h17M3.5 14.5h17M9 4.5v15M15 4.5v15" />
              </svg>
              <span>{{ t('插入表格') }}</span>
            </button>
            <button class="more-action" role="menuitem" @click="chooseImage">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="3" />
                <circle cx="8.5" cy="8.5" r="1.6" />
                <path d="M21 15.5l-4.5-4.5L7 20" />
              </svg>
              <span>{{ t('插入图片') }}</span>
            </button>
            <button class="more-action" role="menuitem" @click="chooseLink">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <path d="M10 13a4.5 4.5 0 0 0 6.4 0l2.6-2.6a4.5 4.5 0 0 0-6.4-6.4L11.4 5.2" />
                <path d="M14 11a4.5 4.5 0 0 0-6.4 0L5 13.6a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2" />
              </svg>
              <span>{{ t('插入链接') }}</span>
            </button>
          </template>
        </div>
      </div>
    </Teleport>

    <Teleport to=".app">
      <div v-if="linkDialogOpen" class="table-picker-mask" @click.self="linkDialogOpen = false">
        <section class="table-picker" role="dialog" aria-modal="true" :aria-label="t('插入链接')">
          <header>
            <strong>{{ t('插入链接') }}</strong>
          </header>
          <div class="table-picker-fields link-fields">
            <label>
              <span>{{ t('链接地址') }}</span>
              <input
                v-model="linkDraft"
                type="url"
                placeholder="https://"
                spellcheck="false"
                @keydown.enter.prevent="applyLink"
              />
            </label>
          </div>
          <footer>
            <button class="ghost-btn" @click="linkDialogOpen = false">{{ t('取消') }}</button>
            <button class="ghost-btn danger" @click="removeLink">{{ t('移除') }}</button>
            <button class="ghost-btn primary" @click="applyLink">{{ t('确定') }}</button>
          </footer>
        </section>
      </div>
    </Teleport>

    <!-- 表格工具：大纲专用精简版，只保留表格相关区块 -->
    <Teleport to=".app">
      <OutlineTableSheet v-if="adjustOpen" @close="adjustOpen = false" />
    </Teleport>

    <Teleport to=".app">
      <NodeAdjustSheet v-if="imageToolsOpen" @close="imageToolsOpen = false" />
    </Teleport>

    <!-- 链接工具：与导图工具面板同一份区块 -->
    <Teleport to=".app">
      <div v-if="linkToolOpen" class="sheet-mask" @click.self="linkToolOpen = false">
        <section class="settings-sheet" role="dialog" :aria-label="t('链接工具')">
          <div class="sheet-grabber"></div>
          <header class="sheet-head">
            <h2>{{ t('链接工具') }}</h2>
            <button class="icon-btn" :aria-label="t('关闭工具面板')" @click="linkToolOpen = false">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </header>
          <div class="sheet-body">
            <LinkToolBlock />
          </div>
        </section>
      </div>
    </Teleport>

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
            <button class="ghost-btn primary" @click="confirmTablePick">{{ t('插入') }}</button>
          </footer>
        </section>
      </div>
    </Teleport>
  </div>
</template>
