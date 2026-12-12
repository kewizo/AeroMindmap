<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  computeLayout,
  measureRenderedWidth,
  NODE_PAD_X,
  NODE_PAD_Y,
  relationRoutes,
} from '../model/layout'
import { htmlHasFormatting, parseRich, richToPlain } from '../model/rich'
import FormatBar from './FormatBar.vue'
import NodeEditorOverlay from './NodeEditorOverlay.vue'
import { editorActions, editorState } from '../editor/bridge'
import { t } from '../i18n'
import {
  addChild,
  addRelation,
  addSibling,
  beginEdit,
  cancelEdit,
  commitNodeEditorContent,
  consumeFreshEdit,
  cancelNodeEditorEdit,
  setNodeStyleLive,
  historyFocus,
  setNodeEditorLive,
  copySubtree,
  cutSubtree,
  editorSelection,
  findNode,
  getSelected,
  hasClipboard,
  moveNodeTo,
  pasteSubtree,
  recordHistory,
  removeNode,
  removeNodeImage,
  removeNodeTable,
  removeRelation,
  select,
  setNodeParagraphs,
  setNodeParagraphsLive,
  setNodeAlignAll,
  setParagraphAlign,
  setReadOnly,
  setTableCell,
  setTableCellAlign,
  settings,
  state,
  THEMES,
  toggleCollapse,
  undo,
  redo,
  updateNodeStyle,
  updateNodeTableLive,
  updateRelationStyle,
} from '../store/mindmap'

const wrap = ref(null)
// 用于长行自动换行的可视宽度；随窗口/旋转更新以触发布局重算。
const viewportWidth = ref(typeof window === 'undefined' ? 390 : window.innerWidth || 390)

function syncViewportWidth() {
  if (typeof window === 'undefined') return
  const next = window.innerWidth || 390
  if (next !== viewportWidth.value) viewportWidth.value = next
}
const svg = ref(null)
const sceneRef = ref(null)
const editorRef = ref(null)
const nodeEditorRef = ref(null)
// 编辑浮层 DOM：键盘弹出后按它的实际位置决定画布需要上移多少。
const editorEl = ref(null)
// 键盘避让位移（CSS 像素）：直接平移画布视图，让节点与卡片一起进入可视区。
let keyboardShift = 0
let editorLiftRaf = 0
// 键盘收起时的布局视口高度基准；用于判断 adjustResize 型键盘（APK）是否弹出。
let layoutViewportBaseline = 0
// 编辑态下按编辑器实际内容撑开节点卡片；只在用户输入后才启用，避免刚进入编辑时尺寸跳动。
const editorBox = ref({ w: 0, h: 0 })
const editorAutoGrow = ref(false)
const editorEmpty = ref(false)
const editorPlaceholder = ref('')
let freshEditActive = false
let freshFallbackParagraphs = null
let editorBaseSnapshot = ''
// 当前装载进 Tiptap 浮层的节点；用于切换节点时可靠收尾上一次编辑会话。
let editorNodeId = null
let editorPendingStyle = null
// 编辑浮层里光标所在段落，用于让格式栏的对齐按钮作用于当前段。
const activeEditorLine = ref(0)
const INLINE_MEDIA_SELECTOR = '[data-inline-media]'
const HIGHLIGHT_FILL = '#FDE047'

const view = reactive({ x: 0, y: 0, k: 1 })
// 手势期间直接改写外层 <g> 的 transform，避免每帧触发整棵节点树的 Vue 重渲染。
// 刻意不用响应式标记，避免标记变化本身又触发一次整树渲染把临时 transform 覆盖掉。
let viewTransient = false
let transientView = null
let transientCommitTimer = 0
const isPanning = ref(false)

const MIN_K = 0.25
const MAX_K = 2.6
const pointers = new Map()
let panState = null
let pinchState = null
let viewAnimation = 0
let viewAnimationDone = null
// 双指手势的统一起点快照：进入捏合时用来还原被首指误选中的节点。
let gestureSelection = null
let pinched = false
let tapCenterTimer = null
let lastTap = { id: null, at: 0 }
let nodeTap = null
let nodeLongPressTimer = null
let longPressConsumed = false
let suppressBackgroundDblClickUntil = 0
let backgroundTap = null
let suppressEditorBlur = false
// 点击格式工具栏时短暂抑制失焦提交，避免工具栏交互被当成“退出编辑”。
let toolbarInteracting = false
let toolbarBlurTimer = 0
let renamePendingId = null
let renameToken = 0
const dragState = ref(null)
// 导图节点旁「−」只在本画布隐藏子级，不写入 node.collapsed，避免同步影响大纲。
const mapHidden = reactive(new Set())

const menu = reactive({ visible: false, x: 0, y: 0, nodeId: null })

const theme = computed(() => THEMES.find((item) => item.name === settings.theme) || THEMES[0])
const docSettings = computed(() => state.doc?.settings || {})

const layout = computed(() =>
  computeLayout(state.doc.root, {
    mode: docSettings.value.layout || 'both',
    edge: docSettings.value.edge || 'curve',
    colorMode: docSettings.value.colorMode || 'color',
    hGap: docSettings.value.hGap || 0,
    vGap: docSettings.value.vGap || 0,
    primary: theme.value.primary,
    palette: theme.value.palette,
    collapsedIds: mapHidden,
    wrapLines: settings.wrapLines !== false,
    // 按画布可视宽度决定单行上限，导图整体不会被长文本撑得无限宽。
    maxLineWidth: Math.max(
      220,
      Math.min(560, Math.round(viewportWidth.value * 0.8))
    ),
  })
)

const selectedNode = computed(() => layout.value.byId.get(state.selectedId) || null)
const editingNode = computed(() =>
  state.editingId ? layout.value.byId.get(state.editingId) || null : null
)

// 格式栏对齐状态优先读取 ProseMirror 真实光标段落状态。
const formatBarAlign = computed(() => {
  if (activeCellAlign()) return activeCellAlign()
  if (state.editingId && editorState.active) return editorState.align || ''
  if (state.editingId && editingNode.value) {
    const paragraph = editingNode.value.paragraphs?.[activeEditorLine.value]
    return normalizeAlign(paragraph?.align, editingNode.value.align)
  }
  return selectedNode.value?.align || ''
})

const editingHighlightRanges = computed(
  () => findNode(state.editingId)?.node?.style?.highlightRanges || []
)

const editingNodeStyle = computed(() => {
  const node = editingNode.value
  if (!node) return {}
  return {
    bold: node.bold,
    italic: node.italic,
    underline: node.underline,
    color: node.textColor,
    align: node.align,
    fontSize: node.fontSize,
  }
})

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
      if (!path || /NaN|Infinity/.test(path)) return null
      return {
        id: relation.id,
        path,
        color: relation.style?.color || '',
        dash: !!relation.style?.dashed,
        width: Number(relation.style?.width) || 0,
      }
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
    (state.doc?.relations || [])
      .map((relation) => `${relation.id}:${relation.from}>${relation.to}:${JSON.stringify(relation.style || {})}`)
      .join('|'),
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

const RELATION_COLORS = ['#F59E0B', '#2563EB', '#16A34A', '#DC2626', '#7C3AED', '#64748B']

const selectedRelationData = computed(() => {
  const id = selectedRelation.value?.id
  return id ? state.doc?.relations?.find((item) => item.id === id) || null : null
})

function setRelationColor(color) {
  if (!selectedRelation.value) return
  updateRelationStyle(selectedRelation.value.id, { color })
}

