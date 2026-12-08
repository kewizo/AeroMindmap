<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { computeLayout, NODE_PAD_X, NODE_PAD_Y, relationRoutes } from '../model/layout'
import { splitRichMedia } from '../model/rich'
import FormatBar from './FormatBar.vue'
import {
  addChild,
  addRelation,
  addSibling,
  beginEdit,
  cancelEdit,
  copySubtree,
  cutSubtree,
  editorSelection,
  findNode,
  getSelected,
  hasClipboard,
  pasteSubtree,
  removeNode,
  removeNodeImage,
  removeNodeTable,
  removeRelation,
  moveNodeTo,
  select,
  setRich,
  setTableCell,
  setTableCellAlign,
  settings,
  state,
  THEMES,
  toggleCollapse,
  undo,
  redo,
  updateNodeStyle,
  updateNodeTable,
} from '../store/mindmap'

const wrap = ref(null)
const svg = ref(null)
const editorRef = ref(null)
// 编辑态下按编辑器实际内容撑开节点卡片，避免内容超出卡片。
const editorBox = ref({ w: 0, h: 0 })
const draftHtml = ref('')
const ZWSP = '\u200b'
const INLINE_MEDIA_SELECTOR = '[data-inline-media]'
const HIGHLIGHT_FILL = '#FDE047'

const view = reactive({ x: 0, y: 0, k: 1 })
const isPanning = ref(false)

const MIN_K = 0.25
const MAX_K = 2.6
const pointers = new Map()
let panState = null
let pinchState = null
let viewAnimation = 0
let viewAnimationDone = null
let longPressTimer = null
let longPressStart = null
let tapCenterTimer = null
let lastTap = { id: null, at: 0 }
let nodeTap = null
let backgroundTap = null
let suppressEditorBlur = false
let renamePendingId = null
let renameToken = 0
const dragState = ref(null)

const menu = reactive({ visible: false, x: 0, y: 0, nodeId: null })

const theme = computed(() => THEMES.find((item) => item.name === settings.theme) || THEMES[0])
const docSettings = computed(() => state.doc?.settings || {})

const layout = computed(() =>
  computeLayout(state.doc.root, {
    mode: docSettings.value.layout || 'both',
    edge: docSettings.value.edge || 'curve',
    colorMode: docSettings.value.colorMode || 'color',
    primary: theme.value.primary,
    palette: theme.value.palette,
  })
)

const selectedNode = computed(() => layout.value.byId.get(state.selectedId) || null)
const editingNode = computed(() =>
  state.editingId ? layout.value.byId.get(state.editingId) || null : null
)

const backgroundFill = computed(() => {
  if (docSettings.value.background === 'dots') return 'url(#dotPattern)'
  if (docSettings.value.background === 'grid') return 'url(#gridPattern)'
  return 'var(--canvas)'
})

const relationFrom = ref(null)
const selectedRelation = ref(null)
// 关联线先沿用已有路由（新关系用直连占位），布局稳定后再延迟计算真实路由，
// 避免拖拽 / 缩放期间反复跑 A* 阻塞交互。
const relationPaths = ref([])
let relationRouteTimer = 0
let lastDragNodeId = null

function relationPlaceholder(relation, currentLayout) {
  const from = currentLayout.byId.get(relation.from)
  const to = currentLayout.byId.get(relation.to)
  if (!from || !to) return null
  const dx = to.x - from.x
  const dy = to.y - from.y
  const distance = Math.hypot(dx, dy) || 1
  const bend = Math.min(18, distance * 0.12)
  const cx = (from.x + to.x) / 2 - (dy / distance) * bend
  const cy = (from.y + to.y) / 2 + (dx / distance) * bend
  return `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(
    1
  )} ${to.x.toFixed(1)} ${to.y.toFixed(1)}`
}

// 路由可能失败、返回空或含非法坐标；这里按关系逐条合并，始终保留占位路径。
function applyRelationPaths(relations, currentLayout) {
  const previous = new Map(relationPaths.value.map((item) => [item.id, item.path]))
  let routed = []
  try {
    routed = relationRoutes(relations, currentLayout) || []
  } catch (error) {
    routed = []
  }
  const routedById = new Map(
    routed
      .filter((item) => item?.path && !/NaN|Infinity/.test(item.path))
      .map((item) => [item.id, item.path])
  )
  relationPaths.value = relations
    .map((relation) => {
      const path =
        routedById.get(relation.id) ||
        previous.get(relation.id) ||
        relationPlaceholder(relation, currentLayout)
      return path && !/NaN|Infinity/.test(path) ? { id: relation.id, path } : null
    })
    .filter(Boolean)
}

function scheduleRelationRoutes() {
  clearTimeout(relationRouteTimer)
  relationRouteTimer = 0
  const relations = state.doc?.relations || []
  const currentLayout = layout.value
  if (!relations.length) {
    relationPaths.value = []
    return
  }
  // 拖动中冻结路由：继续沿用缓存路径，不跑 A*，保证拖动手感。
  if (dragState.value) return
  const movedId = lastDragNodeId
  lastDragNodeId = null
  // 关联线较多时做局部失效：拖动节点不是任何关联线的端点，就保留现有路由。
  if (
    movedId &&
    relations.length > 5 &&
    !relations.some((relation) => relation.from === movedId || relation.to === movedId)
  ) {
    return
  }
  // 先保证每条关系都有可见占位线，再异步换成精确路由。
  applyRelationPaths(relations, currentLayout)
  // 关联线不超过 5 条时松手立即精算；更多时才延迟，避免长时间占用主线程。
  const delay = relations.length <= 5 ? 0 : 90
  relationRouteTimer = setTimeout(() => {
    relationRouteTimer = 0
    applyRelationPaths(state.doc?.relations || [], layout.value)
  }, delay)
}

watch(
  () => [
    layout.value,
    (state.doc?.relations || []).map((relation) => `${relation.id}:${relation.from}>${relation.to}`).join('|'),
  ],
  scheduleRelationRoutes,
  { immediate: true }
)
const relationActionsVisible = computed(
  () =>
    !!selectedRelation.value &&
    relationPaths.value.some((relation) => relation.id === selectedRelation.value.id)
)

function selectRelation(event, id) {
  if (event.pointerType === 'mouse' && event.button !== 0) return
  closeNodeMenu()
  select(null)
  const rect = wrap.value?.getBoundingClientRect()
  if (!rect) return
  selectedRelation.value = {
    id,
    x: clamp(event.clientX - rect.left, 90, Math.max(90, rect.width - 90)),
    y: clamp(event.clientY - rect.top, 72, Math.max(72, rect.height - 20)),
  }
}

function deleteSelectedRelation() {
  if (selectedRelation.value) removeRelation(selectedRelation.value.id)
  selectedRelation.value = null
}

function tableCellX(node, col) {
  let x = node.table.x
  for (let index = 0; index < col; index += 1) x += node.table.colWidths[index]
  return x
}

function tableCellY(node, row) {
  let y = node.table.y
  for (let index = 0; index < row; index += 1) y += node.table.rowHeights[index]
  return y
}

const CELL_LINE_H = 12

function cellAlignOf(node, row, col) {
  const value = node?.table?.aligns?.[row]?.[col]
  return value === 'left' || value === 'right' ? value : 'center'
}

function cellLines(node, row, col) {
  const text = String(node.table.cells?.[row]?.[col] ?? '')
  const width = node.table.colWidths[col] || 84
  const height = node.table.rowHeights[row] || 30
  const maxChars = Math.max(1, Math.floor((width - 8) / 7))
  const maxLines = Math.max(1, Math.floor((height - 4) / CELL_LINE_H))
  const source = text.split('\n')
  const kept = source.slice(0, maxLines)
  return kept.map((line, index) => {
    const lastKept = index === kept.length - 1
    if (line.length > maxChars || (lastKept && source.length > maxLines)) {
      const slice = line.length > maxChars ? line.slice(0, Math.max(0, maxChars - 1)) : line
      return `${slice}…`
    }
    return line
  })
}

function tableCellTextX(node, col, align) {
  if (align === 'left') return tableCellX(node, col) + 6
  if (align === 'right') return tableCellX(node, col) + node.table.colWidths[col] - 6
  return tableCellX(node, col) + node.table.colWidths[col] / 2
}

function activeCellAlign() {
  const edit = cellEdit.value
  if (!edit) return ''
  const node = layout.value.byId.get(edit.nodeId)
  return node ? cellAlignOf(node, edit.row, edit.col) : ''
}

const cellEdit = ref(null)
const cellText = ref('')
const cellInputRef = ref(null)

function openCellEdit(node, row, col) {
  if (!node?.table) return
  if (state.editingId) commitEdit()
  cancelPendingRename()
  select(node.id)
  cellEdit.value = { nodeId: node.id, row, col }
  cellText.value = String(node.table.cells?.[row]?.[col] ?? '')
  nextTick(() => {
    cellInputRef.value?.focus()
    cellInputRef.value?.select()
  })
}

