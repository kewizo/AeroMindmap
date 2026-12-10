<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { splitRichMedia } from '../model/rich'
import {
  cellSelection,
  findNode,
  pushHistory,
  recordHistory,
  removeNodeImage,
  removeNodeTable,
  select,
  setNodeRichLive,
  setNodeTextLive,
  setTableCell,
  state,
  updateNodeTableLive,
} from '../store/mindmap'

const props = defineProps({
  node: { type: Object, required: true },
  depth: { type: Number, default: 0 },
  readonly: { type: Boolean, default: false },
})
const emit = defineEmits(['focus', 'enter', 'tab', 'remove-empty'])

const INLINE_MEDIA_SELECTOR = '[data-inline-media]'
const CELL_LINE = 14

const wrapRef = ref(null)
const editorRef = ref(null)
const cellInputRef = ref(null)
const cell = ref(null)
const cellText = ref('')
const cellStyle = ref({})
let dragging = null
let focused = false
let skipStructureRefresh = false
let refreshAfterDrag = false
let selfUpdate = false
let resizeObserver = null
// 输入法组合输入期间不重建 DOM，避免换行/刷新导致光标跳行。
let composing = false

const editorStyle = computed(() => {
  const style = props.node.style || {}
  const size = Number(style.fontSize) || (props.depth === 0 ? 17 : 14)
  const bold = typeof style.bold === 'boolean' ? style.bold : props.depth <= 1
  return {
    fontSize: `${size}px`,
    fontWeight: bold ? 700 : 500,
    fontStyle: style.italic ? 'italic' : 'normal',
    textDecoration: style.underline ? 'underline' : 'none',
    color: style.color || '',
    // 具体行对齐由每个 .outline-line 的 text-align 控制，缺省仍为左对齐。
    textAlign: 'left',
  }
})

const tableSignature = computed(() => {
  const table = props.node.table
  return table
    ? `${table.rows}x${table.cols}:${JSON.stringify(table.aligns || null)}`
    : ''
})

const structureKey = computed(
  () => `${props.node.id}|${props.node.image?.src || ''}|${tableSignature.value}`
)

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function cellAlignOf(table, row, col) {
  const value = table?.aligns?.[row]?.[col]
  return value === 'left' || value === 'right' ? value : 'center'
}

function currentModel() {
  return findNode(props.node.id)?.node || props.node
}

function inlineImageHtml(node, avail) {
  const image = node.image
  if (!image?.src) return ''
  const naturalW = Math.max(1, Number(image.w) || 1)
  const naturalH = Math.max(1, Number(image.h) || 1)
  const maxW = Math.min(props.depth === 0 ? 208 : 184, Math.max(24, avail - 2))
  const requested = Number(image.displayW) || naturalW
  const width = Math.max(24, Math.min(maxW, requested))
  const height = (width * naturalH) / naturalW
  return `<span class="inline-media inline-media-image" data-inline-media="image" data-node-id="${escapeHtml(node.id)}" contenteditable="false"><img src="${escapeHtml(image.src)}" alt="" draggable="false" style="width:${width}px;height:${height}px"></span>`
}

