<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { splitRichLines, splitRichMedia } from '../model/rich'
import { resolveImageGroup } from '../model/layout'
import {
  cellSelection,
  findNode,
  pushHistory,
  recordHistory,
  removeNodeImage,
  removeNodeTable,
  select,
  selectImage,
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
const emit = defineEmits(['focus', 'enter', 'tab', 'remove-empty', 'reflow'])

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
  const size = Math.min(
    36,
    Math.max(10, Number(style.fontSize) || (props.depth === 0 ? 17 : 14))
  )
  const bold = typeof style.bold === 'boolean' ? style.bold : props.depth <= 1
  const lineSpacing = Math.min(2.6, Math.max(1, Number(style.lineSpacing) || 1.42))
  return {
    fontSize: `${size}px`,
    fontWeight: bold ? 700 : 500,
    fontStyle: style.italic ? 'italic' : 'normal',
    textDecoration: style.underline ? 'underline' : 'none',
    color: style.color || '',
    letterSpacing: `${Math.min(8, Math.max(-2, Number(style.letterSpacing) || 0))}px`,
    // 与导图一致，行高按节点字号固定为像素，行内字号变化不会撑开整行。
    lineHeight: `${Math.round(size * lineSpacing)}px`,
    // 具体行对齐由每个 .outline-line 的 text-align 控制，缺省回退到节点对齐。
    textAlign: lineAlignAt(props.node, 0),
  }
})

const tableSignature = computed(() => {
  const table = props.node.table
  return table
    ? `${table.rows}x${table.cols}:${JSON.stringify(table.aligns || null)}`
    : ''
})

const structureKey = computed(() => {
  const images = props.node.images || []
  const imageKey = images.map((item) => `${item.src?.length || 0}:${item.w}x${item.h}`).join(',')
  const focus = state.imageFocus.nodeId === props.node.id ? state.imageFocus.index : -1
  const size = `${props.node.imageLayout || 'vertical'}:${props.node.imageSize || 0}:${focus}`
  return `${props.node.id}|${imageKey}|${size}|${tableSignature.value}`
})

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

// 大纲表格同样要消费 valigns：单元格的 vertical-align 由它决定，与导图/导出一致。
function cellVAlignOf(table, row, col) {
  const value = table?.valigns?.[row]?.[col]
  return value === 'top' || value === 'bottom' ? value : 'middle'
}

function currentModel() {
  return findNode(props.node.id)?.node || props.node
}

function inlineImageHtml(node, avail) {
  const group = resolveImageGroup(node, { cap: props.depth === 0 ? 312 : 276 })
  if (!group.items.length) return ''
  // 行内可用宽度不足时整组等比收敛：统一尺寸（同宽/同高）与相对比例都不变。
  const scale = Math.min(1, Math.max(80, avail - 2) / Math.max(1, group.width))
  const gap = Math.max(2, Math.round(group.gap * scale))
  const focus = state.imageFocus.nodeId === node.id ? state.imageFocus.index : -1
  const images = group.items
    .map((item, index) => {
      const width = Math.max(8, Math.round(item.w * scale))
      const height = Math.max(8, Math.round(item.h * scale))
      const selected = index === focus ? ' is-selected' : ''
      return `<img class="outline-inline-image${selected}" data-image-index="${index}" src="${escapeHtml(item.src)}" alt="" draggable="false" style="width:${width}px;height:${height}px">`
    })
    .join('')
  const direction = group.layout === 'horizontal' ? 'row' : 'column'
  return `<span class="inline-media inline-media-image inline-media-group" data-inline-media="image" data-node-id="${escapeHtml(node.id)}" data-image-layout="${group.layout}" contenteditable="false" style="flex-direction:${direction};gap:${gap}px">${images}</span>`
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
      const text = String(table.cells?.[r]?.[c] ?? '')
      const rich = String(table.cellHtml?.[r]?.[c] ?? '')
      // 表格单元格与导图一致：优先按富文本行渲染，保证加粗/字号等格式正确显示。
      const content = rich
        ? splitRichLines(rich)
            .map((line) => `<div>${line || '<br>'}</div>`)
            .join('')
        : escapeHtml(text)
      cells += `<td data-inline-cell="1" data-node-id="${escapeHtml(node.id)}" data-row="${r}" data-col="${c}" style="width:${widths[c]}px;height:${heights[r]}px;font-size:${fontSize}px;text-align:${cellAlignOf(table, r, c)};vertical-align:${cellVAlignOf(table, r, c)}">${content}</td>`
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
  // 与导图的对齐数据同步，但大纲默认左对齐：只有用户显式设置过 center/right 才沿用。
  const paragraph = node?.paragraphs?.[index]
  if (paragraph?.alignExplicit === true) {
    return paragraph.align === 'center' || paragraph.align === 'right' ? paragraph.align : 'left'
  }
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

// 记录/恢复编辑器内的字符偏移，外层刷新 DOM 时不再把光标重置到末尾。
function captureCaret(el) {
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount || !el) return null
  const range = selection.getRangeAt(0)
  if (!el.contains(range.startContainer)) return null
  const before = document.createRange()
  before.selectNodeContents(el)
  before.setEnd(range.startContainer, range.startOffset)
  const start = before.toString().length
  return { start, end: start + range.toString().length }
}