const cellEditorStyle = computed(() => {
  const edit = cellEdit.value
  if (!edit) return null
  const node = layout.value.byId.get(edit.nodeId)
  if (!node?.table) return null
  return {
    left: `${view.x + (node.x + tableCellX(node, edit.col)) * view.k}px`,
    top: `${view.y + (node.y + tableCellY(node, edit.row)) * view.k}px`,
    width: `${node.table.colWidths[edit.col] * view.k}px`,
    height: `${node.table.rowHeights[edit.row] * view.k}px`,
    fontSize: `${Math.max(9, 11 * view.k)}px`,
    textAlign: cellAlignOf(node, edit.row, edit.col),
  }
})

function commitCellEdit() {
  const edit = cellEdit.value
  if (!edit) return
  cellEdit.value = null
  setTableCell(edit.row, edit.col, cellText.value, edit.nodeId)
  cellText.value = ''
}

function cancelCellEdit() {
  cellEdit.value = null
  cellText.value = ''
}

function onCellKeyDown(event) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    commitCellEdit()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    cancelCellEdit()
  }
}

function escapeAttr(value) {
  return escapeHtml(String(value ?? '')).replace(/"/g, '&quot;')
}

function inlineImageHtml(nodeId, image) {
  const scale = view.k
  return `<span class="inline-media inline-media-image" data-inline-media="image" data-node-id="${escapeAttr(nodeId)}" contenteditable="false"><img src="${escapeAttr(image.src)}" alt="" draggable="false" style="width:${image.w * scale}px;height:${image.h * scale}px"></span>`
}

function inlineTableHtml(nodeId, table) {
  const scale = view.k
  const fontSize = Math.max(8, Math.round(10 * scale))
  let rows = ''
  for (let r = 0; r < table.rows; r += 1) {
    let cells = ''
    for (let c = 0; c < table.cols; c += 1) {
      const text = escapeHtml(String(table.cells?.[r]?.[c] ?? ''))
      cells += `<td data-inline-cell="1" data-node-id="${escapeAttr(nodeId)}" data-row="${r}" data-col="${c}" style="width:${table.colWidths[c] * scale}px;height:${table.rowHeights[r] * scale}px;font-size:${fontSize}px">${text}</td>`
    }
    rows += `<tr>${cells}</tr>`
  }
  return `<span class="inline-media inline-media-table" data-inline-media="table" data-node-id="${escapeAttr(nodeId)}" contenteditable="false"><table style="width:${table.width * scale}px;height:${table.height * scale}px"><tbody>${rows}</tbody></table></span>`
}

/**
 * 编辑态把图片/表格作为行内对象拼进同一段可编辑内容，非编辑态仍走原有布局。
 */
function buildEditorHtml(node, record) {
  const textHtml =
    node.rich && String(node.text || '').trim()
      ? node.rich
      : escapeHtml(node.text || '').replace(/\n/g, '<br>')
  const imageHtml = record?.image ? inlineImageHtml(node.id, record.image) : ''
  const tableHtml = record?.table ? inlineTableHtml(node.id, record.table) : ''
  if (!imageHtml && !tableHtml) return textHtml
  const compact = (docSettings.value.layout || 'both') === 'bubble'
  const parsed = node.rich && node.rich.includes('data-inline-media') ? splitRichMedia(node.rich) : []
  const hasMarkers = parsed.some((block) => block.type === 'media')
  let parts
  if (hasMarkers) {
    // 媒体已是富文本里的行内标记，按原顺序还原成可编辑的行内对象。
    const kinds = new Set(parsed.filter((block) => block.type === 'media').map((block) => block.media))
    parts = parsed.map((block) => {
      if (block.type === 'text') return block.html
      return block.media === 'image' ? imageHtml : block.media === 'table' ? tableHtml : ''
    })
    if (record?.image && !kinds.has('image')) parts.push(imageHtml)
    if (record?.table && !kinds.has('table')) parts.push(tableHtml)
  } else {
    parts = compact
      ? [textHtml, imageHtml, tableHtml]
      : [imageHtml, textHtml, tableHtml]
  }
  const body = parts.filter(Boolean).join(ZWSP)
  return `${ZWSP}${body}${ZWSP}`
}

function editorPlainText(el) {
  if (!el) return ''
  const clone = el.cloneNode(true)
  clone.querySelectorAll(INLINE_MEDIA_SELECTOR).forEach((item) => item.remove())
  return (clone.textContent || '').replace(/\u200b/g, '')
}

function isZwspText(node) {
  return node?.nodeType === 3 && !(node.nodeValue || '').replace(/\u200b/g, '')
}

function closestInlineMedia(node) {
  return node?.nodeType === 1 ? node.closest?.(INLINE_MEDIA_SELECTOR) || null : null
}

function inlineMediaBefore(el) {
  const selection = window.getSelection()
  if (!el || !selection || !selection.rangeCount) return null
  const range = selection.getRangeAt(0)
  if (!range.collapsed || !el.contains(range.startContainer)) return null
  const start = range.startContainer
  const offset = range.startOffset
  let candidate
  if (start.nodeType === 3) {
    if ((start.nodeValue || '').slice(0, offset).replace(/\u200b/g, '')) return null
    candidate = start.previousSibling
  } else {
    candidate = start.childNodes[offset - 1] || null
  }
  while (candidate && isZwspText(candidate)) candidate = candidate.previousSibling
  return closestInlineMedia(candidate)
}

function inlineMediaAfter(el) {
  const selection = window.getSelection()
  if (!el || !selection || !selection.rangeCount) return null
  const range = selection.getRangeAt(0)
  if (!range.collapsed || !el.contains(range.startContainer)) return null
  const start = range.startContainer
  const offset = range.startOffset
  let candidate
  if (start.nodeType === 3) {
    if ((start.nodeValue || '').slice(offset).replace(/\u200b/g, '')) return null
    candidate = start.nextSibling
  } else {
    candidate = start.childNodes[offset] || null
  }
  while (candidate && isZwspText(candidate)) candidate = candidate.nextSibling
  return closestInlineMedia(candidate)
}

function setCaretAt(parent, index) {
  const range = document.createRange()
  const ref = parent.childNodes[index] || null
  if (ref) range.setStartBefore(ref)
  else range.setStart(parent, parent.childNodes.length)
  range.collapse(true)
  const selection = window.getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
}

function removeInlineMediaElement(el) {
  if (!el?.parentNode) return
  const parent = el.parentNode
  const index = [...parent.childNodes].indexOf(el)
  el.remove()
  setCaretAt(parent, index)
}

function removeMediaStore(type, nodeId) {
  if (type === 'table') removeNodeTable(nodeId)
  else if (type === 'image') removeNodeImage(nodeId)
}

function removeAdjacentInlineMedia(el, nodeId) {
  const type = el.dataset?.inlineMedia
  removeInlineMediaElement(el)
  if (type) removeMediaStore(type, nodeId)
  measureEditorBox()
}

/**
 * 按明确顺序删除媒体：先表格，再图片。一次只删一个。
 */
function deleteNodeMediaOnce(id) {
  const node = findNode(id)?.node
  if (!node) return null
  if (node.table) {
    removeNodeTable(id)
    return 'table'
  }
  if (node.image) {
    removeNodeImage(id)
    return 'image'
  }
  return null
}

function deleteInlineMediaFallback(nodeId) {
  const node = findNode(nodeId)?.node
  if (!node) return false
  const type = node.table ? 'table' : node.image ? 'image' : null
  if (!type) return false
  const el = editorRef.value?.querySelector(`[data-inline-media="${type}"]`)
  if (el) removeInlineMediaElement(el)
  removeMediaStore(type, nodeId)
  measureEditorBox()
  return true
}

function onEditorPointerDown(event) {
  const cell = event.target?.closest?.('[data-inline-cell]')
  if (!cell || !editorRef.value?.contains(cell)) return
  const node = layout.value.byId.get(cell.dataset.nodeId)
  if (!node?.table) return
  event.preventDefault()
  event.stopPropagation()
  openCellEdit(node, Number(cell.dataset.row), Number(cell.dataset.col))
}

const tableDrag = ref(null)

function startTableResize(event, node, edge, index = -1) {
  const source = findNode(node.id)?.node?.table
  tableDrag.value = {
    id: node.id,
    edge,
    index,
    x: event.clientX,
    y: event.clientY,
    scale: node.table.scale || 1,
    colWidths: [...(source?.colWidths || node.table.colWidths)],
    rowHeights: [...(source?.rowHeights || node.table.rowHeights)],
  }
}

function resizeTableByPointer(event) {
  const drag = tableDrag.value
  if (!drag) return
  const scale = drag.scale || 1
  const dx = (event.clientX - drag.x) / view.k
  const dy = (event.clientY - drag.y) / view.k
  if (drag.edge === 'column') {
    const index = drag.index
    if (index < 0 || index + 1 >= drag.colWidths.length) return
    const widths = [...drag.colWidths]
    const next = Math.max(36, Math.min(320, Math.round(drag.colWidths[index] + dx / scale)))
    widths[index] = next
    widths[index + 1] = Math.max(
      36,
      Math.min(320, drag.colWidths[index + 1] - (next - drag.colWidths[index]))
    )
    updateNodeTable({ colWidths: widths }, drag.id)
  } else if (drag.edge === 'row') {
    const index = drag.index
    if (index < 0 || index + 1 >= drag.rowHeights.length) return
    const heights = [...drag.rowHeights]
    const next = Math.max(24, Math.min(160, Math.round(drag.rowHeights[index] + dy)))
    heights[index] = next
    heights[index + 1] = Math.max(
      24,
      Math.min(160, drag.rowHeights[index + 1] - (next - drag.rowHeights[index]))
    )
    updateNodeTable({ rowHeights: heights }, drag.id)
  } else if (drag.edge === 'right') {
    const index = drag.colWidths.length - 1
    if (index < 0) return
    const widths = [...drag.colWidths]
    widths[index] = Math.max(36, Math.min(320, Math.round(drag.colWidths[index] + dx / scale)))
    updateNodeTable({ colWidths: widths }, drag.id)
  } else if (drag.edge === 'bottom') {
    const index = drag.rowHeights.length - 1
    if (index < 0) return
    const heights = [...drag.rowHeights]
    heights[index] = Math.max(24, Math.min(160, Math.round(drag.rowHeights[index] + dy)))
    updateNodeTable({ rowHeights: heights }, drag.id)
  }
}

const editorStyle = computed(() => {
  const node = editingNode.value
  if (!node) return null
  const radius = (node.depth === 0 ? 16 : node.depth === 1 ? 13 : 11) * view.k
  return {
    left: `${view.x + node.x * view.k}px`,
    top: `${view.y + node.y * view.k}px`,
    minWidth: `${node.w * view.k}px`,
    maxWidth: 'none',
    minHeight: `${node.h * view.k}px`,
    boxSizing: 'border-box',
    transform: 'translate(-50%, -50%)',
    padding: `${NODE_PAD_Y * view.k}px ${NODE_PAD_X * view.k}px`,
    fontSize: `${node.fontSize * view.k}px`,
    borderRadius: `${Math.max(6, radius)}px`,
    background: 'transparent',
    color: nodeTextColor(node),
    textAlign: node.align,
    fontWeight: node.bold ? 700 : 500,
    fontStyle: node.italic ? 'italic' : 'normal',
    textDecoration: node.underline ? 'underline' : 'none',
    letterSpacing: `${node.letterSpacing * view.k}px`,
    lineHeight: node.lineSpacing,
    border: 'none',
    boxShadow: 'none',
  }
})

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function cardW(node) {
  if (state.editingId !== node.id) return node.w
  return Math.max(node.w, editorBox.value.w / (view.k || 1))
}

function cardH(node) {
  if (state.editingId !== node.id) return node.h
  return Math.max(node.h, editorBox.value.h / (view.k || 1))
}

function toggleSide(node) {
  return node.depth === 0 ? 1 : node.side || 1
}

function branchColor(node) {
  return node?.color || null
}

function edgeColor(edge) {
  return edge.color || 'var(--line-strong)'
}

function rectStyle(node) {
  const base = {
    rx: node.depth === 0 ? 16 : node.depth === 1 ? 13 : 11,
    strokeWidth: 0,
    stroke: 'none',
    filter: node.depth === 0 ? 'url(#rootShadow)' : 'url(#nodeShadow)',
  }
  const branch = branchColor(node)
  let style
  if (node.depth === 0) {
    style = {
      ...base,
      fill: node.bg || 'var(--primary)',
      stroke: 'var(--primary)',
      strokeWidth: 2,
    }
  } else if (node.depth === 1) {
    style = {
      ...base,
      fill: node.bg || branch,
      stroke: node.bg || branch,
      strokeWidth: 1.5,
    }
  } else {
    style = {
      ...base,
      fill: node.bg || 'var(--node-fill)',
      stroke: node.bg || branch || 'var(--node-border)',
      strokeWidth: 1.3,
    }
  }
  if (state.selectedId === node.id) {
    return { ...style, stroke: 'var(--primary)', strokeWidth: 2.2, filter: 'url(#nodeShadow)' }
  }
  return style
}

function nodeTextColor(node) {
  if (node.textColor) return node.textColor
  if (node.depth <= 1) return '#FFFFFF'
  return 'var(--node-text)'
}

function segmentColor(node, segment) {
  return segment.color || nodeTextColor(node)
}

function textAnchor(node) {
  return node.align === 'left' ? 'start' : node.align === 'right' ? 'end' : 'middle'
}

function textX(node) {
  if (node.align === 'left') return -node.w / 2 + NODE_PAD_X
  if (node.align === 'right') return node.w / 2 - NODE_PAD_X
  return 0
}

function highlightRect(node, block, item) {
  const line = block.lines[item.line]
  const height = Math.min(
    Math.round(node.fontSize * 1.45),
    Math.max(10, node.lineHeight - 1)
  )
  const lineLeft =
    textX(node) -
    (node.align === 'center' ? line.width / 2 : node.align === 'right' ? line.width : 0)
  const centerY =
    block.textOffsetY + (item.line - (block.lines.length - 1) / 2) * node.lineHeight
  const minY = -node.h / 2 + 1
  const maxY = node.h / 2 - 1 - height
  const y = Math.max(minY, Math.min(Math.max(minY, maxY), centerY - height / 2))
  return {
    x: lineLeft + item.x,
    y,
    width: item.width,
    height,
    rx: 1.5,
  }
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function cancelViewAnimation() {
  if (viewAnimation) {
    cancelAnimationFrame(viewAnimation)
    viewAnimation = 0
  }
  if (viewAnimationDone) {
    const done = viewAnimationDone
    viewAnimationDone = null
    done()
  }
}

function animateViewTo(target, duration = 260, onDone = null) {
  cancelViewAnimation()
  const start = { x: view.x, y: view.y, k: view.k }
  viewAnimationDone = onDone
  const finish = () => {
    viewAnimation = 0
    const done = viewAnimationDone
    viewAnimationDone = null
    done?.()
  }
  const startedAt = performance.now()
  const step = (time) => {
    const progress = Math.min(1, (time - startedAt) / duration)
    const eased = 1 - Math.pow(1 - progress, 3)
    view.x = start.x + (target.x - start.x) * eased
    view.y = start.y + (target.y - start.y) * eased
    view.k = start.k + (target.k - start.k) * eased
    if (progress < 1) viewAnimation = requestAnimationFrame(step)
    else finish()
  }
  viewAnimation = requestAnimationFrame(step)
}

function nodeIsCentered(node) {
  const el = wrap.value
  if (!el || !node) return false
  return (
    Math.abs(view.x + node.x * view.k - el.clientWidth / 2) < 1.5 &&
    Math.abs(view.y + node.y * view.k - el.clientHeight / 2) < 1.5
  )
}

function focusNode(node) {
  const el = wrap.value
  if (!el || !node) return Promise.resolve()
  const target = {
    k: view.k,
    x: el.clientWidth / 2 - node.x * view.k,
    y: el.clientHeight / 2 - node.y * view.k,
  }
  if (Math.abs(target.x - view.x) < 1 && Math.abs(target.y - view.y) < 1) {
    return Promise.resolve()
  }
  return new Promise((resolve) => animateViewTo(target, 260, resolve))
}

function clearTapCenter() {
  if (tapCenterTimer) {
    clearTimeout(tapCenterTimer)
    tapCenterTimer = null
  }
}

function scheduleTapCenter(node) {
  clearTapCenter()
  tapCenterTimer = setTimeout(() => {
    tapCenterTimer = null
    focusNode(node)
  }, 290)
}

function cancelLongPressTimer() {
  if (longPressTimer) {
    clearTimeout(longPressTimer)
    longPressTimer = null
  }
}

function cancelLongPress() {
  cancelLongPressTimer()
  clearTouchDragTimer()
  longPressStart = null
}

function openNodeMenu(clientX, clientY, node) {
  if (!wrap.value) return
  const rect = wrap.value.getBoundingClientRect()
  menu.nodeId = node.id
  menu.x = clamp(clientX - rect.left, 10, Math.max(10, rect.width - 176))
  menu.y = clamp(clientY - rect.top, 10, Math.max(10, rect.height - 200))
  menu.visible = true
}

function closeNodeMenu() {
  menu.visible = false
  menu.nodeId = null
}

function scenePoint(event) {
  const el = wrap.value
  if (!el) return { x: 0, y: 0 }
  const rect = el.getBoundingClientRect()
  return {
    x: (event.clientX - rect.left - view.x) / view.k,
    y: (event.clientY - rect.top - view.y) / view.k,
  }
}

const DRAG_START_MOUSE = 4
const DRAG_START_TOUCH = 6
const TOUCH_DRAG_HOLD = 120
const SNAP_DISTANCE = 84
const AUTO_SCROLL_EDGE = 60
const AUTO_SCROLL_SPEED = 18
let touchDragTimer = 0
let autoScrollFrame = 0
let flyTimer = 0
let dragPointer = null

function clearTouchDragTimer() {
  if (touchDragTimer) {
    clearTimeout(touchDragTimer)
    touchDragTimer = 0
  }
}

/** 被拖动子树：整体标灰并禁止作为落点，同时天然防止成环。 */
function buildDropSlots(dragId) {
  const root = state.doc?.root
  const blocked = new Set()
  const collect = (node) => {
    blocked.add(node.id)
    ;(node.children || []).forEach(collect)
  }
  const dragged = findNode(dragId)?.node
  if (dragged) collect(dragged)
  const slots = []
  const walk = (node, parent, index) => {
    if (blocked.has(node.id)) return
    const geo = layout.value.byId.get(node.id)
    if (geo) {
      slots.push({
        kind: 'child',
        nodeId: node.id,
        parentId: node.id,
        index: (node.children || []).length,
        geo,
      })
      if (parent && index >= 0) {
        slots.push({ kind: 'before', nodeId: node.id, parentId: parent.id, index, geo })
        slots.push({ kind: 'after', nodeId: node.id, parentId: parent.id, index: index + 1, geo })
      }
    }
    ;(node.children || []).forEach((child, childIndex) => walk(child, node, childIndex))
  }
  if (root) walk(root, null, -1)
  return { blocked, slots }
}

const SLOT_PRIORITY = { child: 0, before: 1, after: 2 }

function slotDistance(slot, px, py) {
  const geo = slot.geo
  const halfW = geo.w / 2
  const halfH = geo.h / 2
  const insideX = Math.abs(px - geo.x) <= halfW
  const insideY = Math.abs(py - geo.y) <= halfH
  const inside = insideX && insideY
  // 节点上下边缘留一条窄带专门用于同级插入。
  const band = Math.min(9, halfH * 0.3)
  if (slot.kind === 'child') {
    const dx = insideX ? 0 : Math.abs(px - geo.x) - halfW
    const dy = insideY ? 0 : Math.abs(py - geo.y) - halfH
    let distance = Math.hypot(dx, dy)
    if (inside && Math.abs(py - geo.y) > halfH - band) distance += 40
    // 节点上下边缘外 10px 的间隙优先给同级插入，而不是吸附成子节点。
    if (!inside && insideX && Math.abs(py - geo.y) <= halfH + 10) distance += 40
    return distance
  }
  const anchorY = slot.kind === 'before' ? geo.y - halfH - 8 : geo.y + halfH + 8
  let distance = Math.hypot(px - geo.x, py - anchorY)
  if (inside) {
    const inTopBand = py <= geo.y - halfH + band
    const inBottomBand = py >= geo.y + halfH - band
    if (slot.kind === 'before' && inTopBand) return 0
    if (slot.kind === 'after' && inBottomBand) return 0
    distance += 40
  }
  return distance
}

/** 永远返回唯一的最近槽位；距离相同按 child < before < after、节点 id、序号固定决胜。 */
function pickDropSlot(px, py) {
  const drag = dragState.value
  if (!drag?.slots?.length) return null
  let best = null
  for (const slot of drag.slots) {
    const distance = slotDistance(slot, px, py)
    if (!best) {
      best = { slot, distance }
      continue
    }
    if (Math.abs(distance - best.distance) > 0.6) {
      if (distance < best.distance) best = { slot, distance }
      continue
    }
    const slotPriority = SLOT_PRIORITY[slot.kind]
    const bestPriority = SLOT_PRIORITY[best.slot.kind]
    if (slotPriority !== bestPriority) {
      if (slotPriority < bestPriority) best = { slot, distance }
      continue
    }
    const slotId = String(slot.nodeId)
    const bestId = String(best.slot.nodeId)
    if (slotId !== bestId) {
      if (slotId < bestId) best = { slot, distance }
      continue
    }
    if (slot.index < best.slot.index) best = { slot, distance }
  }
  if (!best) return null
  const geo = best.slot.geo
  const anchor =
    best.slot.kind === 'before'
      ? { x: geo.x, y: geo.y - geo.h / 2 - 8 }
      : best.slot.kind === 'after'
        ? { x: geo.x, y: geo.y + geo.h / 2 + 8 }
        : { x: geo.x, y: geo.y }
  return { ...best.slot, anchor, distance: best.distance, snapped: best.distance > SNAP_DISTANCE }
}

function startNodeDrag(event, info) {
  if (dragState.value?.flying) return
  const node = layout.value.byId.get(info.node.id)
  cancelLongPress()
  if (!node || node.depth === 0) return
  const point = scenePoint(event)
  cancelPendingRename()
  clearTapCenter()
  cancelViewAnimation()
  closeNodeMenu()
  const { blocked, slots } = buildDropSlots(node.id)
  dragState.value = {
    id: node.id,
    node,
    grabX: node.x - point.x,
    grabY: node.y - point.y,
    x: node.x,
    y: node.y,
    origin: { x: node.x, y: node.y, w: node.w, h: node.h },
    blocked,
    slots,
    hover: null,
    flying: false,
  }
  dragPointer = { clientX: event.clientX, clientY: event.clientY }
  document.body.classList.add('node-dragging')
  isPanning.value = false
  panState = null
  pointers.clear()
  nodeTap = null
  refreshDragFromPointer()
  startAutoScroll()
}

function pointerScene() {
  const el = wrap.value
  if (!el || !dragPointer) return { x: 0, y: 0 }
  const rect = el.getBoundingClientRect()
  return {
    x: (dragPointer.clientX - rect.left - view.x) / view.k,
    y: (dragPointer.clientY - rect.top - view.y) / view.k,
  }
}

function refreshDragFromPointer() {
  const drag = dragState.value
  if (!drag || drag.flying || !dragPointer) return
  const point = pointerScene()
  drag.x = point.x + drag.grabX
  drag.y = point.y + drag.grabY
  drag.hover = pickDropSlot(point.x, point.y)
}

function updateNodeDrag(event) {
  const drag = dragState.value
  if (!drag || drag.flying) return
  dragPointer = { clientX: event.clientX, clientY: event.clientY }
  refreshDragFromPointer()
}

/** 指针靠近视口边缘 60px 内自动平移；指针始终换算成画布坐标，缩放不影响落点。 */
function startAutoScroll() {
  if (autoScrollFrame) return
  const tick = () => {
    const drag = dragState.value
    if (!drag || drag.flying || !dragPointer || !wrap.value) {
      stopAutoScroll()
      return
    }
    const rect = wrap.value.getBoundingClientRect()
    const speedAt = (distance) =>
      clamp((AUTO_SCROLL_EDGE - distance) / AUTO_SCROLL_EDGE, 0, 1) * AUTO_SCROLL_SPEED
    const left = dragPointer.clientX - rect.left
    const right = rect.right - dragPointer.clientX
    const top = dragPointer.clientY - rect.top
    const bottom = rect.bottom - dragPointer.clientY
    let dx = 0
    let dy = 0
    if (left < AUTO_SCROLL_EDGE) dx += speedAt(Math.max(0, left))
    if (right < AUTO_SCROLL_EDGE) dx -= speedAt(Math.max(0, right))
    if (top < AUTO_SCROLL_EDGE) dy += speedAt(Math.max(0, top))
    if (bottom < AUTO_SCROLL_EDGE) dy -= speedAt(Math.max(0, bottom))
    if (dx || dy) {
      cancelViewAnimation()
      view.x += dx
      view.y += dy
      refreshDragFromPointer()
    }
    autoScrollFrame = requestAnimationFrame(tick)
  }
  autoScrollFrame = requestAnimationFrame(tick)
}

function stopAutoScroll() {
  if (autoScrollFrame) cancelAnimationFrame(autoScrollFrame)
  autoScrollFrame = 0
}

function endDragState() {
  stopAutoScroll()
  clearTouchDragTimer()
  if (flyTimer) {
    clearTimeout(flyTimer)
    flyTimer = 0
  }
  dragPointer = null
  document.body.classList.remove('node-dragging')
  dragState.value = null
  // 拖动冻结期间布局可能已变化，Fly 结束后补一次关联线重算。
  nextTick(() => scheduleRelationRoutes())
}

function finishNodeDrag(cancelled = false) {
  const drag = dragState.value
  if (!drag || drag.flying) return
  if (cancelled) {
    endDragState()
    return
  }
  const slot = drag.hover
  const moved = slot ? moveNodeTo(drag.id, slot.parentId, slot.index) : false
  if (!moved) {
    // 没有可提交的落点：160ms 回弹到原位，不改数据。
    drag.hover = null
    drag.flying = true
    const origin = drag.origin
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!dragState.value) return
        drag.x = origin.x
        drag.y = origin.y
        flyTimer = setTimeout(endDragState, 170)
      })
    })
    return
  }
  lastDragNodeId = drag.id
  drag.flying = true
  nextTick(() => {
    const node = layout.value.byId.get(drag.id)
    if (!node) {
      endDragState()
      return
    }
    // 一次性提交后，ghost 从松手位置 160ms FLIP 到节点真实位置。
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!dragState.value) return
        drag.x = node.x
        drag.y = node.y
        flyTimer = setTimeout(endDragState, 170)
      })
    })
  })
  setTimeout(() => {
    if (lastDragNodeId === drag.id) lastDragNodeId = null
  }, 260)
}