function inlineTableHtml(node, avail) {
  const table = node.table
  if (!table?.rows || !table?.cols) return ''
  const baseWidths = Array.from({ length: table.cols }, (_, index) =>
    Math.max(36, Number(table.colWidths?.[index]) || 84)
  )
  const baseHeights = Array.from({ length: table.rows }, (_, index) =>
    Math.max(24, Number(table.rowHeights?.[index]) || 30)
  )
  const baseTotalW = baseWidths.reduce((sum, value) => sum + value, 0)
  // 表格按当前行可用宽度等比收敛，避免横向压住相邻行内容。
  const scale = baseTotalW > 0 ? Math.min(1, Math.max(0.2, (avail - 2) / baseTotalW)) : 1
  const widths = baseWidths.map((value) => Math.max(12, Math.round(value * scale)))
  const heights = baseHeights.map((value) => Math.max(10, Math.round(value * scale)))
  const totalW = widths.reduce((sum, value) => sum + value, 0)
  const totalH = heights.reduce((sum, value) => sum + value, 0)
  const fontSize = Math.max(8, Math.round(11 * scale))
  let rows = ''
  for (let r = 0; r < table.rows; r += 1) {
    let cells = ''
    for (let c = 0; c < table.cols; c += 1) {
      const text = escapeHtml(String(table.cells?.[r]?.[c] ?? ''))
      cells += `<td data-inline-cell="1" data-node-id="${escapeHtml(node.id)}" data-row="${r}" data-col="${c}" style="width:${widths[c]}px;height:${heights[r]}px;font-size:${fontSize}px;text-align:${cellAlignOf(table, r, c)}">${text}</td>`
    }
    rows += `<tr>${cells}</tr>`
  }
  let handles = ''
  let offset = 0
  for (let c = 1; c < table.cols; c += 1) {
    offset += widths[c - 1]
    handles += `<span class="outline-table-handle col" data-table-handle="col" data-index="${c - 1}" style="left:${offset - 4}px;top:0;width:8px;height:${totalH}px"></span>`
  }
  offset = 0
  for (let r = 1; r < table.rows; r += 1) {
    offset += heights[r - 1]
    handles += `<span class="outline-table-handle row" data-table-handle="row" data-index="${r - 1}" style="top:${offset - 4}px;left:0;height:8px;width:${totalW}px"></span>`
  }
  return `<span class="inline-media inline-media-table outline-inline-table" data-inline-media="table" data-node-id="${escapeHtml(node.id)}" contenteditable="false"><table style="width:${totalW}px;height:${totalH}px"><tbody>${rows}</tbody></table>${handles}</span>`
}

function lineAlignAt(node, index) {
  // 大纲统一左对齐，不读取导图的逐行对齐，避免大纲操作影响导图排版。
  return 'left'
}

function inlineOpenTag(element) {
  const style = element.getAttribute('style')
  const name = element.tagName.toLowerCase()
  return `<${name}${style ? ` style="${escapeHtml(style)}"` : ''}>`
}

/**
 * 递归按 <br>/div/p 拆行，并把被拆开的行内格式重新包好。
 * 返回的每段 HTML 对应一行，供逐行 text-align 使用。
 */
function splitFragment(parent) {
  const lines = ['']
  const append = (html) => {
    lines[lines.length - 1] += html
  }
  const newline = () => {
    lines.push('')
  }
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
      splitFragment(child).forEach((html, index) => {
        if (index) newline()
        append(html)
      })
      continue
    }
    const inner = splitFragment(child)
    const open = inlineOpenTag(child)
    const close = `</${child.tagName.toLowerCase()}>`
    inner.forEach((html, index) => {
      if (index) newline()
      if (html) append(`${open}${html}${close}`)
    })
  }
  return lines
}

/**
 * 把富文本按行拆开；顶层与嵌套的 <br>、编辑器产生的 div/p 都视为换行。
 * 这样每一行都能独立设置 text-align，且不会改动导图侧的排版测量。
 */
function splitHtmlLines(html) {
  const container = document.createElement('div')
  container.innerHTML = String(html ?? '')
  return splitFragment(container)
}

function wrapLineDivs(node, html, startLine = 0) {
  const lines = splitHtmlLines(html)
  return lines
    .map((line, index) => {
      const lineIndex = startLine + index
      return `<div class="outline-line" data-line="${lineIndex}" style="text-align:${lineAlignAt(
        node,
        lineIndex
      )}">${line || '<br>'}</div>`
    })
    .join('')
}

function buildTextHtml(node) {
  if (node.rich && String(node.text || '').trim()) return node.rich
  return escapeHtml(node.text || '').replace(/\n/g, '<br>')
}