function toggleRelationDash() {
  if (!selectedRelation.value) return
  updateRelationStyle(selectedRelation.value.id, {
    dashed: !selectedRelationData.value?.style?.dashed,
  })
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

const CELL_TEXT_FONT = 11
const cellRichCache = new Map()

function cellLines(node, row, col) {
  const table = node.table
  const width = table.colWidths[col] || 84
  const height = table.rowHeights[row] || 30
  const plain = String(table.cells?.[row]?.[col] ?? '')
  const html = table.cellHtml?.[row]?.[col] || ''
  const key = `${width}|${height}|${html}|${plain}`
  const cached = cellRichCache.get(key)
  if (cached) return cached
  const maxLines = Math.max(1, Math.floor((height - 4) / CELL_LINE_H))
  const maxWidth = Math.max(1, width - 8)
  const runs = html
    ? parseRich(html)
    : plain
      ? [
          {
            text: plain,
            bold: false,
            italic: false,
            underline: false,
            color: '',
            fontSize: '',
            highlight: false,
          },
        ]
      : []
  const lines = []
  let current = { segments: [], width: 0 }
  const pushLine = () => {
    lines.push(current)
    current = { segments: [], width: 0 }
  }
  for (const run of runs) {
    const size = Number.parseFloat(run.fontSize) || CELL_TEXT_FONT
    const charWidth = Math.max(2, size * 0.62)
    for (const ch of Array.from(run.text || '')) {
      if (ch === '\n') {
        pushLine()
        continue
      }
      if (current.width > 0 && current.width + charWidth > maxWidth) pushLine()
      const last = current.segments[current.segments.length - 1]
      if (
        last &&
        last.bold === !!run.bold &&
        last.italic === !!run.italic &&
        last.underline === !!run.underline &&
        last.color === (run.color || '') &&
        last.fontSize === size &&
        last.highlight === !!run.highlight
      ) {
        last.text += ch
        last.width += charWidth
      } else {
        current.segments.push({
          text: ch,
          bold: !!run.bold,
          italic: !!run.italic,
          underline: !!run.underline,
          color: run.color || '',
          fontSize: size,
          highlight: !!run.highlight,
          x: current.width,
          width: charWidth,
        })
      }
      current.width += charWidth
    }
  }
  if (current.width > 0 || !lines.length) pushLine()
  let result = lines
  if (result.length > maxLines) {
    result = result.slice(0, maxLines)
    const last = result[result.length - 1]
    if (last) {
      last.segments.push({
        text: '…',
        bold: false,
        italic: false,
        underline: false,
        color: '',
        fontSize: CELL_TEXT_FONT,
        highlight: false,
        x: last.width,
        width: CELL_TEXT_FONT * 0.62,
      })
      last.width += CELL_TEXT_FONT * 0.62
    }
  }
  if (!result.length) result = [{ segments: [], width: 0 }]
  result.forEach((line) => {
    line.textWidth = cellLineTextWidth(line)
  })
  cellRichCache.set(key, result)
  if (cellRichCache.size > 400) cellRichCache.clear()
  return result
}

function cellLineTextWidth(line) {
  let total = 0
  for (const segment of line.segments) {
    total += measureRenderedWidth(
      segment.text,
      segment.fontSize || CELL_TEXT_FONT,
      segment.bold ? 700 : 500,
      0
    )
  }
  return total
}

function cellLineX(node, col, align, line) {
  const width = node.table.colWidths[col] || 84
  const left = tableCellX(node, col) + 6
  // 用真实文本宽度而不是字宽估算，退出编辑后单元格内也能正确居中/右对齐。
  const textWidth = line.textWidth ?? cellLineTextWidth(line)
  if (align === 'left') return left
  if (align === 'right') return left + width - 12 - textWidth
  return tableCellX(node, col) + width / 2 - textWidth / 2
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
  if (state.readOnly || !node?.table) return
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

function normalizeAlign(value, fallback = 'center') {
  if (value === 'left' || value === 'right' || value === 'center') return value
  return fallback === 'left' || fallback === 'right' ? fallback : 'center'
}

/**
 * 编辑态按 Word 段落模型渲染：每段一个块并独立设置 text-align。
 */
function buildEditorHtml(node, record) {
  const fallbackAlign = normalizeAlign(node?.style?.align)
  const paragraphs =
    Array.isArray(node.paragraphs) && node.paragraphs.length
      ? node.paragraphs
      : [{ text: node.text || '', align: fallbackAlign, html: '' }]
  const blocks = paragraphs.map((paragraph, index) => {
    const html = paragraph.html || escapeHtml(paragraph.text || '')
    return `<div class="node-editor-paragraph" data-index="${index}" style="text-align:${normalizeAlign(
      paragraph.align,
      fallbackAlign
    )}">${html || '<br>'}</div>`
  })
  const imageHtml = record?.image ? inlineImageHtml(node.id, record.image) : ''
  const tableHtml = record?.table ? inlineTableHtml(node.id, record.table) : ''
  const compact = (docSettings.value.layout || 'both') === 'bubble'
  const media = []
  if (imageHtml) media.push(`<div class="node-editor-media">${imageHtml}</div>`)
  if (tableHtml) media.push(`<div class="node-editor-media">${tableHtml}</div>`)
  const body = compact
    ? `${blocks.join('')}${media.join('')}`
    : `${imageHtml ? media[0] : ''}${blocks.join('')}${tableHtml ? media[media.length - 1] : ''}`
  return body
}

// 把一个块内的换行拆成多段，用于提交时同步段落模型。
function splitEditorFragment(parent) {
  const lines = ['']
  const append = (html) => {
    lines[lines.length - 1] += html
  }
  const newline = () => lines.push('')
  for (const child of [...parent.childNodes]) {
    if (child.nodeType === 3) {
      append(escapeHtml(child.nodeValue))
      continue
    }
    if (child.nodeType !== 1) continue
    const tag = child.tagName.toUpperCase()
    if (tag === 'BR') {
      newline()
      continue
    }
    if (tag === 'DIV' || tag === 'P') {
      if (lines[lines.length - 1]) newline()
      splitEditorFragment(child).forEach((html, index) => {
        if (index) newline()
        append(html)
      })
      continue
    }
    const inner = splitEditorFragment(child)
    const attrs = [...child.attributes]
      .map((attr) => ` ${attr.name}="${escapeAttr(attr.value)}"`)
      .join('')
    const open = `<${child.tagName.toLowerCase()}${attrs}>`
    const close = `</${child.tagName.toLowerCase()}>`
    inner.forEach((html, index) => {
      if (index) newline()
      if (html) append(`${open}${html}${close}`)
    })
  }
  return lines
}

function splitEditorHtml(html) {
  const holder = document.createElement('div')
  holder.innerHTML = String(html ?? '')
  return splitEditorFragment(holder)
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
  if (state.readOnly) return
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
    // 拖拽开始时的整篇快照：整个拖拽只落一条撤销记录。
    base: JSON.stringify(state.doc),
    recorded: false,
  }
}

/** 拖拽中实时改表格尺寸；首次真正变化时才记撤销点，避免每帧一条历史。 */
function applyTableResize(patch) {
  const drag = tableDrag.value
  if (!drag) return
  const table = findNode(drag.id)?.node?.table
  if (!table) return
  const changed = Object.keys(patch).some(
    (key) => JSON.stringify(table[key]) !== JSON.stringify(patch[key])
  )
  if (!changed) return
  if (!drag.recorded) {
    recordHistory(drag.base, drag.id)
    drag.recorded = true
  }
  updateNodeTableLive(patch, drag.id)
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
    applyTableResize({ colWidths: widths })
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
    applyTableResize({ rowHeights: heights })
  } else if (drag.edge === 'right') {
    const index = drag.colWidths.length - 1
    if (index < 0) return
    const widths = [...drag.colWidths]
    widths[index] = Math.max(36, Math.min(320, Math.round(drag.colWidths[index] + dx / scale)))
    applyTableResize({ colWidths: widths })
  } else if (drag.edge === 'bottom') {
    const index = drag.rowHeights.length - 1
    if (index < 0) return
    const heights = [...drag.rowHeights]
    heights[index] = Math.max(24, Math.min(160, Math.round(drag.rowHeights[index] + dy)))
    applyTableResize({ rowHeights: heights })
  }
}

const editorStyle = computed(() => {
  const node = editingNode.value
  if (!node) return null
  const radius = (node.depth === 0 ? 16 : node.depth === 1 ? 13 : 11) * view.k
  const hasMedia = !!(node.image || node.table)
  const textBlock = hasMedia ? node.textBlocks?.[0] : null
  const lineHeight = Math.round(node.fontSize * node.lineSpacing)
  // 有图片/表格时，编辑层覆盖文字与表格（图片仍由 SVG 显示），表格在 Tiptap 内直接编辑。
  const textCenterY = textBlock ? node.y + (textBlock.textOffsetY || 0) : node.y
  const textHeight = textBlock
    ? Math.max(1, textBlock.lines.length) * node.lineHeight
    : Math.max(lineHeight, node.lineHeight || lineHeight)
  const textTop = hasMedia ? textCenterY - textHeight / 2 : node.y - node.h / 2
  const tableBottom = node.table
    ? node.y + node.table.y + node.table.height
    : textTop + textHeight
  const boxTop = hasMedia ? textTop : node.y - node.h / 2
  const boxBottom = hasMedia ? Math.max(textTop + textHeight, tableBottom) : node.y + node.h / 2
  const boxCenterY = (boxTop + boxBottom) / 2
  const boxHeight = boxBottom - boxTop
  return {
    left: `${view.x + node.x * view.k}px`,
    top: `${view.y + boxCenterY * view.k}px`,
    width: `${cardW(node) * view.k}px`,
    maxWidth: 'none',
    minHeight: `${boxHeight * view.k}px`,
    boxSizing: 'border-box',
    transform: 'translate(-50%, -50%)',
    padding: hasMedia
      ? `0 ${NODE_PAD_X * view.k}px`
      : `${NODE_PAD_Y * view.k}px ${NODE_PAD_X * view.k}px`,
    fontSize: `${node.fontSize * view.k}px`,
    '--node-table-font-size': `${11 * view.k}px`,
    borderRadius: `${Math.max(6, radius)}px`,
    background: 'transparent',
    color: nodeTextColor(node),
    textAlign: normalizeAlign(node.align),
    fontWeight: node.bold ? 700 : 500,
    fontStyle: node.italic ? 'italic' : 'normal',
    textDecoration: node.underline ? 'underline' : 'none',
    letterSpacing: `${node.letterSpacing * view.k}px`,
    lineHeight: `${Math.round(node.fontSize * node.lineSpacing) * view.k}px`,
    border: 'none',
    boxShadow: 'none',
  }
})