const dragGhostStyle = computed(() => {
  const drag = dragState.value
  if (!drag) return {}
  return {
    transform: `translate(${drag.x}px, ${drag.y}px)`,
    transition: drag.flying ? 'transform 160ms cubic-bezier(0.22, 0.61, 0.36, 1)' : 'none',
  }
})

function onNodePointerDown(event, node) {
  event.stopPropagation()
  if (event.pointerType === 'mouse' && event.button !== 0) return
  clearTapCenter()
  if (renamePendingId && renamePendingId !== node.id) cancelPendingRename()
  if (cellEdit.value) commitCellEdit()
  if (relationFrom.value) {
    const fromId = relationFrom.value.id
    relationFrom.value = null
    if (fromId !== node.id) {
      addRelation(fromId, node.id)
      select(node.id)
    }
    return
  }
  if (state.editingId === node.id) return
  if (state.editingId && state.editingId !== node.id) commitEdit()
  closeNodeMenu()
  selectedRelation.value = null
  const wasSelected = state.selectedId === node.id
  select(node.id)
  cancelLongPress()
  const now = performance.now()
  if (lastTap.id === node.id && now - lastTap.at < 320) {
    lastTap = { id: null, at: 0 }
    clearTapCenter()
    startRename(node)
    return
  }
  lastTap = { id: node.id, at: now }
  nodeTap = {
    node,
    wasSelected,
    x: event.clientX,
    y: event.clientY,
    at: performance.now(),
    pointerId: event.pointerId,
  }
  longPressStart = {
    x: event.clientX,
    y: event.clientY,
    node,
    pointerId: event.pointerId,
    at: performance.now(),
  }
  // 触屏：按住 120ms 即进入拖动；鼠标保持短位移阈值，避免影响点选。
  clearTouchDragTimer()
  if (event.pointerType !== 'mouse') {
    touchDragTimer = setTimeout(() => {
      touchDragTimer = 0
      if (!longPressStart || dragState.value) return
      const info = longPressStart
      startNodeDrag(
        { clientX: info.x, clientY: info.y, pointerType: 'touch', pointerId: info.pointerId },
        info
      )
    }, TOUCH_DRAG_HOLD)
  }
  longPressTimer = setTimeout(() => {
    longPressTimer = null
    nodeTap = null
    clearTapCenter()
    if (!longPressStart || dragState.value) return
    const info = longPressStart
    openNodeMenu(info.x, info.y, info.node)
  }, 500)
}