function buildHtml(node, avail) {
  const imageHtml = inlineImageHtml(node, avail)
  const tableHtml = inlineTableHtml(node, avail)
  const textHtml = buildTextHtml(node)
  if (!imageHtml && !tableHtml) return wrapLineDivs(node, textHtml)

  const parsed = node.rich && node.rich.includes('data-inline-media') ? splitRichMedia(node.rich) : []
  const hasMarkers = parsed.some((block) => block.type === 'media')
  const parts = []
  if (hasMarkers) {
    const kinds = new Set(parsed.filter((block) => block.type === 'media').map((block) => block.media))
    let lineCursor = 0
    for (const block of parsed) {
      if (block.type === 'text') {
        const html = wrapLineDivs(node, block.html, lineCursor)
        lineCursor += splitHtmlLines(block.html).length
        if (html) parts.push(html)
      } else if (block.media === 'image') {
        parts.push(imageHtml)
      } else if (block.media === 'table') {
        parts.push(tableHtml)
      }
    }
    if (node.image && !kinds.has('image')) parts.push(imageHtml)
    if (node.table && !kinds.has('table')) parts.push(tableHtml)
  } else {
    parts.push(wrapLineDivs(node, textHtml), imageHtml, tableHtml)
  }
  return parts.filter(Boolean).join('')
}

function focusEditorAtEnd() {
  const el = editorRef.value
  if (!el) return
  el.focus()
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(false)
  const selection = window.getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
}

function availableWidth() {
  const width = Number(wrapRef.value?.clientWidth) || 0
  return width > 0 ? width : 600
}

function refresh(force = false) {
  const el = editorRef.value
  if (!el || composing) return
  if (!force && document.activeElement === el) return
  const hadFocus = document.activeElement === el
  el.innerHTML = buildHtml(currentModel(), availableWidth())
  if (hadFocus) nextTick(focusEditorAtEnd)
  if (cell.value) nextTick(positionCell)
}

function syncRich() {
  const el = editorRef.value
  if (!el) return ''
  const clone = el.cloneNode(true)
  clone.querySelectorAll(INLINE_MEDIA_SELECTOR).forEach((item) => {
    const marker = document.createElement('span')
    marker.setAttribute('data-inline-media', item.getAttribute('data-inline-media') || '')
    marker.setAttribute('contenteditable', 'false')
    item.replaceWith(marker)
  })
  const html = clone.innerHTML.replace(/\u200b/g, '')
  selfUpdate = true
  nextTick(() => {
    selfUpdate = false
  })
  setNodeRichLive(props.node.id, html)
  return html
}

function onFocus() {
  select(props.node.id)
  emit('focus')
  if (props.readonly) return
  if (focused) return
  focused = true
  pushHistory(props.node.id)
}

function onBlur() {
  focused = false
  if (props.readonly || cell.value) return
  const model = currentModel()
  if (!String(model.text || '').trim() && !model.image && !model.table) {
    setNodeTextLive(model.id, '未命名主题')
  }
  nextTick(() => {
    if (!cell.value && document.activeElement !== editorRef.value) refresh(true)
  })
}

function onInput() {
  if (props.readonly || composing) return
  syncRich()
}

function onCompositionStart() {
  composing = true
}