/* ------------------------------ 键盘避让 ------------------------------ */

// iOS / Android Chrome 只缩 visualViewport；Capacitor WebView（adjustResize）直接缩布局视口。
// 两种外壳用同一个“可视下边界”收敛：取底部工具栏上沿与键盘上沿中更靠上的一个。
function keyboardVisualInset() {
  if (typeof window === 'undefined') return 0
  const viewport = window.visualViewport
  const layoutHeight = window.innerHeight || document.documentElement.clientHeight || 0
  const visualHeight = viewport?.height || layoutHeight
  const raw = layoutHeight - visualHeight - (viewport?.offsetTop || 0)
  return raw > 90 ? Math.round(raw) : 0
}

function keyboardLayoutShrink() {
  if (typeof window === 'undefined') return 0
  const height = window.innerHeight || 0
  if (!height) return 0
  // 键盘收起（或旋转、地址栏展开）后刷新基准；只有明显变矮才当成键盘。
  if (!layoutViewportBaseline || height > layoutViewportBaseline) {
    layoutViewportBaseline = height
    return 0
  }
  return layoutViewportBaseline - height > 120 ? layoutViewportBaseline - height : 0
}

function restoreKeyboardShift() {
  if (!keyboardShift) return
  view.y += keyboardShift
  keyboardShift = 0
}

function measureEditorLift() {
  editorLiftRaf = 0
  const node = editingNode.value
  const el = editorEl.value
  if (!node || !el || typeof window === 'undefined') {
    restoreKeyboardShift()
    return
  }
  // 键盘收起后恢复原视图；只有键盘在场时才把内容整体上移。
  if (!keyboardVisualInset() && !keyboardLayoutShrink()) {
    restoreKeyboardShift()
    return
  }
  // 手势中的临时视图优先，等手势结束再测量，避免互相覆盖。
  if (transientView || viewTransient) return
  const rect = el.getBoundingClientRect()
  const canvasTop = wrap.value?.getBoundingClientRect().top || 0
  const viewport = window.visualViewport
  const viewportBottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight
  // 可视下边界：优先贴着底部工具栏上沿，其次才是键盘/可视区上沿。
  let boundary = Math.min(window.innerHeight, viewportBottom) - 8
  const toolbar = document.querySelector('.bottom-toolbar')
  if (toolbar) boundary = Math.min(boundary, toolbar.getBoundingClientRect().top - 8)
  const overflow = rect.bottom - boundary
  if (overflow <= 0.5) return
  // 不强制居中：只上移到刚好露出，同时不把节点顶部推出画布可视区。
  const topRoom = Math.max(0, rect.top - canvasTop - 8)
  const shift = Math.round(Math.min(overflow, topRoom))
  if (shift <= 0) return
  view.y -= shift
  keyboardShift += shift
}

function scheduleEditorLift() {
  if (typeof window === 'undefined') return
  if (editorLiftRaf) cancelAnimationFrame(editorLiftRaf)
  // 等底部工具栏先按 visualViewport 摆好，再测量两者的真实位置。
  editorLiftRaf = requestAnimationFrame(() => {
    editorLiftRaf = requestAnimationFrame(measureEditorLift)
  })
}

// 编辑光标保持在屏幕安全区内：输入长内容或移动光标时，窗口跟随滚动而不是跑到屏幕外。
let caretRaf = 0
function currentCaretRect() {
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount) return null
  const range = selection.getRangeAt(0)
  const rect = range.getClientRects?.()[0] || range.getBoundingClientRect()
  if (!rect || (!rect.width && !rect.height && !rect.top)) return null
  return rect
}

function keepCaretVisible() {
  caretRaf = 0
  if (!state.editingId || !editingNode.value) return
  if (!keyboardVisualInset() && !keyboardLayoutShrink()) return
  if (transientView || viewTransient) return
  const rect = currentCaretRect()
  if (!rect) return
  const viewport = window.visualViewport
  const vvTop = viewport?.offsetTop || 0
  const vvHeight = viewport?.height || window.innerHeight
  const vvLeft = viewport?.offsetLeft || 0
  const vvWidth = viewport?.width || window.innerWidth
  const toolbar = document.querySelector('.bottom-toolbar')
  const keyboardTop = vvTop + vvHeight
  const safeTop = vvTop + 64
  const safeBottom = Math.min(keyboardTop, toolbar?.getBoundingClientRect().top ?? keyboardTop) - 90
  const safeLeft = vvLeft + 14
  const safeRight = vvLeft + vvWidth - 14
  let dx = 0
  let dy = 0
  if (rect.bottom > safeBottom) dy = safeBottom - rect.bottom
  else if (rect.top < safeTop) dy = safeTop - rect.top
  if (rect.right > safeRight) dx = safeRight - rect.right
  else if (rect.left < safeLeft) dx = safeLeft - rect.left
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return
  view.x += Math.round(dx)
  view.y += Math.round(dy)
  // 记录到键盘让位量里，退出编辑/键盘收起时可以还原这部分位移。
  keyboardShift += Math.round(dy)
  paintScene(view)
}