function onNodeContextMenu(event, node) {
  event.preventDefault()
  event.stopPropagation()
  cancelPendingRename()
  clearTapCenter()
  cancelLongPress()
  select(node.id)
  openNodeMenu(event.clientX, event.clientY, node)
}

function onGlobalPointerMove(event) {
  if (tableDrag.value) {
    resizeTableByPointer(event)
    return
  }
  if (dragState.value) {
    updateNodeDrag(event)
    return
  }
  if (!longPressStart) return
  const touch = event.pointerType !== 'mouse'
  const threshold = touch ? DRAG_START_TOUCH : DRAG_START_MOUSE
  const dx = Math.abs(event.clientX - longPressStart.x)
  const dy = Math.abs(event.clientY - longPressStart.y)
  const moved = Math.max(dx, dy)
  const elapsed = performance.now() - (longPressStart.at || 0)
  if (moved < threshold && (!touch || elapsed < TOUCH_DRAG_HOLD)) return
  // 一有位移（或触屏按住满 120ms）立刻进入拖动；长按菜单会被收起。
  startNodeDrag(event, longPressStart)
}

function onGlobalPointerUp(event) {
  clearTouchDragTimer()
  if (tableDrag.value) {
    tableDrag.value = null
    cancelLongPress()
    return
  }
  if (dragState.value) {
    finishNodeDrag(event?.type === 'pointercancel')
    return
  }
  if (nodeTap && event?.pointerId === nodeTap.pointerId) {
    const moved =
      Math.abs(event.clientX - nodeTap.x) > 8 || Math.abs(event.clientY - nodeTap.y) > 8
    if (!moved && event?.type !== 'pointercancel' && performance.now() - nodeTap.at < 500) {
      if (nodeTap.wasSelected && !state.editingId) startRename(nodeTap.node)
      else scheduleTapCenter(nodeTap.node)
    }
    nodeTap = null
  }
  cancelLongPress()
}