function onCompositionEnd() {
  composing = false
  if (!props.readonly) syncRich()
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

function removeMediaElement(el) {
  if (!el) return
  const parent = el.parentNode
  if (!parent) return
  const type = el.getAttribute('data-inline-media')
  let ref = el.nextSibling
  while (ref && isZwspText(ref)) ref = ref.nextSibling
  if (ref) {
    const range = document.createRange()
    range.setStartBefore(ref)
    range.collapse(true)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
  } else {
    setCaretAt(parent, parent.childNodes.length)
  }
  el.remove()
  skipStructureRefresh = true
  if (type === 'image') removeNodeImage(props.node.id)
  else if (type === 'table') removeNodeTable(props.node.id)
  syncRich()
  nextTick(() => editorRef.value?.focus())
}

function removeAllMedia() {
  const el = editorRef.value
  if (!el) return
  el.querySelectorAll(INLINE_MEDIA_SELECTOR).forEach((item) => item.remove())
  skipStructureRefresh = true
  const model = currentModel()
  if (model.image) removeNodeImage(props.node.id)
  if (model.table) removeNodeTable(props.node.id)
  el.focus()
  setCaretAt(el, el.childNodes.length)
  syncRich()
}

function onKeyDown(event) {
  if (props.readonly) return
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    emit('enter')
    return
  }
  if (event.key === 'Tab') {
    event.preventDefault()
    emit('tab', event.shiftKey)
    return
  }
  const el = editorRef.value
  if (!el) return
  const model = currentModel()
  if (event.key === 'Backspace') {
    const media = inlineMediaBefore(el)
    if (media) {
      event.preventDefault()
      removeMediaElement(media)
      return
    }
    if (!editorPlainText(el).trim()) {
      event.preventDefault()
      if (model.image || model.table) removeAllMedia()
      else emit('remove-empty')
    }
    return
  }
  if (event.key === 'Delete') {
    const media = inlineMediaAfter(el)
    if (media) {
      event.preventDefault()
      removeMediaElement(media)
      return
    }
    if (!editorPlainText(el).trim() && (model.image || model.table)) {
      event.preventDefault()
      removeAllMedia()
    }
  }
}

function onPointerDown(event) {
  if (props.readonly) return
  const target = event.target
  if (!(target instanceof Element)) return
  if (!editorRef.value?.contains(target)) return
  const handle = target.closest('[data-table-handle]')
  if (handle) {
    event.preventDefault()
    event.stopPropagation()
    commitCell()
    startTableDrag(event, handle)
    return
  }
  const td = target.closest('[data-inline-cell]')
  if (td) {
    event.preventDefault()
    event.stopPropagation()
    openCell(td)
  }
}

function openCell(td) {
  const model = currentModel()
  const table = model?.table
  if (!table) return
  if (cell.value) commitCell()
  select(model.id)
  const row = Number(td.dataset.row)
  const col = Number(td.dataset.col)
  if (!Number.isFinite(row) || !Number.isFinite(col)) return
  cellStyle.value = buildCellStyle(row, col)
  cell.value = { row, col }
  cellText.value = String(table.cells?.[row]?.[col] ?? '')
  cellSelection.id = model.id
  cellSelection.row = row
  cellSelection.col = col
  nextTick(() => {
    const input = cellInputRef.value
    if (input) {
      input.focus()
      input.select()
    }
  })
}

function buildCellStyle(row, col) {
  const wrap = wrapRef.value
  const td = editorRef.value?.querySelector(`td[data-row="${row}"][data-col="${col}"]`)
  if (!wrap || !td) return {}
  const a = td.getBoundingClientRect()
  const b = wrap.getBoundingClientRect()
  const table = currentModel()?.table
  return {
    left: `${a.left - b.left}px`,
    top: `${a.top - b.top}px`,
    width: `${a.width}px`,
    height: `${Math.max(a.height, CELL_LINE + 4)}px`,
    fontSize: '11px',
    textAlign: cellAlignOf(table, row, col),
  }
}

function positionCell() {
  const edit = cell.value
  if (!edit) return
  cellStyle.value = buildCellStyle(edit.row, edit.col)
}

function commitCell() {
  const edit = cell.value
  if (!edit) return
  cell.value = null
  cellSelection.id = null
  cellSelection.row = -1
  cellSelection.col = -1
  setTableCell(edit.row, edit.col, cellText.value, props.node.id)
  refreshAfterDrag = true
  nextTick(() => {
    if (dragging) return
    refreshAfterDrag = false
    refresh(true)
  })
}