function scheduleKeepCaret() {
  if (caretRaf) return
  caretRaf = requestAnimationFrame(keepCaretVisible)
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function cardW(node) {
  if (state.editingId !== node.id) return node.w
  // 自动换行时编辑器宽度必须与布局节点一致，内容才能在卡片内换行。
  if (settings.wrapLines !== false) return node.w
  if (!editorAutoGrow.value) return node.w
  // 编辑内容宽度 + 左右内边距，保证文字不会压到卡片边缘。
  return Math.max(node.w, editorBox.value.w / (view.k || 1) + NODE_PAD_X * 2)
}

function cardH(node) {
  if (state.editingId !== node.id) return node.h
  if (!editorAutoGrow.value) return node.h
  return Math.max(node.h, editorBox.value.h / (view.k || 1) + NODE_PAD_Y * 2)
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

function edgeDash(line) {
  if (line === 'dashed') return '7 5'
  if (line === 'dotted') return '2 4'
  return null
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

function lineAlignOf(node, line) {
  return line?.align || node.align
}

function textAnchor(node, line) {
  const align = lineAlignOf(node, line)
  return align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle'
}

function textX(node, line) {
  const align = lineAlignOf(node, line)
  if (align === 'left') return -node.w / 2 + NODE_PAD_X
  if (align === 'right') return node.w / 2 - NODE_PAD_X
  return 0
}

function highlightRect(node, block, item) {
  const line = block.lines[item.line]
  const height = Math.min(
    Math.round(node.fontSize * 1.45),
    Math.max(10, node.lineHeight - 1)
  )
  const align = lineAlignOf(node, line)
  const lineLeft =
    textX(node, line) -
    (align === 'center' ? line.width / 2 : align === 'right' ? line.width : 0)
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

function sceneTransform(next) {
  return `translate(${next.x} ${next.y}) scale(${next.k})`
}

function paintScene(next) {
  sceneRef.value?.setAttribute('transform', sceneTransform(next))
}

/** 手势过程中只更新外层 transform，不触发 Vue 重渲染。 */
function applyTransientView(next) {
  // 新的手势输入到来时取消待提交的 wheel 归位，避免中途覆盖临时 transform。
  if (transientCommitTimer) {
    clearTimeout(transientCommitTimer)
    transientCommitTimer = 0
  }
  transientView = next
  if (!viewTransient) {
    viewTransient = true
    wrap.value?.classList.add('view-gesturing')
  }
  paintScene(next)
}

/** 手势结束：把临时视图一次性写回响应式状态，渲染结果与临时值完全一致，不会跳变。 */
function commitTransientView() {
  if (transientCommitTimer) {
    clearTimeout(transientCommitTimer)
    transientCommitTimer = 0
  }
  if (!transientView) return
  const next = transientView
  transientView = null
  view.x = next.x
  view.y = next.y
  view.k = next.k
  nextTick(() => {
    if (!transientView) {
      viewTransient = false
      wrap.value?.classList.remove('view-gesturing')
      paintScene(view)
    }
  })
}

function cancelTransientView() {
  if (transientCommitTimer) {
    clearTimeout(transientCommitTimer)
    transientCommitTimer = 0
  }
  transientView = null
  viewTransient = false
  wrap.value?.classList.remove('view-gesturing')
}

// 视图变化统一由 watcher 写入 transform 属性；手势期间的临时值优先，避免被渲染覆盖。
watch(
  () => [view.x, view.y, view.k],
  () => {
    if (!transientView) paintScene(view)
  },
  { flush: 'post' }
)

function scheduleTransientCommit(delay = 140) {
  if (transientCommitTimer) clearTimeout(transientCommitTimer)
  transientCommitTimer = setTimeout(() => {
    transientCommitTimer = 0
    commitTransientView()
  }, delay)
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

function focusNode(node) {
  const el = wrap.value
  if (!el || !node) return Promise.resolve()
  commitTransientView()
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
  }, NODE_TAP_CENTER_DELAY)
}

/** 点击在松手时结算：延迟居中，避免第一下就把节点移走导致第二下点空。 */
function handleNodeTap(node) {
  const now = performance.now()
  if (lastTap.id === node.id && now - lastTap.at < NODE_DOUBLE_TAP_MS) {
    lastTap = { id: null, at: 0 }
    clearTapCenter()
    suppressBackgroundDblClickUntil = now + 600
    startRename(node)
    return
  }
  lastTap = { id: node.id, at: now }
  select(node.id)
  scheduleTapCenter(node)
}

function onNodeDoubleClick(node) {
  suppressBackgroundDblClickUntil = performance.now() + 600
  startRename(node)
}

function cancelLongPress() {
  clearTouchDragTimer()
}

function clearNodeLongPress() {
  if (nodeLongPressTimer) {
    clearTimeout(nodeLongPressTimer)
    nodeLongPressTimer = null
  }
}

/** 编辑态按住不动到阈值：立刻结束可能已开始的拖动，并打开节点菜单。 */
function armNodeLongPress(node) {
  clearNodeLongPress()
  nodeLongPressTimer = setTimeout(() => {
    nodeLongPressTimer = null
    if (pinched || !nodeTap || nodeTap.node.id !== node.id) return
    const drag = dragState.value
    if (drag && drag.maxDistance >= NODE_LONG_PRESS_MAX_MOVE) return
    const x = dragPointer?.clientX ?? nodeTap.x
    const y = dragPointer?.clientY ?? nodeTap.y
    // Android 触屏长按常伴随轻微位移，可能已经创建拖动态；长按成立时必须立即丢弃拖动。
    if (drag) endDragState()
    nodeTap = null
    longPressConsumed = true
    lastTap = { id: null, at: 0 }
    clearTapCenter()
    select(node.id)
    openNodeMenu(x, y, node)
  }, NODE_LONG_PRESS_MS)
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
const NODE_TAP_MAX_MOVE = 8
const NODE_DOUBLE_TAP_MS = 360
const NODE_TAP_CENTER_DELAY = 360
const NODE_LONG_PRESS_MS = 350
const NODE_LONG_PRESS_MAX_MOVE = 14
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
  if (state.readOnly) return
  if (dragState.value?.flying) return
  const node = layout.value.byId.get(info.node.id)
  cancelLongPress()
  if (!node || node.depth === 0) return
  commitTransientView()
  const point = scenePoint(event)
  cancelPendingRename()
  clearTapCenter()
  cancelViewAnimation()
  closeNodeMenu()
  lastTap = { id: null, at: 0 }
  const press = nodeTap
  const { blocked, slots } = buildDropSlots(node.id)
  dragState.value = {
    id: node.id,
    node,
    grabX: node.x - point.x,
    grabY: node.y - point.y,
    x: node.x,
    y: node.y,
    origin: { x: node.x, y: node.y, w: node.w, h: node.h },
    startClientX: press?.x ?? event.clientX,
    startClientY: press?.y ?? event.clientY,
    maxDistance: press
      ? Math.hypot(event.clientX - press.x, event.clientY - press.y)
      : 0,
    blocked,
    slots,
    hover: null,
    flying: false,
  }
  dragPointer = { clientX: event.clientX, clientY: event.clientY }
  if (dragState.value.maxDistance >= NODE_LONG_PRESS_MAX_MOVE) clearNodeLongPress()
  document.body.classList.add('node-dragging')
  isPanning.value = false
  panState = null
  pointers.clear()
  nodeTap = null
  clearNodeLongPress()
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
  const travel = Math.hypot(
    event.clientX - drag.startClientX,
    event.clientY - drag.startClientY
  )
  if (travel > drag.maxDistance) drag.maxDistance = travel
  if (drag.maxDistance >= NODE_LONG_PRESS_MAX_MOVE) clearNodeLongPress()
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
  // 编辑期间拖动节点：保持编辑态与光标，历史并入这次编辑记录。
  const moved = slot
    ? moveNodeTo(drag.id, slot.parentId, slot.index, { keepEditing: !!state.editingId })
    : false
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
  // 双指手势进行中（或第二指已落下）时不选中、不弹菜单、不进入拖动。
  if (pinched || pointers.size >= 2) return

  if (state.readOnly) {
    clearTapCenter()
    clearNodeLongPress()
    closeNodeMenu()
    selectedRelation.value = null
    select(node.id)
    nodeTap = {
      node,
      x: event.clientX,
      y: event.clientY,
      at: performance.now(),
      pointerId: event.pointerId,
      readOnly: true,
    }
    return
  }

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
  if (state.editingId) {
    // 编辑中按下任意节点：先不结束编辑、不切选中。拖动保持编辑态；
    // 只有“按在别的节点上且松手没拖动”才切换选中并提交这次编辑。
    const sameNode = state.editingId === node.id
    suppressEditorBlur = true
    closeNodeMenu()
    selectedRelation.value = null
    nodeTap = {
      node,
      x: event.clientX,
      y: event.clientY,
      at: performance.now(),
      pointerId: event.pointerId,
      readOnly: false,
      keepEditing: true,
      switchOnTap: !sameNode,
    }
    if (!sameNode) armNodeLongPress(node)
    return
  }
  closeNodeMenu()
  selectedRelation.value = null
  select(node.id)
  cancelLongPress()
  // 按下即进入待移动状态：移动超过阈值立即拖动，无需等待长按计时。
  nodeTap = {
    node,
    x: event.clientX,
    y: event.clientY,
    at: performance.now(),
    pointerId: event.pointerId,
    readOnly: false,
  }
  armNodeLongPress(node)
}

function onNodeContextMenu(event, node) {
  event.preventDefault()
  event.stopPropagation()
  if (state.readOnly) return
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
  if (pinched || pointers.size >= 2) return
  if (dragState.value) {
    updateNodeDrag(event)
    return
  }
  if (!nodeTap || event.pointerId !== nodeTap.pointerId) return
  const touch = event.pointerType !== 'mouse'
  const threshold = touch ? DRAG_START_TOUCH : DRAG_START_MOUSE
  const dx = Math.abs(event.clientX - nodeTap.x)
  const dy = Math.abs(event.clientY - nodeTap.y)
  if (Math.max(dx, dy) < threshold) return
  // 只读下节点不可移动；编辑态一移动就进入拖动，不再等待长按计时。
  if (state.readOnly) return
  startNodeDrag(event, { node: nodeTap.node })
}

function onGlobalPointerUp(event) {
  clearTouchDragTimer()
  if (longPressConsumed) {
    // 长按菜单已经在按住期间打开：这次松手不再居中、不再提交拖动。
    longPressConsumed = false
    clearNodeLongPress()
    nodeTap = null
    cancelLongPress()
    suppressEditorBlur = false
    return
  }
  clearNodeLongPress()
  // 捏合结束：吞掉所有点击/选中副作用，等所有手指离开后再复位标记。
  if (pinched) {
    if (pointers.size === 0) pinched = false
    nodeTap = null
    cancelLongPress()
    suppressEditorBlur = false
    return
  }
  if (tableDrag.value) {
    tableDrag.value = null
    cancelLongPress()
    return
  }
  if (dragState.value) {
    const drag = dragState.value
    const cancelled = event?.type === 'pointercancel'
    // 编辑期间拖动节点结束后保持编辑态与光标位置。
    const keepEditing = !!state.editingId
    // 已进入移动状态但松手时几乎没有位移：退出移动，按长按打开菜单。
    if (!cancelled && drag.maxDistance < NODE_LONG_PRESS_MAX_MOVE) {
      const node = drag.node
      endDragState()
      if (keepEditing) {
        restoreEditingFocus()
      } else {
        select(node.id)
        lastTap = { id: null, at: 0 }
        openNodeMenu(event.clientX, event.clientY, node)
      }
    } else {
      finishNodeDrag(cancelled)
      if (keepEditing) restoreEditingFocus()
    }
    return
  }
  if (nodeTap && event?.pointerId === nodeTap.pointerId) {
    const moved =
      Math.abs(event.clientX - nodeTap.x) > NODE_TAP_MAX_MOVE ||
      Math.abs(event.clientY - nodeTap.y) > NODE_TAP_MAX_MOVE
    if (!moved && event?.type !== 'pointercancel') {
      if (nodeTap.keepEditing) {
        if (nodeTap.switchOnTap) {
          // 按在别的节点上并松手：现在才提交这次编辑并切换选中。
          commitEdit()
          suppressEditorBlur = false
          handleNodeTap(nodeTap.node)
        } else {
          // 按住编辑中的节点又松开：不切选中、不开菜单，只把焦点还给编辑器。
          restoreEditingFocus()
        }
      } else if (!nodeTap.readOnly && performance.now() - nodeTap.at >= NODE_LONG_PRESS_MS) {
        // 编辑态按住后松手：位移不足按长按处理。
        lastTap = { id: null, at: 0 }
        clearTapCenter()
        select(nodeTap.node.id)
        openNodeMenu(event.clientX, event.clientY, nodeTap.node)
      } else {
        handleNodeTap(nodeTap.node)
      }
    } else if (nodeTap.keepEditing) {
      restoreEditingFocus()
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

/**
 * 所有 pointerdown 的统一起点（capture）：维护指针集合、判定平移/捏合。
 * 即使节点层 stopPropagation，这里也能拿到完整的手指数量。
 */
function onCanvasPointerDown(event) {
  if (event.pointerType === 'mouse' && event.button !== 0) return
  if (pointers.size === 0) {
    gestureSelection = state.selectedId
    pinched = false
  }
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  try {
    svg.value?.setPointerCapture?.(event.pointerId)
  } catch {
    /* ignore */
  }

  if (pointers.size === 1) {
    const onNode = !!event.target?.closest?.('.node')
    if (onNode) {
      panState = null
    } else {
      const base = transientView || view
      panState = { x0: event.clientX, y0: event.clientY, vx: base.x, vy: base.y, k: base.k }
    }
    pinchState = null
    isPanning.value = false
    return
  }

  if (pointers.size === 2 && !pinched) {
    pinched = true
    cancelLongPress()
    clearTouchDragTimer()
    clearTapCenter()
    closeNodeMenu()
    stopAutoScroll()
    nodeTap = null
    longPressConsumed = false
    clearNodeLongPress()
    backgroundTap = null
    // 双指手势结束后不应把首指残留的点击误判成双击。
    lastTap = { id: null, at: 0 }
    suppressEditorBlur = false
    if (dragState.value) endDragState()
    // 首指可能已误选节点：回到双指落下前的选中状态。
    if (state.selectedId !== gestureSelection) state.selectedId = gestureSelection
    startPinch()
  }
}

function onBackgroundPointerDown(event) {
  if (event.pointerType === 'mouse' && event.button !== 0) return
  // 捏合中的后续手指不再执行选中/空白点击逻辑。
  if (pinched) return
  cancelPendingRename()
  clearNodeLongPress()
  longPressConsumed = false
  const editing = !!state.editingId || !!cellEdit.value
  // 编辑中拖动画布：阻止默认焦点转移，Android 才不会收起键盘、退出编辑。
  if (editing) event.preventDefault?.()
  // 编辑态下先不退出：拖动视图保持编辑，只有空白处点击（未拖动）才退出。
  backgroundTap = editing
    ? { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
    : null
  suppressEditorBlur = editing
  clearTapCenter()
  closeNodeMenu()
  selectedRelation.value = null
  if (!editing) select(null)
}

/** 点击/双击画布空白：提交编辑并收起浮层，不新建节点、不保留选中。 */
function exitEditingFromBlank() {
  suppressEditorBlur = false
  if (cellEdit.value) commitCellEdit()
  if (state.editingId) commitEdit()
  select(null)
}

function onBackgroundDoubleClick(event) {
  const target = event.target
  const onBlank = target === svg.value || target?.classList?.contains('canvas-bg')
  if (!onBlank) return
  // 节点双击进入编辑时，浏览器可能在编辑器出现后又向画布补发一次 dblclick；
  // 这不是“双击空白”，不能把刚进入的编辑态打回只读。
  if (performance.now() < suppressBackgroundDblClickUntil || renamePendingId) return
  // 双击空白：若正在编辑先提交并收起浮层，然后统一回到只读模式。
  if (state.editingId || cellEdit.value) exitEditingFromBlank()
  setReadOnly(true)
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
  const base = transientView || view
  pinchState = {
    dist: metrics.dist,
    mx: metrics.mx,
    my: metrics.my,
    k: base.k,
    x: base.x,
    y: base.y,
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
    // 只改外层 transform：不触发节点/连线的 Vue 重渲染，缩放更跟手。
    applyTransientView({
      k: nextK,
      x: metrics.mx - (pinchState.mx - pinchState.x) * ratio,
      y: metrics.my - (pinchState.my - pinchState.y) * ratio,
    })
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
    applyTransientView({
      k: panState.k || view.k,
      x: panState.vx + dx,
      y: panState.vy + dy,
    })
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
      exitEditingFromBlank()
    } else {
      // 拖动结束后恢复编辑焦点（保留原光标），等 blur 事件过去再解除保护。
      const cellInput = cellInputRef.value
      nextTick(() => {
        if (cellInput) cellInput.focus()
        else nodeEditorRef.value?.focus?.()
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
  if (pointers.size < 2) {
    pinchState = null
    if (pinched) commitTransientView()
  }
  resetPanFromRemaining()
  if (pointers.size === 0) {
    isPanning.value = false
    panState = null
    if (!pinched) commitTransientView()
  }
}

function onWheel(event) {
  const rect = svg.value.getBoundingClientRect()
  const px = event.clientX - rect.left
  const py = event.clientY - rect.top
  const factor = Math.exp(-event.deltaY * 0.0016)
  const base = transientView || view
  const nextK = clamp(base.k * factor, MIN_K, MAX_K)
  const ratio = nextK / base.k
  applyTransientView({
    k: nextK,
    x: px - (px - base.x) * ratio,
    y: py - (py - base.y) * ratio,
  })
  scheduleTransientCommit(160)
}

function applyZoomAt(px, py, factor) {
  commitTransientView()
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

/** 返回键优先关闭画布内的临时浮层/编辑态；返回 true 表示已消费。 */
function handleBack() {
  if (menu.visible) {
    closeNodeMenu()
    return true
  }
  if (relationFrom.value) {
    cancelRelation()
    return true
  }
  if (cellEdit.value) {
    commitCellEdit()
    return true
  }
  if (state.editingId) {
    commitEdit()
    return true
  }
  return false
}

function fitView() {  const el = wrap.value
  if (!el) return
  commitTransientView()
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

watch(() => state.doc?.id, () => mapHidden.clear())

function onToggle(event, node) {
  event.stopPropagation()
  cancelPendingRename()
  select(node.id)
  if (mapHidden.has(node.id)) {
    mapHidden.delete(node.id)
    return
  }
  // 大纲/工具栏写入的折叠状态仍按原逻辑展开。
  if (node.collapsed) {
    toggleCollapse(node.id)
    return
  }
  mapHidden.add(node.id)
}

function cancelPendingRename() {
  renameToken += 1
  renamePendingId = null
}

async function startRename(node) {
  if (!node) return
  const id = node.id
  if (state.editingId === id || renamePendingId === id) return
  // 只读下双击节点先解除只读，再进入该节点编辑。
  if (state.readOnly) setReadOnly(false)
  if (state.editingId) commitEdit()
  clearTapCenter()
  if (cellEdit.value) commitCellEdit()
  select(id)
  renamePendingId = id
  const token = ++renameToken
  try {
    await nextTick()
    const record = layout.value.byId.get(id) || node
    await focusNode(record)
    // 只校验这次重命名请求是否仍然有效；即使居中动画被手势打断，也照常进入编辑。
    if (token !== renameToken || state.selectedId !== id) return
    beginEdit(id)
  } finally {
    // 任何提前返回都必须释放 pending，否则该节点之后会被永久挡住。
    if (token === renameToken) renamePendingId = null
  }
}

function paragraphBlockOf(target) {
  const element = target?.nodeType === 1 ? target : target?.parentElement
  return element?.closest?.('.node-editor-paragraph') || null
}

function paragraphBlocks() {
  const el = editorRef.value
  if (!el) return []
  return [...el.querySelectorAll(':scope > .node-editor-paragraph')]
}

function collectEditorParagraphs() {
  const el = editorRef.value
  if (!el) return []
  const blocks = paragraphBlocks()
  const result = []
  blocks.forEach((block) => {
    const align = normalizeAlign(block.style.textAlign)
    const clone = block.cloneNode(true)
    clone.querySelectorAll(INLINE_MEDIA_SELECTOR).forEach((item) => item.remove())
    const html = clone.innerHTML.replace(/\u200b/g, '')
    const lines = splitEditorHtml(html)
    while (
      lines.length > 1 &&
      !richToPlain(lines[lines.length - 1]).trim() &&
      !lines[lines.length - 1].includes('data-inline-media')
    ) {
      lines.pop()
    }
    lines.forEach((line) => {
      const text = richToPlain(line).replace(/[\r\n]+$/, '')
      result.push({
        text,
        align,
        html: htmlHasFormatting(line) ? line : '',
      })
    })
  })
  if (!result.length) result.push({ text: '', align: 'center', html: '' })
  return result
}

function syncEditorModel() {
  const id = state.editingId
  if (!id) return []
  const paragraphs = collectEditorParagraphs()
  setNodeParagraphsLive(id, paragraphs)
  return paragraphs
}

function applyEditingNodeStyle(patch) {
  if (!state.editingId) return
  editorPendingStyle = { ...(editorPendingStyle || {}), ...patch }
  setNodeStyleLive(state.editingId, patch)
}

function editorPayload() {
  return nodeEditorRef.value?.getPayload?.() || { paragraphs: [], highlightRanges: [] }
}

/**
 * 结束一次编辑会话：把编辑器最新内容合并成一条全局撤销记录。
 * 内容没有变化时由 store 自行跳过，不会产生多余的历史记录。
 */
function commitEditorSession(id) {
  if (!id) return false
  const node = findNode(id)?.node
  const payload = editorPayload()
  freshEditActive = false
  // 新建节点即使没输入文字也保留下来：提交逻辑本身无变化时不会写历史。
  if (!node) return false
  commitNodeEditorContent(
    id,
    payload.paragraphs,
    payload.highlightRanges,
    payload.table,
    editorPendingStyle,
    editorBaseSnapshot
  )
  editorBaseSnapshot = ''
  editorPendingStyle = null
  return true
}

function commitEdit() {
  commitEditorSession(state.editingId)
}

function onEditorModelUpdate(payload) {
  if (!state.editingId) return
  setNodeEditorLive(state.editingId, payload.paragraphs, payload.highlightRanges, payload.table)
}

function onEditorMeasure({ w, h, user }) {
  if (!state.editingId) return
  editorBox.value = { w, h }
  if (user) editorAutoGrow.value = true
  // 内容撑高后重新判断是否需要为键盘让位。
  scheduleEditorLift()
}

function onEditorHistory() {
  const id = state.editingId
  if (!id) return
  nextTick(() => {
    const record = layout.value.byId.get(id)
    if (record) focusNode(record)
  })
}

function applyParagraphAlignToDom(index, value) {
  const block = paragraphBlocks()[index]
  if (block) block.style.textAlign = value
}

function onEditorBlur() {
  if (suppressEditorBlur || toolbarInteracting) return
  commitEdit()
}

// 编辑中点击图片/表格（含单元格、缩放把手）时不要先结束编辑。
function keepEditingForMedia() {
  if (!state.editingId) return
  suppressEditorBlur = true
  setTimeout(() => {
    suppressEditorBlur = false
  }, 0)
}

// 点击格式工具栏时保持编辑会话与选区，让格式命令仍作用在编辑器上。
function keepEditingForToolbar() {
  if (!state.editingId) return
  toolbarInteracting = true
  clearTimeout(toolbarBlurTimer)
  toolbarBlurTimer = setTimeout(() => {
    toolbarInteracting = false
  }, 400)
}

// 拖动/平移结束后把焦点还给编辑器；focus 本身保持原选区，不会把光标挪到末尾。
function restoreEditingFocus() {
  if (!state.editingId) {
    suppressEditorBlur = false
    return
  }
  nextTick(() => {
    const active = document.activeElement
    // 光标本来就在编辑框内时不要重复 focus：Android 上会触发键盘重开、编辑栏闪一下。
    if (!active || !active.closest?.('.node-editor-tiptap')) nodeEditorRef.value?.focus?.()
    suppressEditorBlur = false
    // 拖动/平移改变了节点位置，重新判断是否需要为键盘让位。
    scheduleEditorLift()
  })
}

function onCellBlur() {
  if (suppressEditorBlur) return
  commitCellEdit()
}

function cancelEditing() {
  freshEditActive = false
  if (editorBaseSnapshot && JSON.stringify(state.doc) !== editorBaseSnapshot) {
    cancelNodeEditorEdit(editorBaseSnapshot)
  } else {
    cancelEdit()
  }
  editorBaseSnapshot = ''
  editorPendingStyle = null
}

function editorIsEmpty() {
  const el = editorRef.value
  if (!el) return true
  if (el.querySelector(INLINE_MEDIA_SELECTOR)) return false
  return !el.textContent.replace(/\u200b/g, '').trim()
}

function isPlaceholderNode(node) {
  const paragraphs =
    Array.isArray(node.paragraphs) && node.paragraphs.length
      ? node.paragraphs
      : [{ text: node.text || '' }]
  return paragraphs.every((item) => {
    const text = String(item.text || '').trim()
    return !text || text === '新主题'
  })
}

function onEditorInput() {
  editorAutoGrow.value = true
  captureEditorSelection()
  scheduleKeepCaret()
  // 不在输入时用容器宽度覆盖测量值：容器宽度依赖编辑内容，覆盖后节点只能变大不能缩小。
  const empty = editorIsEmpty()
  editorEmpty.value = empty
  editorPlaceholder.value = freshEditActive && empty ? '新主题' : ''
}

/**
 * 同步量一次编辑内容尺寸（样式/表格操作后立即刷新卡片）。
 * ProseMirror 的 width:100% 会让容器宽永远等于旧卡片宽，必须临时按 max-content 量真实内容。
 */
function measureEditorBox() {
  const el = editorRef.value
  if (!el) {
    editorBox.value = { w: 0, h: 0 }
    return
  }
  const content = el.querySelector('.ProseMirror') || el
  const prevWidth = content.style.width
  content.style.width = 'max-content'
  const width = Math.max(content.offsetWidth, content.scrollWidth)
  content.style.width = prevWidth
  editorBox.value = {
    w: width,
    h: Math.max(content.offsetHeight, content.scrollHeight),
  }
}

function caretParagraphIndex(range) {
  if (!range) return 0
  const blocks = paragraphBlocks()
  const index = blocks.indexOf(paragraphBlockOf(range.startContainer))
  return index < 0 ? 0 : index
}

function captureEditorSelection() {
  const id = state.editingId
  const el = editorRef.value
  if (!id || !el) return
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount) return
  const range = selection.getRangeAt(0)
  if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return
  activeEditorLine.value = caretParagraphIndex(range)
  const blocks = paragraphBlocks()
  const block = paragraphBlockOf(range.startContainer)
  const blockIndex = blocks.indexOf(block)
  let start = 0
  for (let index = 0; index < blockIndex; index += 1) {
    start += editorPlainText(blocks[index]).length + 1
  }
  if (block) {
    const prefix = document.createRange()
    prefix.selectNodeContents(block)
    prefix.setEnd(range.startContainer, range.startOffset)
    start += prefix.toString().replace(/\u200b/g, '').length
  }
  const end = start + range.toString().replace(/\u200b/g, '').length
  editorSelection.id = id
  editorSelection.start = Math.min(start, end)
  editorSelection.end = Math.max(start, end)
}

function createParagraphBlock(align, html) {
  const block = document.createElement('div')
  block.className = 'node-editor-paragraph'
  block.setAttribute('contenteditable', 'true')
  block.style.textAlign = normalizeAlign(align)
  block.innerHTML = html || '<br>'
  return block
}

function placeCaret(block, atStart = true) {
  if (!block) return
  const range = document.createRange()
  range.selectNodeContents(block)
  range.collapse(atStart)
  const selection = window.getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
}

function placeCaretAtTextOffset(block, offset) {
  if (!block) return
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
  let remain = Math.max(0, offset)
  let target = null
  while (walker.nextNode()) {
    const node = walker.currentNode
    const length = node.nodeValue?.length || 0
    if (remain <= length) {
      target = { node, offset: remain }
      break
    }
    remain -= length
  }
  const range = document.createRange()
  if (target) range.setStart(target.node, target.offset)
  else {
    range.selectNodeContents(block)
    range.collapse(false)
  }
  range.collapse(true)
  const selection = window.getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
}

function caretAtBlockStart(block, range) {
  if (!block || !range) return false
  const prefix = document.createRange()
  prefix.selectNodeContents(block)
  prefix.setEnd(range.startContainer, range.startOffset)
  return !prefix.toString().replace(/\u200b/g, '').length
}

/** 回车在当前段落处拆分，新段落继承当前对齐。 */
function splitParagraphAtCaret() {
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount) return
  const range = selection.getRangeAt(0)
  const block = paragraphBlockOf(range.startContainer)
  if (!block) return
  const afterRange = document.createRange()
  afterRange.selectNodeContents(block)
  afterRange.setStart(range.endContainer, range.endOffset)
  const holder = document.createElement('div')
  holder.appendChild(afterRange.extractContents())
  const next = createParagraphBlock(block.style.textAlign, holder.innerHTML)
  block.after(next)
  if (!block.innerHTML.replace(/\u200b/g, '')) block.innerHTML = '<br>'
  placeCaret(next, true)
  captureEditorSelection()
  measureEditorBox()
  syncEditorModel()
}

/** 段首退格并入上一段。 */
function mergeParagraphBackward() {
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount) return false
  const range = selection.getRangeAt(0)
  if (!range.collapsed) return false
  const block = paragraphBlockOf(range.startContainer)
  if (!block || !caretAtBlockStart(block, range)) return false
  const previous = block.previousElementSibling
  if (!previous?.classList?.contains('node-editor-paragraph')) return false
  const offset = editorPlainText(previous).length
  const tail = block.innerHTML.replace(/^(<br\s*\/?>)+/i, '')
  previous.innerHTML = `${previous.innerHTML.replace(/(<br\s*\/?>)+$/i, '')}${tail}`
  block.remove()
  placeCaretAtTextOffset(previous, offset)
  captureEditorSelection()
  measureEditorBox()
  syncEditorModel()
  return true
}

/** 粘贴多行文本时自动拆成多个段落，第一行留在当前段落。 */
function onEditorPaste(event) {
  const text = event.clipboardData?.getData('text/plain') || ''
  if (!/[\r\n]/.test(text)) return
  event.preventDefault()
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount) return
  const range = selection.getRangeAt(0)
  const block = paragraphBlockOf(range.startContainer)
  if (!block) {
    document.execCommand('insertText', false, text)
    return
  }
  const afterRange = document.createRange()
  afterRange.selectNodeContents(block)
  afterRange.setStart(range.endContainer, range.endOffset)
  const afterHolder = document.createElement('div')
  afterHolder.appendChild(afterRange.extractContents())
  if (!block.textContent?.replace(/\u200b/g, '').trim() && !block.querySelector(INLINE_MEDIA_SELECTOR)) {
    block.innerHTML = ''
  }
  block.innerHTML += escapeHtml(lines[0])
  const align = block.style.textAlign
  let last = block
  for (let index = 1; index < lines.length; index += 1) {
    const tail = index === lines.length - 1 ? afterHolder.innerHTML : ''
    const next = createParagraphBlock(align, escapeHtml(lines[index]) + tail)
    last.after(next)
    last = next
  }
  placeCaretAtTextOffset(last, lines[lines.length - 1].length)
  captureEditorSelection()
  measureEditorBox()
  syncEditorModel()
}

function onEditorKeyDown(event) {
  if (event.isComposing || event.keyCode === 229) return
  const nodeId = state.editingId
  if (event.key === 'Enter') {
    event.preventDefault()
    splitParagraphAtCaret()
    return
  }
  if (event.key === 'Backspace' && mergeParagraphBackward()) {
    event.preventDefault()
    return
  }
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
  if (event.key === 'Escape') {
    event.preventDefault()
    cancelEditing()
  }
}

function applyFormat({ type, value }) {
  const node = getSelected()
  if (!node) return

  // 编辑态：所有行内格式交给 ProseMirror，工具栏状态也由它回读。
  if (state.editingId && editorState.active) {
    if (type === 'size') {
      // 编辑态字号作用于当前选区；未选中时由编辑器扩展到整段。
      editorActions.setFormat?.('size', value)
      return
    }
    if (type === 'bg') {
      applyEditingNodeStyle({ bg: value })
      return
    }
    editorActions.setFormat?.(type, value)
    return
  }

  if (type === 'align') {
    if (cellEdit.value) {
      setTableCellAlign(cellEdit.value.row, cellEdit.value.col, value, cellEdit.value.nodeId)
    } else if (state.editingId) {
      // 编辑态：对齐只作用于光标所在段落。
      const index = activeEditorLine.value
      setParagraphAlign(index, value, state.editingId)
      applyParagraphAlignToDom(index, value)
    } else {
      // 非编辑态没有光标段落，按 Word 习惯作用于该节点全部段落。
      setNodeAlignAll(value)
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
    syncEditorModel()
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
  if (state.readOnly) {
    if (event.key === 'Escape') cancelEdit()
    return
  }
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
    // 退出编辑时恢复键盘避让前的视图；切换编辑对象时视图会被 focusNode 重新定位，无需先回落。
    if (!id) restoreKeyboardShift()
    // 切换节点 / 退出编辑时先收尾上一个编辑会话，保证这次编辑不会因丢失焦点而漏记历史。
    const previousId = editorNodeId
    if (previousId && previousId !== id && editorBaseSnapshot) {
      commitEditorSession(previousId)
    }
    editorNodeId = id || null
    editorAutoGrow.value = false
    editorBox.value = { w: 0, h: 0 }
    editorEmpty.value = false
    editorPlaceholder.value = ''
    freshFallbackParagraphs = null
    editorPendingStyle = null
    if (!id) {
      nodeEditorRef.value?.unload?.()
      editorBaseSnapshot = ''
      return
    }
    editorBaseSnapshot = JSON.stringify(state.doc)
    freshEditActive = consumeFreshEdit(id)
    const record = layout.value.byId.get(id)
    const node = findNode(id)?.node
    await nextTick()
    if (record) {
      // 新节点会被 focusNode 居中，视图是绝对定位，旧的键盘上移量不再适用，直接清零避免重复回补。
      keyboardShift = 0
      await focusNode(record)
    }
    if (state.editingId !== id) return
    nodeEditorRef.value?.load?.({
      paragraphs: node?.paragraphs || [],
      highlightRanges: node?.style?.highlightRanges || [],
      table: node?.table || null,
      scale: view.k,
      nodeStyle: {
        bold: record?.bold,
        italic: record?.italic,
        underline: record?.underline,
        color: record?.textColor,
        align: record?.align,
        fontSize: record?.fontSize,
      },
      focusAtStart: freshEditActive,
    })
    scheduleEditorLift()
  }
)

// 撤销/重做后把受影响节点重新居中，避免操作发生在屏幕外。
watch(
  () => historyFocus.tick,
  () => {
    const id = historyFocus.id
    if (!id) return
    nextTick(() => {
      const record = visibleRecordFor(id)
      if (!record) return
      // 撤销/重做后把受影响节点设为当前选中，选中态与相关浮层/工具栏随之刷新。
      select(id)
      focusNode(record)
    })
  }
)

/** 目标可能被折叠分支挡住；向上找到第一个可见节点，保证撤销后仍有居中反馈。 */
function visibleRecordFor(id) {
  let current = id
  const guard = new Set()
  while (current && !guard.has(current)) {
    guard.add(current)
    const record = layout.value.byId.get(current)
    if (record) return record
    current = findNode(current)?.parent?.id || null
  }
  return null
}

// 编辑中调整字间距/行间距或字号时，直接把最新排版写到编辑层，避免看起来没有马上生效。
function syncEditorTypography() {
  const node = editingNode.value
  const el = editorEl.value
  if (!node || !el) return
  const content = el.querySelector('.ProseMirror')
  if (!content) return
  content.style.letterSpacing = `${node.letterSpacing * view.k}px`
  content.style.lineHeight = `${Math.round(node.fontSize * node.lineSpacing) * view.k}px`
}

watch(
  () => {
    const node = editingNode.value
    if (!node) return ''
    return `${state.editingId}|${node.fontSize}|${node.letterSpacing}|${node.lineSpacing}|${view.k}`
  },
  () =>
    nextTick(() => {
      syncEditorTypography()
      scheduleEditorLift()
    })
)

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('orientationchange', handleResizeFit)
  window.addEventListener('resize', scheduleEditorLift)
  window.addEventListener('resize', syncViewportWidth)
  window.addEventListener('orientationchange', syncViewportWidth)
  window.visualViewport?.addEventListener('resize', scheduleEditorLift)
  window.visualViewport?.addEventListener('scroll', scheduleEditorLift)
  window.addEventListener('pointermove', onGlobalPointerMove)
  window.addEventListener('pointerup', onGlobalPointerUp)
  window.addEventListener('pointercancel', onGlobalPointerUp)
  document.addEventListener('selectionchange', scheduleKeepCaret)
  // 记录无键盘时的布局高度基准，供 adjustResize 型键盘判断使用。
  layoutViewportBaseline = window.innerHeight || 0
  // 全局撤销/重做前先把进行中的编辑合并成一条记录，避免撤销后又被补记一次。
  editorActions.commitEditing = commitEdit
  editorActions.keepEditing = keepEditingForToolbar
  editorActions.applyNodeStyle = applyEditingNodeStyle
  paintScene(view)
  requestAnimationFrame(() => fitView())
})

onBeforeUnmount(() => {
  if (editorActions.commitEditing === commitEdit) editorActions.commitEditing = null
  if (editorActions.keepEditing === keepEditingForToolbar) editorActions.keepEditing = null
  if (editorActions.applyNodeStyle === applyEditingNodeStyle) editorActions.applyNodeStyle = null
  clearTimeout(toolbarBlurTimer)
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('orientationchange', handleResizeFit)
  window.removeEventListener('resize', scheduleEditorLift)
  window.removeEventListener('resize', syncViewportWidth)
  window.removeEventListener('orientationchange', syncViewportWidth)
  window.visualViewport?.removeEventListener('resize', scheduleEditorLift)
  window.visualViewport?.removeEventListener('scroll', scheduleEditorLift)
  if (editorLiftRaf) cancelAnimationFrame(editorLiftRaf)
  window.removeEventListener('pointermove', onGlobalPointerMove)
  window.removeEventListener('pointerup', onGlobalPointerUp)
  window.removeEventListener('pointercancel', onGlobalPointerUp)
  document.removeEventListener('selectionchange', scheduleKeepCaret)
  if (caretRaf) cancelAnimationFrame(caretRaf)
  cancelLongPress()
  cancelViewAnimation()
  cancelTransientView()
  stopAutoScroll()
  clearTouchDragTimer()
  if (flyTimer) clearTimeout(flyTimer)
  clearTimeout(relationRouteTimer)
  document.body.classList.remove('node-dragging')
})

function handleResizeFit() {
  setTimeout(() => {
    // 旋转/窗口尺寸变化后重新记录无键盘时的布局高度基准。
    layoutViewportBaseline = window.innerHeight || 0
    fitView()
    scheduleEditorLift()
  }, 120)
}

defineExpose({ fitView, zoomIn, zoomOut, handleBack })
</script>

<template>
  <div ref="wrap" class="canvas-wrap">
    <svg
      ref="svg"
      class="mind-svg"
      :class="{ panning: isPanning, dragging: !!dragState && !dragState.flying }"
      @pointerdown.capture="onCanvasPointerDown"
      @pointerdown="onBackgroundPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @dblclick="onBackgroundDoubleClick"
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
          <path d="M0 0L10 5L0 10Z" fill="context-stroke" />
        </marker>
        <marker
          id="branchArrow"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="6.5"
          markerHeight="6.5"
          orient="auto-start-reverse"
        >
          <path d="M0 0L10 5L0 10Z" fill="context-stroke" />
        </marker>
      </defs>

      <rect class="canvas-bg" width="100%" height="100%" :fill="backgroundFill" />

      <g ref="sceneRef">
        <path
          v-for="edge in layout.edges"
          :key="edge.id"
          class="edge-line"
          :d="edge.path"
          fill="none"
          :stroke="edgeColor(edge)"
          :stroke-width="edge.depth === 1 ? 2.6 : 1.7"
          :stroke-dasharray="edgeDash(edge.line)"
          :marker-end="edge.arrow === 'end' || edge.arrow === 'both' ? 'url(#branchArrow)' : null"
          :marker-start="edge.arrow === 'start' || edge.arrow === 'both' ? 'url(#branchArrow)' : null"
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
            :stroke="relation.color || 'var(--relation, #F59E0B)'"
            :stroke-width="
              relation.width || (selectedRelation?.id === relation.id ? 2.8 : 1.8)
            "
            :stroke-dasharray="relation.dash ? '7 5' : 'none'"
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
          @dblclick.stop="onNodeDoubleClick(node)"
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
            :stroke="
              state.editingId === node.id
                ? node.depth === 0
                  ? theme.primary2
                  : theme.primary
                : rectStyle(node).stroke
            "
            :stroke-width="state.editingId === node.id ? 2 : rectStyle(node).strokeWidth"
            :filter="rectStyle(node).filter"
          />

          <image
            v-if="node.image"
            :href="node.image.src"
            :x="node.image.x"
            :y="node.image.y"
            :width="node.image.w"
            :height="node.image.h"
            preserveAspectRatio="xMidYMid meet"
            @pointerdown="keepEditingForMedia"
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
              xml:space="preserve"
              :opacity="state.editingId === node.id ? 0 : 1"
              :x="textX(node, line)"
              :y="block.textOffsetY + (lineIndex - (block.lines.length - 1) / 2) * node.lineHeight"
              :text-anchor="textAnchor(node, line)"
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
                :font-size="segment.fontSize || node.fontSize"
                :text-decoration="segment.underline ? 'underline' : 'none'"
                :fill="segment.hl && node.depth <= 1 ? 'var(--node-text)' : segmentColor(node, segment)"
              >
                {{ segment.text }}
              </tspan>
            </text>
          </template>

          <g
            v-if="node.table"
            class="node-table"
            :opacity="state.editingId === node.id ? 0 : 1"
            @pointerdown.capture="keepEditingForMedia"
          >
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
                />
                <template
                  v-for="(line, lineIndex) in cellLines(node, rowIndex, colIndex)"
                  :key="`tc-text-${rowIndex}-${colIndex}-${lineIndex}`"
                >
                  <rect
                    v-for="(seg, segIndex) in line.segments"
                    v-show="seg.highlight"
                    :key="`tc-hl-${segIndex}`"
                    :x="cellLineX(node, colIndex, cellAlignOf(node, rowIndex, colIndex), line) + seg.x"
                    :y="
                      tableCellY(node, rowIndex) +
                      node.table.rowHeights[rowIndex] / 2 +
                      (lineIndex - (cellLines(node, rowIndex, colIndex).length - 1) / 2) *
                        CELL_LINE_H -
                      5
                    "
                    :width="seg.width"
                    :height="CELL_LINE_H - 2"
                    :fill="HIGHLIGHT_FILL"
                    fill-opacity="0.78"
                    pointer-events="none"
                  />
                  <text
                    :x="cellLineX(node, colIndex, cellAlignOf(node, rowIndex, colIndex), line)"
                    :y="
                      tableCellY(node, rowIndex) +
                      node.table.rowHeights[rowIndex] / 2 +
                      (lineIndex - (cellLines(node, rowIndex, colIndex).length - 1) / 2) *
                        CELL_LINE_H
                    "
                    xml:space="preserve"
                    text-anchor="start"
                    dominant-baseline="central"
                    :font-size="CELL_TEXT_FONT"
                    fill="var(--node-text)"
                    pointer-events="none"
                  >
                    <tspan
                      v-for="(seg, segIndex) in line.segments"
                      :key="segIndex"
                      :font-weight="seg.bold ? 700 : 500"
                      :font-style="seg.italic ? 'italic' : 'normal'"
                      :font-size="seg.fontSize || CELL_TEXT_FONT"
                      :text-decoration="seg.underline ? 'underline' : 'none'"
                      :fill="seg.color || 'var(--node-text)'"
                    >{{ seg.text }}</tspan>
                  </text>
                </template>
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
            v-if="node.childCount && node.collapsed"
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
            <path
              d="M-4 0h8M0 -4v8"
              fill="none"
              :stroke="node.depth === 0 ? 'var(--primary)' : branchColor(node)"
              stroke-width="1.6"
              stroke-linecap="round"
            />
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

    <FormatBar
      v-if="selectedNode && !state.readOnly"
      :node="selectedNode"
      :align="formatBarAlign"
      :format="state.editingId ? editorState : null"
      @apply="applyFormat"
    />

    <div v-if="relationFrom" class="relation-hint">
      <span>{{ t('选择目标节点以创建关联线') }}</span>
      <button @click="cancelRelation">{{ t('取消') }}</button>
    </div>

    <div
      v-if="relationActionsVisible"
      class="relation-actions"
      :style="{ left: `${selectedRelation.x}px`, top: `${selectedRelation.y}px` }"
      @pointerdown.stop
    >
      <div class="relation-style-row">
        <button
          v-for="color in RELATION_COLORS"
          :key="color"
          class="relation-color"
          :class="{ active: (selectedRelationData?.style?.color || '#F59E0B') === color }"
          :style="{ background: color }"
          :title="t('关联线颜色')"
          :aria-label="t('关联线颜色')"
          @click="setRelationColor(color)"
        ></button>
      </div>
      <button @click="toggleRelationDash">
        {{ selectedRelationData?.style?.dashed ? t('改为实线') : t('改为虚线') }}
      </button>
      <button @click="deleteSelectedRelation">{{ t('删除关联线') }}</button>
    </div>

    <div
      ref="editorEl"
      class="node-editor"
      :class="{ 'node-editor-idle': !editingNode }"
      :style="editingNode ? editorStyle : null"
    >
      <NodeEditorOverlay
        ref="nodeEditorRef"
        @update="onEditorModelUpdate"
        @measure="onEditorMeasure"
        @commit="commitEdit"
        @cancel="cancelEditing"
        @blur="commitEdit"
        @history="onEditorHistory"
        @style="applyEditingNodeStyle"
      />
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
        {{ t('复制') }}
      </button>
      <button class="node-menu-item" :disabled="state.readOnly || !menuHit?.parent" @click="cutNode">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="6.5" cy="18" r="2.6" />
          <circle cx="17.5" cy="18" r="2.6" />
          <path d="M8.4 16.2L18 3.5M15.6 16.2L6 3.5" />
        </svg>
        {{ t('剪切') }}
      </button>
      <button class="node-menu-item" :disabled="state.readOnly || !hasClipboard()" @click="pasteNode">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <rect x="5" y="4.5" width="14" height="16" rx="2.5" />
          <path d="M9 4.5V3h6v1.5M9 10h6M9 14h6M9 18h4" />
        </svg>
        {{ t('粘贴') }}
      </button>
      <button class="node-menu-item" :disabled="state.readOnly" @click="startRelation">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="6" cy="18" r="2.3" />
          <circle cx="18" cy="6" r="2.3" />
          <path d="M7.6 16.4c2.4-2.4 6.4-2.4 8.8-8.8" />
        </svg>
        {{ t('关联线') }}
      </button>
      <div class="node-menu-sep"></div>
      <button class="node-menu-item danger" :disabled="state.readOnly || !menuHit?.parent" @click="deleteNode">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 7h16M9.5 7V5h5v2M18 7l-.9 12.5h-10L6 7" />
          <path d="M10 10.5v6M14 10.5v6" />
        </svg>
        {{ t('删除') }}
      </button>
    </div>
  </div>
</template>