function copyNode() {
  if (menu.nodeId) copySubtree(menu.nodeId)
  closeNodeMenu()
}

function cutNode() {
  if (menu.nodeId) cutSubtree(menu.nodeId)
  closeNodeMenu()
}

function pasteNode() {
  if (menu.nodeId) pasteSubtree(menu.nodeId)
  closeNodeMenu()
}

function deleteNode() {
  if (menu.nodeId) removeNode(menu.nodeId)
  closeNodeMenu()
}

function startRelation() {
  if (!menu.nodeId) return
  const hit = findNode(menu.nodeId)
  relationFrom.value = { id: menu.nodeId, text: hit?.node?.text || '' }
  closeNodeMenu()
}

function cancelRelation() {
  relationFrom.value = null
}

const menuHit = computed(() => (menu.nodeId ? findNode(menu.nodeId) : null))

function onBackgroundPointerDown(event) {
  if (event.pointerType === 'mouse' && event.button !== 0) return
  cancelPendingRename()
  const editing = !!state.editingId || !!cellEdit.value
  // 编辑态下先不退出：拖动视图保持编辑，只有空白处点击（未拖动）才退出。
  backgroundTap = editing
    ? { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
    : null
  suppressEditorBlur = editing
  clearTapCenter()
  closeNodeMenu()
  selectedRelation.value = null
  if (!editing) select(null)

  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  svg.value?.setPointerCapture?.(event.pointerId)

  if (pointers.size === 1) {
    panState = { x0: event.clientX, y0: event.clientY, vx: view.x, vy: view.y }
    pinchState = null
    isPanning.value = false
  } else if (pointers.size === 2) {
    startPinch()
  }
}

function pinchMetrics() {
  const [a, b] = [...pointers.values()]
  const rect = svg.value.getBoundingClientRect()
  return {
    mx: (a.x + b.x) / 2 - rect.left,
    my: (a.y + b.y) / 2 - rect.top,
    dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
  }
}

function startPinch() {
  const metrics = pinchMetrics()
  pinchState = {
    dist: metrics.dist,
    mx: metrics.mx,
    my: metrics.my,
    k: view.k,
    x: view.x,
    y: view.y,
  }
  panState = null
  cancelViewAnimation()
}

function onPointerMove(event) {
  if (!pointers.has(event.pointerId)) return
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })

  if (pointers.size >= 2 && pinchState) {
    const metrics = pinchMetrics()
    const nextK = clamp((pinchState.k * metrics.dist) / pinchState.dist, MIN_K, MAX_K)
    const ratio = nextK / pinchState.k
    view.k = nextK
    view.x = metrics.mx - (pinchState.mx - pinchState.x) * ratio
    view.y = metrics.my - (pinchState.my - pinchState.y) * ratio
    return
  }

  if (panState && pointers.size === 1) {
    const dx = event.clientX - panState.x0
    const dy = event.clientY - panState.y0
    const threshold = event.pointerType === 'touch' ? 6 : 2
    if (Math.abs(dx) + Math.abs(dy) > threshold) {
      isPanning.value = true
      cancelViewAnimation()
    }
    view.x = panState.vx + dx
    view.y = panState.vy + dy
  }
}

function resetPanFromRemaining() {
  const points = [...pointers.values()]
  if (points.length === 1) {
    panState = { x0: points[0].x, y0: points[0].y, vx: view.x, vy: view.y }
  } else {
    panState = null
  }
}

function onPointerUp(event) {
  const pendingTap = backgroundTap
  if (pendingTap && event.pointerId === pendingTap.pointerId) {
    const moved =
      isPanning.value ||
      !!pinchState ||
      Math.hypot(event.clientX - pendingTap.x, event.clientY - pendingTap.y) > 3
    const isTap = !moved && event.type !== 'pointercancel'
    backgroundTap = null
    if (isTap) {
      suppressEditorBlur = false
      if (cellEdit.value) commitCellEdit()
      if (state.editingId) commitEdit()
      select(null)
    } else {
      const focusTarget = cellInputRef.value || editorRef.value
      // 拖动结束后恢复编辑焦点，等 blur 事件过去再解除保护。
      nextTick(() => {
        focusTarget?.focus()
        suppressEditorBlur = false
      })
    }
  }

  pointers.delete(event.pointerId)
  try {
    svg.value?.releasePointerCapture?.(event.pointerId)
  } catch {
    /* ignore */
  }
  if (pointers.size < 2) pinchState = null
  resetPanFromRemaining()
  if (pointers.size === 0) {
    isPanning.value = false
    panState = null
  }
}