function cancelCell() {
  cell.value = null
  cellSelection.id = null
  cellSelection.row = -1
  cellSelection.col = -1
}

function onCellBlur() {
  commitCell()
}

function onCellKeyDown(event) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    commitCell()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    cancelCell()
  }
}

function startTableDrag(event, handle) {
  const model = currentModel()
  const table = model?.table
  if (!table) return
  const colWidths = Array.from({ length: table.cols }, (_, index) =>
    Math.max(36, Number(table.colWidths?.[index]) || 84)
  )
  const rowHeights = Array.from({ length: table.rows }, (_, index) =>
    Math.max(24, Number(table.rowHeights?.[index]) || 30)
  )
  const totalW = colWidths.reduce((sum, value) => sum + value, 0)
  const tableEl = editorRef.value
    ?.querySelector('[data-inline-media="table"] table')
  const shownW = Number.parseFloat(tableEl?.style.width) || totalW
  dragging = {
    kind: handle.dataset.tableHandle,
    index: Number(handle.dataset.index),
    x: event.clientX,
    y: event.clientY,
    scale: totalW > 0 ? Math.max(0.05, Math.min(1, shownW / totalW)) : 1,
    colWidths,
    rowHeights,
    // 拖拽开始时的文档快照：整个拖拽只落一条撤销记录。
    base: JSON.stringify(state.doc),
    recorded: false,
  }
  window.addEventListener('pointermove', onTableDragMove)
  window.addEventListener('pointerup', onTableDragEnd)
  window.addEventListener('pointercancel', onTableDragEnd)
}

function applyDragSize(patch) {
  const drag = dragging
  if (!drag) return
  const table = currentModel()?.table
  if (!table) return
  const changed = Object.keys(patch).some(
    (key) => JSON.stringify(table[key]) !== JSON.stringify(patch[key])
  )
  if (!changed) return
  if (!drag.recorded) {
    recordHistory(drag.base, props.node.id)
    drag.recorded = true
  }
  updateNodeTableLive(patch, props.node.id)
}

function onTableDragMove(event) {
  const drag = dragging
  if (!drag) return
  if (drag.kind === 'col') {
    const widths = [...drag.colWidths]
    const delta = (event.clientX - drag.x) / drag.scale
    const next = Math.max(36, Math.min(320, Math.round(drag.colWidths[drag.index] + delta)))
    widths[drag.index] = next
    widths[drag.index + 1] = Math.max(
      36,
      Math.min(320, drag.colWidths[drag.index + 1] - (next - drag.colWidths[drag.index]))
    )
    applyDragSize({ colWidths: widths })
    applyTableDom(widths, null, drag.scale)
  } else {
    const heights = [...drag.rowHeights]
    const delta = (event.clientY - drag.y) / drag.scale
    const next = Math.max(24, Math.min(160, Math.round(drag.rowHeights[drag.index] + delta)))
    heights[drag.index] = next
    heights[drag.index + 1] = Math.max(
      24,
      Math.min(160, drag.rowHeights[drag.index + 1] - (next - drag.rowHeights[drag.index]))
    )
    applyDragSize({ rowHeights: heights })
    applyTableDom(null, heights, drag.scale)
  }
}