function pointAtOffset(el, offset) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let remaining = Math.max(0, offset)
  let last = null
  while (walker.nextNode()) {
    const node = walker.currentNode
    if (node.parentElement?.closest?.('[data-inline-media]')) continue
    const length = node.nodeValue?.length || 0
    if (remaining <= length) return { node, offset: remaining }
    remaining -= length
    last = node
  }
  return last ? { node: last, offset: last.nodeValue.length } : null
}

function restoreCaret(el, caret) {
  if (!caret) return false
  const start = pointAtOffset(el, caret.start)
  if (!start) return false
  const end = caret.end > caret.start ? pointAtOffset(el, caret.end) : start
  const range = document.createRange()
  range.setStart(start.node, start.offset)
  range.setEnd((end || start).node, (end || start).offset)
  const selection = window.getSelection()
  if (!selection) return false
  selection.removeAllRanges()
  selection.addRange(range)
  return true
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
  const caret = hadFocus ? captureCaret(el) : null
  el.innerHTML = buildHtml(currentModel(), availableWidth())
  if (hadFocus) {
    nextTick(() => {
      // 优先恢复到刷新前的位置；恢复失败才退回末尾，避免任何重排都让光标跳行。
      if (!restoreCaret(el, caret)) focusEditorAtEnd()
    })
  }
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
  // 只有完全空内容才补占位名；纯空格是用户输入，不能被覆盖。
  if (model.text === '' && !model.image && !model.table) {
    setNodeTextLive(model.id, '未命名主题')
  }
  nextTick(() => {
    if (!cell.value && document.activeElement !== editorRef.value) {
      refresh(true)
      // 提交后让外层重新测量一次行高/媒体尺寸，避免同一字号显示大小不一致。
      emit('reflow')
    }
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

// 大纲编辑器内的有效选区；格式栏按钮用 mousedown.prevent 保住了焦点，选区通常仍在。
function inlineSelection() {
  const el = editorRef.value
  if (!el) return null
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount) return null
  const range = selection.getRangeAt(0)
  if (!el.contains(range.commonAncestorContainer)) return null
  return { el, selection }
}

// 记录最近一次本行内的选区；移动端点击格式栏偶尔会丢焦点，用它恢复。
let lastRange = null

function saveRange() {
  if (document.activeElement !== editorRef.value) return
  const found = inlineSelection()
  if (found) lastRange = found.selection.getRangeAt(0).cloneRange()
}

function restoreRange(el) {
  if (!lastRange || !el?.contains(lastRange.commonAncestorContainer)) return false
  const selection = window.getSelection()
  if (!selection) return false
  selection.removeAllRanges()
  selection.addRange(lastRange)
  return true
}

// 把 execCommand 生成的字号标签替换成带 px 的 span，sanitizeRich 才会保留字号。
function replaceFontSizeTags(size) {
  const el = editorRef.value
  if (!el) return
  el.querySelectorAll('font[size]').forEach((font) => {
    const span = document.createElement('span')
    span.style.fontSize = `${size}px`
    while (font.firstChild) span.appendChild(font.firstChild)
    font.replaceWith(span)
  })
}

/**
 * 大纲行内格式：与导图节点的编辑期行为保持一致。
 * bold/italic/underline/color 作用于当前选区，size 仅在存在选区时生效。
 */
function applyInlineFormat(type, value) {
  if (props.readonly) return false
  let found = inlineSelection()
  if (!found && editorRef.value && restoreRange(editorRef.value)) found = inlineSelection()
  if (!found) return false
  const { selection } = found
  if (type === 'size') {
    if (selection.isCollapsed) return false
    // 用 font 标签临时承载选区，再换成带 px 的 span（富文本白名单只保留 px 字号）。
    document.execCommand('styleWithCSS', false, false)
    document.execCommand('fontSize', false, '7')
    replaceFontSizeTags(value)
    syncRich()
    return true
  }
  if (type === 'color') {
    if (selection.isCollapsed) return false
    document.execCommand('styleWithCSS', false, true)
    document.execCommand('foreColor', false, value)
    syncRich()
    return true
  }
  if (type === 'bold' || type === 'italic' || type === 'underline') {
    // 无选区时交给外层切换整节点样式，与导图编辑器的整节点行为一致。
    if (selection.isCollapsed) return false
    document.execCommand(type, false)
    syncRich()
    return true
  }
  return false
}

// 行内撤销/重做沿用浏览器原生历史，保证光标不跳行；结果再同步回节点富文本。
function runHistory(command) {
  if (props.readonly || composing) return
  document.execCommand(command)
  syncRich()
  nextTick(() => emit('reflow'))
}

// 提交或行数变化后按最新宽度重新排版；不在用户输入时重建 DOM，避免光标跳动。
function remeasure() {
  if (composing) return
  if (document.activeElement === editorRef.value) return
  refresh(true)
}

defineExpose({ applyInlineFormat, remeasure })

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
  if (type === 'image') removeNodeImage(props.node.id, 0)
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
  if (model.image) removeNodeImage(props.node.id, 0)
  if (model.table) removeNodeTable(props.node.id)
  el.focus()
  setCaretAt(el, el.childNodes.length)
  syncRich()
}

function onKeyDown(event) {
  if (props.readonly) return
  if (event.isComposing || event.keyCode === 229) return
  const mod = event.metaKey || event.ctrlKey
  if (mod && !event.altKey) {
    const key = event.key.toLowerCase()
    // 与导图编辑器一致的行内格式快捷键。
    if (key === 'b' || key === 'i' || key === 'u') {
      event.preventDefault()
      applyInlineFormat(key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'underline')
      return
    }
    if (key === 'z') {
      event.preventDefault()
      runHistory(event.shiftKey ? 'redo' : 'undo')
      return
    }
    if (key === 'y') {
      event.preventDefault()
      runHistory('redo')
      return
    }
  }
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
  const target = event.target
  if (!(target instanceof Element)) return
  if (!editorRef.value?.contains(target)) return
  // 大纲里的多张图片：点击任意一张即选中它，图片工具随后只作用于这张。
  const image = target.closest('.outline-inline-image')
  if (image) {
    const model = currentModel()
    const index = Number(image.dataset.imageIndex)
    if (model && Number.isFinite(index)) {
      event.preventDefault()
      event.stopPropagation()
      select(model.id)
      selectImage(model.id, index)
    }
    return
  }
  if (props.readonly) return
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
    emit('reflow')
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
    emit('reflow')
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

// 段落对齐只改属性不改 text/rich，单独监听后直接更新 DOM 的 text-align。
// 一并比较“是否显式设置”，否则默认居中段落首次手动设为居中时不会刷新。
const alignSignature = computed(() =>
  (props.node.paragraphs || [])
    .map((item) => `${item.align || ''}:${item.alignExplicit === true ? 1 : 0}`)
    .join('|')
)

watch(alignSignature, () => {
  if (composing) return
  applyLineAlignDom()
})

// 垂直对齐只改 valigns，不动 text/rich：同样直接改 DOM 上单元格的 vertical-align，
// 免得整块表格重建把光标和单元格编辑框踢掉。
function applyCellVAlignDom() {
  const el = editorRef.value
  const model = currentModel()
  if (!el || !model?.table) return
  el.querySelectorAll('[data-inline-cell]').forEach((td) => {
    const row = Number(td.dataset.row)
    const col = Number(td.dataset.col)
    if (!Number.isFinite(row) || !Number.isFinite(col)) return
    td.style.verticalAlign = cellVAlignOf(model.table, row, col)
  })
}

watch(
  () => JSON.stringify(props.node.table?.valigns || null),
  () => {
    if (composing) return
    applyCellVAlignDom()
  }
)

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
    // 编辑中 DOM 就是内容源，不能再按 store 重建，否则光标会被重置到末尾。
    if (document.activeElement === editorRef.value) return
    refresh(true)
  }
)

onMounted(() => {
  document.addEventListener('selectionchange', saveRange)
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
  document.removeEventListener('selectionchange', saveRange)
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