function onWheel(event) {
  const rect = svg.value.getBoundingClientRect()
  const px = event.clientX - rect.left
  const py = event.clientY - rect.top
  const factor = Math.exp(-event.deltaY * 0.0016)
  applyZoomAt(px, py, factor)
}

function applyZoomAt(px, py, factor) {
  cancelViewAnimation()
  const nextK = clamp(view.k * factor, MIN_K, MAX_K)
  const ratio = nextK / view.k
  view.x = px - (px - view.x) * ratio
  view.y = py - (py - view.y) * ratio
  view.k = nextK
}

function zoomIn() {
  if (!wrap.value) return
  applyZoomAt(wrap.value.clientWidth / 2, wrap.value.clientHeight / 2, 1.22)
}

function zoomOut() {
  if (!wrap.value) return
  applyZoomAt(wrap.value.clientWidth / 2, wrap.value.clientHeight / 2, 1 / 1.22)
}

function fitView() {
  const el = wrap.value
  if (!el) return
  cancelViewAnimation()
  const { minX, minY, maxX, maxY } = layout.value.bounds
  const padding = 72
  const width = maxX - minX || 1
  const height = maxY - minY || 1
  const k = clamp(
    Math.min((el.clientWidth - padding * 2) / width, (el.clientHeight - padding * 2) / height),
    MIN_K,
    1.35
  )
  view.k = k
  view.x = el.clientWidth / 2 - ((minX + maxX) / 2) * k
  view.y = el.clientHeight / 2 - ((minY + maxY) / 2) * k
}

function onToggle(event, node) {
  event.stopPropagation()
  cancelPendingRename()
  select(node.id)
  toggleCollapse(node.id)
}

function cancelPendingRename() {
  renameToken += 1
  renamePendingId = null
}

async function startRename(node) {
  if (!node) return
  const id = node.id
  if (state.editingId === id || renamePendingId === id) return
  if (state.editingId) commitEdit()
  clearTapCenter()
  if (cellEdit.value) commitCellEdit()
  renamePendingId = id
  const token = ++renameToken
  await nextTick()
  const record = layout.value.byId.get(id) || node
  await focusNode(record)
  if (token !== renameToken || state.selectedId !== id || !nodeIsCentered(record)) return
  renamePendingId = null
  beginEdit(id)
}

function syncEditorHtml() {
  const el = editorRef.value
  if (!el) {
    draftHtml.value = ''
    return
  }
  const clone = el.cloneNode(true)
  // 提交时把行内媒体还原成占位标记，让媒体位置随富文本一起保存。
  clone.querySelectorAll(INLINE_MEDIA_SELECTOR).forEach((item) => {
    const marker = clone.ownerDocument.createElement('span')
    marker.setAttribute('data-inline-media', item.getAttribute('data-inline-media') || '')
    marker.setAttribute('contenteditable', 'false')
    item.replaceWith(marker)
  })
  draftHtml.value = clone.innerHTML.replace(/\u200b/g, '')
}

function commitEdit() {
  if (!state.editingId) return
  syncEditorHtml()
  setRich(state.editingId, draftHtml.value)
}

function onEditorBlur() {
  if (suppressEditorBlur) return
  commitEdit()
}

function onCellBlur() {
  if (suppressEditorBlur) return
  commitCellEdit()
}

function cancelEditing() {
  cancelEdit()
}

function onEditorInput(event) {
  draftHtml.value = event.target.innerHTML
  captureEditorSelection()
  measureEditorBox()
}

function measureEditorBox() {
  const el = editorRef.value
  if (!el) {
    editorBox.value = { w: 0, h: 0 }
    return
  }
  editorBox.value = {
    w: Math.max(el.offsetWidth, el.scrollWidth),
    h: Math.max(el.offsetHeight, el.scrollHeight),
  }
}

function captureEditorSelection() {
  const id = state.editingId
  const el = editorRef.value
  if (!id || !el) return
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

function onEditorKeyDown(event) {
  if (event.isComposing || event.keyCode === 229) return
  const nodeId = state.editingId
  if (nodeId && (event.key === 'Backspace' || event.key === 'Delete')) {
    const el = event.currentTarget
    const media =
      event.key === 'Backspace' ? inlineMediaBefore(el) : inlineMediaAfter(el)
    if (media) {
      event.preventDefault()
      removeAdjacentInlineMedia(media, nodeId)
      return
    }
    const node = findNode(nodeId)?.node
    // 文字为空但仍有媒体时，退格/删除先删媒体，避免误删整个节点。
    if (node && (node.image || node.table) && !editorPlainText(el).trim()) {
      event.preventDefault()
      deleteInlineMediaFallback(nodeId)
      return
    }
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    commitEdit()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    cancelEditing()
  }
}

function applyFormat({ type, value }) {
  const node = getSelected()
  if (!node) return

  if (type === 'align') {
    if (cellEdit.value) {
      setTableCellAlign(cellEdit.value.row, cellEdit.value.col, value, cellEdit.value.nodeId)
    } else {
      updateNodeStyle({ align: value })
    }
    return
  }
  if (type === 'size') {
    updateNodeStyle({ fontSize: value })
    return
  }

  const el = editorRef.value
  const selection = window.getSelection()
  const hasSelection =
    !!state.editingId &&
    !!el &&
    !!selection &&
    selection.rangeCount > 0 &&
    !selection.isCollapsed &&
    el.contains(selection.anchorNode)

  if (hasSelection) {
    if (type === 'bg') {
      updateNodeStyle({ bg: value })
      return
    }
    if (type === 'bold') document.execCommand('bold')
    else if (type === 'italic') document.execCommand('italic')
    else if (type === 'underline') document.execCommand('underline')
    else if (type === 'color') {
      document.execCommand('styleWithCSS', false, true)
      document.execCommand('foreColor', false, value)
    }
    syncEditorHtml()
    el.focus()
    return
  }

  if (type === 'bold') updateNodeStyle({ bold: !selectedNode.value?.bold })
  else if (type === 'italic') updateNodeStyle({ italic: !selectedNode.value?.italic })
  else if (type === 'underline') updateNodeStyle({ underline: !selectedNode.value?.underline })
  else if (type === 'color') updateNodeStyle({ color: value })
  else if (type === 'bg') updateNodeStyle({ bg: value })
}

function onKeyDown(event) {
  const active = document.activeElement
  const tag = active?.tagName
  if (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    active?.isContentEditable
  ) {
    return
  }

  const mod = event.ctrlKey || event.metaKey
  if (mod && event.key.toLowerCase() === 'z') {
    event.preventDefault()
    if (event.shiftKey) redo()
    else undo()
    return
  }
  if (mod && event.key.toLowerCase() === 'y') {
    event.preventDefault()
    redo()
    return
  }
  if (mod) return

  if (event.key === 'Tab') {
    event.preventDefault()
    addChild()
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    addSibling()
    return
  }
  if (event.key === 'Delete' || event.key === 'Backspace') {
    const hit = findNode(state.selectedId)
    const node = hit?.node
    const blank = !String(node?.text || '').trim()
    // 文字为空但有媒体时，优先删除媒体而不是整个节点。
    if (node && blank && (node.image || node.table)) {
      event.preventDefault()
      deleteNodeMediaOnce(node.id)
      return
    }
    if (hit?.parent) {
      event.preventDefault()
      removeNode()
    }
    return
  }
  if (event.key === 'F2') {
    event.preventDefault()
    beginEdit()
    return
  }
  if (event.key === 'Escape') {
    cancelEdit()
  }
}

watch(
  () => state.editingId,
  async (id) => {
    if (!id) {
      draftHtml.value = ''
      editorBox.value = { w: 0, h: 0 }
      return
    }
    const node = findNode(id)?.node
    if (!node) return
    const record = layout.value.byId.get(id)
    draftHtml.value = buildEditorHtml(node, record)
    await nextTick()
    const el = editorRef.value
    if (!el) return
    if (record) await focusNode(record)
    if (state.editingId !== id) return
    el.innerHTML = draftHtml.value
    el.focus()
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    requestAnimationFrame(measureEditorBox)
  }
)

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('selectionchange', captureEditorSelection)
  window.addEventListener('orientationchange', handleResizeFit)
  window.addEventListener('pointermove', onGlobalPointerMove)
  window.addEventListener('pointerup', onGlobalPointerUp)
  window.addEventListener('pointercancel', onGlobalPointerUp)
  requestAnimationFrame(() => fitView())
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('selectionchange', captureEditorSelection)
  window.removeEventListener('orientationchange', handleResizeFit)
  window.removeEventListener('pointermove', onGlobalPointerMove)
  window.removeEventListener('pointerup', onGlobalPointerUp)
  window.removeEventListener('pointercancel', onGlobalPointerUp)
  cancelLongPress()
  cancelViewAnimation()
  stopAutoScroll()
  clearTouchDragTimer()
  if (flyTimer) clearTimeout(flyTimer)
  clearTimeout(relationRouteTimer)
  document.body.classList.remove('node-dragging')
})