function applyTableDom(widths, heights, scale = 1) {
  const span = editorRef.value?.querySelector('[data-inline-media="table"]')
  if (!span) return
  const table = currentModel()?.table
  if (!table) return
  const cols = (widths || table.colWidths).map((value) =>
    Math.max(12, Math.round(Number(value || 0) * scale))
  )
  const rows = (heights || table.rowHeights).map((value) =>
    Math.max(10, Math.round(Number(value || 0) * scale))
  )
  const totalW = cols.reduce((sum, value) => sum + value, 0)
  const totalH = rows.reduce((sum, value) => sum + value, 0)
  span.querySelectorAll('td').forEach((td) => {
    const row = Number(td.dataset.row)
    const col = Number(td.dataset.col)
    td.style.width = `${cols[col]}px`
    td.style.height = `${rows[row]}px`
  })
  const tableEl = span.querySelector('table')
  if (tableEl) {
    tableEl.style.width = `${totalW}px`
    tableEl.style.height = `${totalH}px`
  }
  let offset = 0
  for (let c = 1; c < cols.length; c += 1) {
    offset += Number(cols[c - 1] || 0)
    const handle = span.querySelector(`[data-table-handle="col"][data-index="${c - 1}"]`)
    if (handle) {
      handle.style.left = `${offset - 4}px`
      handle.style.height = `${totalH}px`
    }
  }
  offset = 0
  for (let r = 1; r < rows.length; r += 1) {
    offset += Number(rows[r - 1] || 0)
    const handle = span.querySelector(`[data-table-handle="row"][data-index="${r - 1}"]`)
    if (handle) {
      handle.style.top = `${offset - 4}px`
      handle.style.width = `${totalW}px`
    }
  }
}

function onTableDragEnd() {
  dragging = null
  window.removeEventListener('pointermove', onTableDragMove)
  window.removeEventListener('pointerup', onTableDragEnd)
  window.removeEventListener('pointercancel', onTableDragEnd)
  nextTick(() => {
    if (!cell.value) syncRich()
    refreshAfterDrag = false
    if (!cell.value) refresh(true)
  })
}

// 对齐变化时只更新行内样式，避免整段重建导致光标/输入法状态丢失。
function applyLineAlignDom() {
  const el = editorRef.value
  if (!el) return
  const model = currentModel()
  el.querySelectorAll('.outline-line').forEach((item) => {
    const index = Number(item.dataset.line)
    item.style.textAlign = lineAlignAt(model, Number.isFinite(index) ? index : 0)
  })
}

// 大纲固定左对齐，不再监听导图的段落对齐。

watch(structureKey, () => {
  if (dragging) return
  if (skipStructureRefresh) {
    skipStructureRefresh = false
    return
  }
  refresh(true)
  if (cell.value) nextTick(positionCell)
})

watch(
  () => `${props.node.text || ''}\u0000${props.node.rich || ''}`,
  () => {
    if (dragging || selfUpdate || composing) return
    refresh(true)
  }
)

onMounted(() => {
  nextTick(() => {
    refresh(true)
    if (typeof ResizeObserver === 'undefined' || !wrapRef.value) return
    let lastWidth = Math.round(wrapRef.value.clientWidth || 0)
    resizeObserver = new ResizeObserver(() => {
      if (composing) return
      const width = Math.round(wrapRef.value?.clientWidth || 0)
      if (!width || width === lastWidth) return
      lastWidth = width
      refresh(false)
    })
    resizeObserver.observe(wrapRef.value)
  })
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
  window.removeEventListener('pointermove', onTableDragMove)
  window.removeEventListener('pointerup', onTableDragEnd)
  window.removeEventListener('pointercancel', onTableDragEnd)
  if (cellSelection.id === props.node.id) {
    cellSelection.id = null
    cellSelection.row = -1
    cellSelection.col = -1
  }
})
</script>

<template>
  <div ref="wrapRef" class="outline-rich-wrap">
    <div
      ref="editorRef"
      class="outline-rich-editor"
      :data-node-id="node.id"
      :contenteditable="readonly ? 'false' : 'true'"
      spellcheck="false"
      :style="editorStyle"
      @focus="onFocus"
      @blur="onBlur"
      @input="onInput"
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
      @keydown="onKeyDown"
      @pointerdown="onPointerDown"
      @paste.prevent
      @drop.prevent
    ></div>
    <textarea
      v-if="cell"
      ref="cellInputRef"
      v-model="cellText"
      class="outline-cell-editor"
      spellcheck="false"
      :style="cellStyle"
      @keydown="onCellKeyDown"
      @blur="onCellBlur"
    ></textarea>
  </div>
</template>