function handleResizeFit() {
  setTimeout(() => fitView(), 120)
}

defineExpose({ fitView, zoomIn, zoomOut })
</script>

<template>
  <div ref="wrap" class="canvas-wrap">
    <svg
      ref="svg"
      class="mind-svg"
      :class="{ panning: isPanning, dragging: !!dragState && !dragState.flying }"
      @pointerdown="onBackgroundPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @wheel.prevent="onWheel"
      @contextmenu.prevent
    >
      <defs>
        <pattern id="dotPattern" width="22" height="22" patternUnits="userSpaceOnUse">
          <circle cx="1.2" cy="1.2" r="1.2" fill="var(--line-strong)" />
        </pattern>
        <pattern id="gridPattern" width="24" height="24" patternUnits="userSpaceOnUse">
          <path d="M 24 0 L 0 0 0 24" fill="none" stroke="var(--line)" stroke-width="1" />
        </pattern>
        <filter id="nodeShadow" x="-40%" y="-80%" width="180%" height="260%">
          <feDropShadow dx="0" dy="2" stdDeviation="4" flood-color="#1F2A44" flood-opacity="0.1" />
        </filter>
        <filter id="rootShadow" x="-40%" y="-80%" width="180%" height="260%">
          <feDropShadow dx="0" dy="5" stdDeviation="8" flood-color="#1F2A44" flood-opacity="0.24" />
        </filter>
        <marker
          id="relationArrow"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M0 0L10 5L0 10Z" fill="var(--relation, #F59E0B)" />
        </marker>
      </defs>

      <rect class="canvas-bg" width="100%" height="100%" :fill="backgroundFill" />

      <g :transform="`translate(${view.x} ${view.y}) scale(${view.k})`">
        <path
          v-for="edge in layout.edges"
          :key="edge.id"
          class="edge-line"
          :d="edge.path"
          fill="none"
          :stroke="edgeColor(edge)"
          :stroke-width="edge.depth === 1 ? 2.6 : 1.7"
          stroke-linecap="round"
          opacity="0.85"
        />

        <path
          v-if="layout.spine"
          class="edge-line"
          :d="layout.spine"
          fill="none"
          stroke="var(--line-strong)"
          stroke-width="2.4"
          stroke-linecap="round"
          opacity="0.75"
        />

        <g v-for="relation in relationPaths" :key="relation.id">
          <path
            class="relation-hit"
            :d="relation.path"
            vector-effect="non-scaling-stroke"
            @pointerdown.stop="selectRelation($event, relation.id)"
          />
          <path
            :d="relation.path"
            class="relation-line"
            fill="none"
            stroke="var(--relation, #F59E0B)"
            :stroke-width="selectedRelation?.id === relation.id ? 2.8 : 1.8"
            stroke-dasharray="6 4"
            stroke-linecap="round"
            marker-end="url(#relationArrow)"
            :opacity="selectedRelation?.id === relation.id ? 1 : 0.9"
            pointer-events="none"
          />
        </g>

        <g
          v-for="node in layout.nodes"
          :key="node.id"
          class="node"
          :class="{
            selected: node.id === state.selectedId,
            collapsed: node.collapsed,
            'drag-origin': dragState?.id === node.id && !dragState.flying,
            'drag-blocked': dragState?.blocked?.has(node.id) && dragState.id !== node.id,
            'drag-flying': dragState?.flying && dragState.id === node.id,
          }"
          :transform="`translate(${node.x} ${node.y})`"
          @pointerdown.stop="onNodePointerDown($event, node)"
          @dblclick.stop="startRename(node)"
          @contextmenu.prevent.stop="onNodeContextMenu($event, node)"
        >
          <rect
            v-if="node.id === state.selectedId"
            :x="-cardW(node) / 2 - 4"
            :y="-cardH(node) / 2 - 4"
            :width="cardW(node) + 8"
            :height="cardH(node) + 8"
            :rx="node.depth === 0 ? 18 : 14"
            fill="none"
            :stroke="theme.primary"
            stroke-opacity="0.35"
            stroke-width="2"
          />

          <rect
            :x="-cardW(node) / 2"
            :y="-cardH(node) / 2"
            :width="cardW(node)"
            :height="cardH(node)"
            :rx="rectStyle(node).rx"
            :fill="rectStyle(node).fill"
            :stroke="rectStyle(node).stroke"
            :stroke-width="rectStyle(node).strokeWidth"
            :filter="rectStyle(node).filter"
          />

          <image
            v-if="node.image && state.editingId !== node.id"
            :href="node.image.src"
            :x="node.image.x"
            :y="node.image.y"
            :width="node.image.w"
            :height="node.image.h"
            preserveAspectRatio="xMidYMid meet"
          />

          <template v-for="(block, blockIndex) in node.textBlocks" :key="`tb-${blockIndex}`">
            <rect
              v-for="(item, itemIndex) in block.highlights"
              :key="`hl-${blockIndex}-${itemIndex}`"
              v-bind="highlightRect(node, block, item)"
              :fill="HIGHLIGHT_FILL"
              fill-opacity="0.78"
            />

            <text
              v-for="(line, lineIndex) in block.lines"
              :key="`line-${blockIndex}-${lineIndex}`"
              :opacity="state.editingId === node.id ? 0 : 1"
              :x="textX(node)"
              :y="block.textOffsetY + (lineIndex - (block.lines.length - 1) / 2) * node.lineHeight"
              :text-anchor="textAnchor(node)"
              dominant-baseline="central"
              :font-size="node.fontSize"
              :letter-spacing="node.letterSpacing"
              :fill="nodeTextColor(node)"
            >
              <tspan
                v-for="(segment, segmentIndex) in line.segments"
                :key="segmentIndex"
                :font-weight="segment.bold ? 700 : 500"
                :font-style="segment.italic ? 'italic' : 'normal'"
                :text-decoration="segment.underline ? 'underline' : 'none'"
                :fill="segment.hl && node.depth <= 1 ? 'var(--node-text)' : segmentColor(node, segment)"
              >
                {{ segment.text }}
              </tspan>
            </text>
          </template>

          <g v-if="node.table && state.editingId !== node.id" class="node-table">
            <rect
              :x="node.table.x"
              :y="node.table.y"
              :width="node.table.width"
              :height="node.table.height"
              rx="6"
              fill="var(--surface)"
              stroke="var(--line-strong)"
              stroke-width="1"
            />
            <template v-for="(row, rowIndex) in node.table.cells" :key="`tr-${rowIndex}`">
              <template v-for="(cell, colIndex) in row" :key="`tc-${rowIndex}-${colIndex}`">
                <rect
                  :x="tableCellX(node, colIndex)"
                  :y="tableCellY(node, rowIndex)"
                  :width="node.table.colWidths[colIndex]"
                  :height="node.table.rowHeights[rowIndex]"
                  fill="transparent"
                  stroke="var(--line)"
                  stroke-width="1"
                  @pointerdown.stop
                  @click.stop="openCellEdit(node, rowIndex, colIndex)"
                  @dblclick.stop.prevent="openCellEdit(node, rowIndex, colIndex)"
                />
                <text
                  v-for="(line, lineIndex) in cellLines(node, rowIndex, colIndex)"
                  :key="`tc-text-${rowIndex}-${colIndex}-${lineIndex}`"
                  :x="tableCellTextX(node, colIndex, cellAlignOf(node, rowIndex, colIndex))"
                  :y="
                    tableCellY(node, rowIndex) +
                    node.table.rowHeights[rowIndex] / 2 +
                    (lineIndex - (cellLines(node, rowIndex, colIndex).length - 1) / 2) * CELL_LINE_H
                  "
                  :text-anchor="
                    cellAlignOf(node, rowIndex, colIndex) === 'left'
                      ? 'start'
                      : cellAlignOf(node, rowIndex, colIndex) === 'right'
                        ? 'end'
                        : 'middle'
                  "
                  dominant-baseline="central"
                  font-size="11"
                  fill="var(--node-text)"
                  pointer-events="none"
                >
                  {{ line }}
                </text>
              </template>
            </template>
            <g v-if="node.id === state.selectedId">
              <rect
                v-for="index in Math.max(0, node.table.cols - 1)"
                :key="`col-split-${index}`"
                :x="tableCellX(node, index) - 4"
                :y="node.table.y"
                width="8"
                :height="node.table.height"
                fill="transparent"
                style="cursor: ew-resize"
                @pointerdown.stop.prevent="startTableResize($event, node, 'column', index - 1)"
              />
              <rect
                v-for="index in Math.max(0, node.table.rows - 1)"
                :key="`row-split-${index}`"
                :x="node.table.x"
                :y="tableCellY(node, index) - 4"
                :width="node.table.width"
                height="8"
                fill="transparent"
                style="cursor: ns-resize"
                @pointerdown.stop.prevent="startTableResize($event, node, 'row', index - 1)"
              />
              <rect
                :x="node.table.x + node.table.width - 4"
                :y="node.table.y"
                width="8"
                :height="node.table.height"
                fill="transparent"
                style="cursor: ew-resize"
                @pointerdown.stop.prevent="startTableResize($event, node, 'right')"
              />
              <rect
                :x="node.table.x"
                :y="node.table.y + node.table.height - 4"
                :width="node.table.width"
                height="8"
                fill="transparent"
                style="cursor: ns-resize"
                @pointerdown.stop.prevent="startTableResize($event, node, 'bottom')"
              />
            </g>
          </g>

          <g
            v-if="node.link"
            class="node-link"
            :transform="`translate(${node.w / 2 - 11} ${-node.h / 2 + 11})`"
          >
            <circle r="7" fill="var(--node-fill)" stroke="var(--node-border)" />
            <path
              d="M-2.4 1.4l2.6-2.6M-1.4 -0.6a1.9 1.9 0 0 1 2.7 0M1.4 1.4a1.9 1.9 0 0 1-2.7 0"
              fill="none"
              :stroke="node.depth === 0 ? 'var(--primary)' : branchColor(node) || 'var(--node-text)'"
              stroke-width="1"
              stroke-linecap="round"
            />
          </g>

          <g
            v-if="node.childCount"
            class="toggle"
            :transform="`translate(${toggleSide(node) * (node.w / 2 + 14)} 0)`"
            @pointerdown.stop
            @click.stop="onToggle($event, node)"
          >
            <circle r="14" fill="transparent" />
            <circle
              r="9.5"
              fill="var(--node-fill)"
              :stroke="node.depth === 0 ? 'var(--primary)' : branchColor(node)"
              stroke-width="1.4"
            />
            <text
              y="0.5"
              text-anchor="middle"
              dominant-baseline="central"
              font-size="11"
              font-weight="700"
              :fill="node.depth === 0 ? 'var(--primary)' : branchColor(node)"
            >
              {{ node.collapsed ? '+' : '−' }}
            </text>
          </g>
        </g>

        <g
          v-if="dragState && !dragState.flying"
          class="drop-feedback"
          pointer-events="none"
        >
          <rect
            :x="dragState.origin.x - dragState.origin.w / 2"
            :y="dragState.origin.y - dragState.origin.h / 2"
            :width="dragState.origin.w"
            :height="dragState.origin.h"
            :rx="dragState.node.depth === 0 ? 16 : 11"
            class="drag-origin-box"
          />
          <template v-if="dragState.hover">
            <rect
              :x="dragState.hover.geo.x - dragState.hover.geo.w / 2 - 4"
              :y="dragState.hover.geo.y - dragState.hover.geo.h / 2 - 4"
              :width="dragState.hover.geo.w + 8"
              :height="dragState.hover.geo.h + 8"
              :rx="dragState.node.depth === 0 ? 18 : 14"
              class="drop-target-box"
              :class="{ strong: dragState.hover.kind === 'child' }"
            />
            <g
              v-if="dragState.hover.kind !== 'child'"
              :transform="`translate(${dragState.hover.anchor.x} ${dragState.hover.anchor.y})`"
            >
              <rect x="-13" y="-2" width="26" height="4" rx="2" class="drop-insert-bar" />
            </g>
            <g
              v-if="dragState.hover.snapped"
              :transform="`translate(${dragState.hover.anchor.x} ${dragState.hover.anchor.y})`"
            >
              <rect x="-22" y="-11" width="44" height="22" rx="11" class="drop-snap-box" />
            </g>
          </template>
        </g>

        <g
          v-if="dragState"
          class="drag-ghost"
          :class="{
            flying: dragState.flying,
            snapped: !!dragState.hover?.snapped && !dragState.flying,
          }"
          :style="dragGhostStyle"
          pointer-events="none"
        >
          <g class="ghost-body">
          <rect
            :x="-dragState.node.w / 2 - 5"
            :y="-dragState.node.h / 2 - 5"
            :width="dragState.node.w + 10"
            :height="dragState.node.h + 10"
            :rx="dragState.node.depth === 0 ? 18 : 14"
            fill="none"
            stroke="var(--primary)"
            stroke-width="2"
            stroke-dasharray="7 5"
            opacity="0.85"
          />
          <rect
            :x="-dragState.node.w / 2"
            :y="-dragState.node.h / 2"
            :width="dragState.node.w"
            :height="dragState.node.h"
            :rx="dragState.node.depth === 0 ? 16 : 11"
            :fill="
              dragState.node.depth === 0
                ? 'var(--primary)'
                : dragState.node.depth === 1
                  ? branchColor(dragState.node)
                  : 'var(--node-fill)'
            "
            :stroke="
              dragState.node.depth === 0
                ? 'var(--primary)'
                : branchColor(dragState.node) || 'var(--node-border)'
            "
            stroke-width="1.8"
            opacity="0.95"
            filter="url(#nodeShadow)"
          />
          <text
            text-anchor="middle"
            dominant-baseline="central"
            :font-size="dragState.node.fontSize"
            :fill="dragState.node.depth <= 1 ? '#FFFFFF' : 'var(--node-text)'"
          >
            {{ dragState.node.text }}
          </text>
          </g>
        </g>
      </g>
    </svg>

    <FormatBar v-if="selectedNode" :node="selectedNode" :align="activeCellAlign()" @apply="applyFormat" />

    <div v-if="relationFrom" class="relation-hint">
      <span>选择目标节点以创建关联线</span>
      <button @click="cancelRelation">取消</button>
    </div>

    <div
      v-if="relationActionsVisible"
      class="relation-actions"
      :style="{ left: `${selectedRelation.x}px`, top: `${selectedRelation.y}px` }"
      @pointerdown.stop
    >
      <button @click="deleteSelectedRelation">删除关联线</button>
    </div>

    <div v-if="editingNode" class="node-editor" :style="editorStyle">
      <div
        ref="editorRef"
        class="node-editor-content"
        contenteditable="true"
        spellcheck="false"
        @input="onEditorInput"
        @keydown="onEditorKeyDown"
        @keyup="captureEditorSelection"
        @pointerdown="onEditorPointerDown"
        @pointerup="captureEditorSelection"
        @blur="onEditorBlur"
      ></div>
    </div>

    <div v-if="cellEditorStyle" class="cell-editor" :style="cellEditorStyle">
      <textarea
        ref="cellInputRef"
        v-model="cellText"
        class="cell-editor-input"
        spellcheck="false"
        @keydown="onCellKeyDown"
        @blur="onCellBlur"
      ></textarea>
    </div>

    <div v-if="menu.visible" class="node-menu-mask" @pointerdown.prevent="closeNodeMenu"></div>
    <div
      v-if="menu.visible"
      class="node-menu"
      :style="{ left: `${menu.x}px`, top: `${menu.y}px` }"
      @pointerdown.stop
    >
      <button class="node-menu-item" @click="copyNode">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <rect x="8.5" y="8.5" width="11" height="11" rx="2.5" />
          <path d="M15.5 5.5H7A2.5 2.5 0 0 0 4.5 8v8.5" />
        </svg>
        复制
      </button>
      <button class="node-menu-item" :disabled="!menuHit?.parent" @click="cutNode">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="6.5" cy="18" r="2.6" />
          <circle cx="17.5" cy="18" r="2.6" />
          <path d="M8.4 16.2L18 3.5M15.6 16.2L6 3.5" />
        </svg>
        剪切
      </button>
      <button class="node-menu-item" :disabled="!hasClipboard()" @click="pasteNode">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <rect x="5" y="4.5" width="14" height="16" rx="2.5" />
          <path d="M9 4.5V3h6v1.5M9 10h6M9 14h6M9 18h4" />
        </svg>
        粘贴
      </button>
      <button class="node-menu-item" @click="startRelation">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="6" cy="18" r="2.3" />
          <circle cx="18" cy="6" r="2.3" />
          <path d="M7.6 16.4c2.4-2.4 6.4-2.4 8.8-8.8" />
        </svg>
        关联线
      </button>
      <div class="node-menu-sep"></div>
      <button class="node-menu-item danger" :disabled="!menuHit?.parent" @click="deleteNode">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 7h16M9.5 7V5h5v2M18 7l-.9 12.5h-10L6 7" />
          <path d="M10 10.5v6M14 10.5v6" />
        </svg>
        删除
      </button>
    </div>
  </div>
</template>
