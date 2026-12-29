<script setup>
import { useEditor } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import Underline from '@tiptap/extension-underline'
import TextStyle from '@tiptap/extension-text-style'
import Color from '@tiptap/extension-color'
import Highlight from '@tiptap/extension-highlight'
import TextAlign from '@tiptap/extension-text-align'
import { Table } from '@tiptap/extension-table'
import { TableRow } from '@tiptap/extension-table-row'
import { TableHeader } from '@tiptap/extension-table-header'
import { TableCell } from '@tiptap/extension-table-cell'
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { FontSize } from '../editor/FontSize'
import { splitRichLines } from '../model/rich'
import { editorActions, editorState, resetEditorState } from '../editor/bridge'
import { t } from '../i18n'

// 行高属于节点表格的持久化尺寸，额外挂在表格行上，保证进出编辑态尺寸一致。
const NodeTableRow = TableRow.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      rowHeight: {
        default: null,
        parseHTML: (element) => {
          const value = Number.parseFloat(element.style.height)
          return Number.isFinite(value) ? value : null
        },
        renderHTML: (attributes) =>
          attributes.rowHeight ? { style: `height:${attributes.rowHeight}px` } : {},
      },
    }
  },
})

// 单元格垂直对齐也要能在编辑态里保留，否则进出一次编辑就被重置回居中。
const NodeTableCell = TableCell.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      valign: {
        default: null,
        parseHTML: (element) => element.style.verticalAlign || null,
        renderHTML: (attributes) =>
          attributes.valign ? { style: `vertical-align:${attributes.valign}` } : {},
      },
    }
  },
})

const emit = defineEmits(['update', 'measure', 'commit', 'cancel', 'blur', 'history', 'style', 'cell'])

const root = ref(null)
// 编辑器的挂载点：ProseMirror DOM 只在这里挂载一次，重渲染不搬动它，光标不会被重置。
const mountEl = ref(null)
let lastPayload = null
let loading = false
let composing = false
let measureTimer = 0
// 编辑器长在节点卡片里，卡片层统一做缩放：
// 内容本身按场景坐标排版，浏览器测得的屏幕尺寸需要除以缩放系数才能还原成场景坐标。
let viewScale = 1
// 装载时的节点级样式；用于判断行内格式是否需要回写节点基础样式。
let baseStyle = {}
// 最近一次非空选区：工具栏按下时若编辑器已失焦，用它恢复选区，保证格式只作用于选中文字。
let lastTextSelection = null
// 用户手动拖拽过的行高（节点坐标系）；读取表格时优先用它们，避免测量误差把行高改回去。
const rowHeightOverrides = new Map()
// 每行底边上的行高拖拽句柄（相对编辑浮层定位）。
const rowHandles = ref([])
let rowDrag = null
let rowDragFlushTimer = 0
// 每条列分界线上的列宽拖拽句柄（相对编辑浮层定位）。
const colHandles = ref([])
let colDrag = null
let colDragFlushTimer = 0

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/\n/g, ' ')
}

function normalizeAlign(value) {
  // 默认左对齐：没有显式设置过的段落一律靠左，与画布/导出保持一致。
  return value === 'center' || value === 'right' ? value : 'left'
}

function normalizeVAlign(value) {
  return value === 'top' || value === 'bottom' ? value : 'middle'
}

function applyBaseMarks(html, style = {}) {
  if (!html || html === '<br>') return html
  let output = html
  if (style.color) output = `<span style="color:${escapeAttr(style.color)}">${output}</span>`
  if (style.underline) output = `<u>${output}</u>`
  if (style.italic) output = `<em>${output}</em>`
  if (style.bold) output = `<strong>${output}</strong>`
  return output
}

function applyHighlightRanges(html, start, length, ranges) {
  if (!html || !length || !ranges?.length) return html
  const relevant = ranges
    .map(([a, b]) => [Math.max(start, a), Math.min(start + length, b)])
    .filter(([a, b]) => b > a)
  if (!relevant.length) return html
  const holder = document.createElement('div')
  holder.innerHTML = html
  const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT)
  const nodes = []
  while (walker.nextNode()) nodes.push(walker.currentNode)
  let cursor = start
  for (const node of nodes) {
    const text = node.nodeValue || ''
    if (!text) continue
    const nodeStart = cursor
    cursor += text.length
    if (!relevant.some(([a, b]) => b > nodeStart && a < cursor)) continue
    const cuts = new Set([0, text.length])
    for (const [a, b] of relevant) {
      cuts.add(Math.max(0, a - nodeStart))
      cuts.add(Math.min(text.length, b - nodeStart))
    }
    const points = [...cuts].sort((a, b) => a - b)
    const fragment = document.createDocumentFragment()
    for (let index = 0; index < points.length - 1; index += 1) {
      const from = points[index]
      const to = points[index + 1]
      if (to <= from) continue
      const value = text.slice(from, to)
      const marked = relevant.some(([a, b]) => nodeStart + from >= a && nodeStart + to <= b)
      if (marked) {
        const mark = document.createElement('mark')
        mark.textContent = value
        fragment.appendChild(mark)
      } else {
        fragment.appendChild(document.createTextNode(value))
      }
    }
    node.parentNode?.replaceChild(fragment, node)
  }
  return holder.innerHTML
}

function buildContent(paragraphs, highlightRanges, nodeStyle = {}, table = null, scale = 1) {
  const list =
    Array.isArray(paragraphs) && paragraphs.length
      ? paragraphs
      : [{ text: '', align: nodeStyle.align, html: '' }]
  let offset = 0
  const html = list
    .map((paragraph, index) => {
      if (index) offset += 1
      const text = String(paragraph.text ?? '')
      const start = offset
      offset += text.length
      // 只有显式设置过的段落对齐才生效，其余跟随节点默认（左对齐）。
      const align = normalizeAlign(
        paragraph?.alignExplicit === true && paragraph.align ? paragraph.align : nodeStyle.align
      )
      let html = paragraph.html || escapeHtml(text)
      html = applyHighlightRanges(html, start, text.length, highlightRanges)
      html = applyBaseMarks(html, nodeStyle)
      // 空段落必须保持为 <p></p>；写成 <br> 会被 ProseMirror 解析成 hardBreak，凭空多出一行。
      if (!text && /^(?:<br\s*\/?>)*$/i.test(html)) html = ''
      if (!html) html = ''
      return `<p style="text-align:${align}">${html}</p>`
    })
    .join('')
  return `${html}${buildTableHtml(table, scale)}`
}

function buildTableHtml(table, scale) {
  if (!table || !table.rows || !table.cols) return ''
  const factor = Number(scale) || 1
  let rows = ''
  for (let r = 0; r < table.rows; r += 1) {
    let cells = ''
    for (let c = 0; c < table.cols; c += 1) {
      // 表格单元格仍以居中为默认，不受节点文字默认左对齐影响。
      const align = normalizeAlign(table.aligns?.[r]?.[c] || 'center')
      const valign = normalizeVAlign(table.valigns?.[r]?.[c])
      const rich = table.cellHtml?.[r]?.[c] || ''
      const text = String(table.cells?.[r]?.[c] ?? '')
      const lines = rich ? splitRichLines(rich) : text.split('\n')
      const source = lines.length ? lines : ['']
      const paragraphs = source
        .map((line) => `<p style="text-align:${align}">${line || ''}</p>`)
        .join('')
      cells += `<td colwidth="${Math.round((table.colWidths?.[c] || 84) * factor)}" style="vertical-align:${valign}">${
        paragraphs || '<p></p>'
      }</td>`
    }
    const height = Math.round((table.rowHeights?.[r] || 30) * factor)
    rows += `<tr style="height:${height}px">${cells}</tr>`
  }
  return `<table><tbody>${rows}</tbody></table>`
}

function readCellContent(cell) {
  const lines = []
  cell.forEach((block) => {
    if (block.type.name !== 'paragraph') return
    let line = { text: '', html: '' }
    const flush = () => {
      lines.push(line)
      line = { text: '', html: '' }
    }
    block.forEach((child) => {
      if (child.type.name === 'hardBreak') {
        flush()
        return
      }
      if (!child.isText) return
      const text = child.text || ''
      let html = escapeHtml(text)
      let formatted = false
      for (const mark of child.marks || []) {
        const name = mark.type.name
        if (name === 'bold') {
          html = `<strong>${html}</strong>`
          formatted = true
        } else if (name === 'italic') {
          html = `<em>${html}</em>`
          formatted = true
        } else if (name === 'underline') {
          html = `<u>${html}</u>`
          formatted = true
        } else if (name === 'textStyle') {
          const styles = []
          if (mark.attrs?.color) styles.push(`color:${escapeAttr(mark.attrs.color)}`)
          if (mark.attrs?.fontSize) styles.push(`font-size:${escapeAttr(mark.attrs.fontSize)}`)
          if (styles.length) {
            html = `<span style="${styles.join(';')}">${html}</span>`
            formatted = true
          }
        } else if (name === 'highlight') {
          html = `<mark>${html}</mark>`
          formatted = true
        }
      }
      line.text += text
      line.html += formatted ? html : escapeHtml(text)
      if (formatted) line.formatted = true
    })
    flush()
  })
  // 去掉末尾多余空行（ProseMirror 单元格末尾常带占位空段）。
  while (lines.length > 1) {
    const last = lines[lines.length - 1]
    if (last.text || last.html) break
    lines.pop()
  }
  if (!lines.length) lines.push({ text: '', html: '' })
  return {
    text: lines.map((line) => line.text).join('\n'),
    html: lines.some((line) => line.formatted)
      ? lines.map((line) => line.html).join('<br>')
      : '',
  }
}

function readTable(editor) {
  if (!editor) return null
  let tableNode = null
  editor.state.doc.forEach((node) => {
    if (!tableNode && node.type.name === 'table') tableNode = node
  })
  if (!tableNode) return null
  const rows = tableNode.childCount
  let cols = 0
  tableNode.firstChild?.forEach((cell) => {
    cols += Number(cell.attrs?.colspan) || 1
  })
  if (!rows || !cols) return null
  const cells = []
  const cellHtml = []
  const aligns = []
  const valigns = []
  tableNode.forEach((row) => {
    const rowCells = []
    const rowHtml = []
    const rowAligns = []
    const rowVAligns = []
    row.forEach((cell) => {
      const content = readCellContent(cell)
      const align = normalizeAlign(cell.firstChild?.attrs?.textAlign || 'center')
      const valign = normalizeVAlign(cell.attrs?.valign)
      const repeat = Math.max(1, Number(cell.attrs?.colspan) || 1)
      for (let index = 0; index < repeat; index += 1) {
        rowCells.push(content.text)
        rowHtml.push(content.html)
        rowAligns.push(align)
        rowVAligns.push(valign)
      }
    })
    while (rowCells.length < cols) {
      rowCells.push('')
      rowHtml.push('')
      rowAligns.push('center')
      rowVAligns.push('middle')
    }
    cells.push(rowCells.slice(0, cols))
    cellHtml.push(rowHtml.slice(0, cols))
    aligns.push(rowAligns.slice(0, cols))
    valigns.push(rowVAligns.slice(0, cols))
  })
  while (cells.length < rows) {
    cells.push(Array.from({ length: cols }, () => ''))
    cellHtml.push(Array.from({ length: cols }, () => ''))
    aligns.push(Array.from({ length: cols }, () => 'center'))
    valigns.push(Array.from({ length: cols }, () => 'middle'))
  }
  const dom = editor.view.dom
  const colWidths = []
  const firstCells = dom.querySelectorAll('table tr:first-child > td, table tr:first-child > th')
  firstCells.forEach((cell, index) => {
    if (index >= cols) return
    colWidths[index] = Math.round(cell.getBoundingClientRect().width / viewScale) || 84
  })
  const rowHeights = []
  const rowDoms = dom.querySelectorAll('table tr')
  rowDoms.forEach((row, index) => {
    if (index >= rows) return
    rowHeights[index] = Math.round(row.getBoundingClientRect().height / viewScale) || 30
  })
  // 手动拖拽过的行高以拖拽结果为准，保证保存的数据与用户操作一致。
  for (const [index, value] of rowHeightOverrides) {
    if (index < rows) rowHeights[index] = value
  }
  for (let index = 0; index < cols; index += 1) {
    if (!colWidths[index]) colWidths[index] = 84
  }
  for (let index = 0; index < rows; index += 1) {
    if (!rowHeights[index]) rowHeights[index] = 30
  }
  return { rows, cols, cells, cellHtml, colWidths, rowHeights, aligns, valigns }
}

function readPayload(editor) {
  if (!editor) return { paragraphs: [], highlightRanges: [] }
  const blocks = []
  editor.state.doc.forEach((paragraph) => {
    if (paragraph.type.name !== 'paragraph') return
    const align = normalizeAlign(paragraph.attrs?.textAlign)
    const lines = [{ text: '', html: '', formatted: false, highlights: [] }]
    paragraph.forEach((child) => {
      if (child.type.name === 'hardBreak') {
        lines.push({ text: '', html: '', formatted: false, highlights: [] })
        return
      }
      if (!child.isText) return
      const line = lines[lines.length - 1]
      const text = child.text || ''
      const localStart = line.text.length
      line.text += text
      let html = escapeHtml(text)
      let formatted = false
      let highlighted = false
      for (const mark of child.marks || []) {
        const name = mark.type.name
        if (name === 'bold') {
          html = `<strong>${html}</strong>`
          formatted = true
        } else if (name === 'italic') {
          html = `<em>${html}</em>`
          formatted = true
        } else if (name === 'underline') {
          html = `<u>${html}</u>`
          formatted = true
        } else if (name === 'textStyle') {
          const styles = []
          if (mark.attrs?.color) styles.push(`color:${escapeAttr(mark.attrs.color)}`)
          if (mark.attrs?.fontSize) styles.push(`font-size:${escapeAttr(mark.attrs.fontSize)}`)
          if (styles.length) {
            html = `<span style="${styles.join(';')}">${html}</span>`
            formatted = true
          }
        } else if (name === 'highlight') {
          highlighted = true
        }
      }
      line.html += html
      line.formatted = line.formatted || formatted
      if (highlighted) line.highlights.push([localStart, localStart + text.length])
    })
    for (const line of lines) {
      blocks.push({
        text: line.text,
        html: line.formatted ? line.html : '',
        align,
        highlights: line.highlights,
      })
    }
  })
  if (!blocks.length) blocks.push({ text: '', html: '', align: 'left', highlights: [] })

  const ranges = []
  let globalOffset = 0
  blocks.forEach((block, index) => {
    if (index) globalOffset += 1
    for (const [start, end] of block.highlights) {
      if (end > start) ranges.push([globalOffset + start, globalOffset + end])
    }
    globalOffset += block.text.length
  })
  return {
    paragraphs: blocks.map(({ text, html, align }) => ({ text, html, align })),
    highlightRanges: ranges,
    table: readTable(editor),
  }
}

let payloadSource = null

function updateFormatState() {
  const editor = payloadSource
  if (!editor) return
  const selection = editor.state.selection
  const paragraph = selection.$from?.parent
  // 选区跨格式时按整个选区判断：只有全部文字都带该标记，按钮才高亮。
  editorState.bold = selectionHasMark(editor, 'bold')
  editorState.italic = selectionHasMark(editor, 'italic')
  editorState.underline = selectionHasMark(editor, 'underline')
  const textStyle = editor.getAttributes('textStyle') || {}
  editorState.color = textStyle.color || ''
  editorState.fontSize = textStyle.fontSize || ''
  editorState.align = normalizeAlign(paragraph?.attrs?.textAlign)
  editorState.highlight = editor.isActive('highlight')
  editorState.canUndo = editor.can().undo()
  editorState.canRedo = editor.can().redo()
}

/** 整节点文本范围（不含末尾表格），用于“未选中文字时格式作用于整个节点”。 */
function nodeTextRange(editor) {
  let from = -1
  let to = -1
  editor.state.doc.forEach((node, offset) => {
    if (node.type.name !== 'paragraph') return
    if (from < 0) from = offset + 1
    to = offset + 1 + node.content.size
  })
  return from < 0 || to <= from ? null : { from, to }
}

/** 当前光标 / 选区是否带某个行内标记；选区里只要有一段没带就算未命中。 */
function rangeHasMarkAll(editor, name, from, to) {
  const type = editor.schema.marks[name]
  if (!type || to <= from) return false
  let seen = false
  let all = true
  editor.state.doc.nodesBetween(from, to, (node) => {
    if (!node.isText || !node.text) return true
    seen = true
    if (!type.isInSet(node.marks)) all = false
    return true
  })
  return seen && all
}

function selectionHasMark(editor, name) {
  const { from, to, empty } = editor.state.selection
  if (empty) return editor.isActive(name)
  return rangeHasMarkAll(editor, name, from, to)
}

/**
 * 工具栏按下时编辑器可能已失焦并丢掉选中的一段文字；
 * 此时恢复最近一次非空选区，避免格式被当成“无选区”而作用到整段/整节点。
 */
function ensureFormatSelection(editor) {
  if (!editor.state.selection.empty || editor.view.hasFocus() || !lastTextSelection) return
  editor.chain().focus().setTextSelection(lastTextSelection).run()
}

const MARK_COMMANDS = {
  bold: { set: 'setBold', unset: 'unsetBold' },
  italic: { set: 'setItalic', unset: 'unsetItalic' },
  underline: { set: 'setUnderline', unset: 'unsetUnderline' },
}

/**
 * 加粗/倾斜/下划线：有选区只作用于选区，没有选区则作用于整个节点的文字。
 * 返回本次是“加上”还是“去掉”，以及是否整节点操作。
 */
function applyTextMark(type) {
  const editor = instance.value
  const commands = MARK_COMMANDS[type]
  if (!editor || !commands) return null
  const selection = editor.state.selection
  if (!selection.empty) {
    const allMarked = selectionHasMark(editor, type)
    editor.chain().focus()[allMarked ? commands.unset : commands.set]().run()
    return { applied: !allMarked, wholeNode: false }
  }
  const range = nodeTextRange(editor)
  if (!range) {
    const allMarked = editor.isActive(type)
    editor.chain().focus()[allMarked ? commands.unset : commands.set]().run()
    return { applied: !allMarked, wholeNode: true }
  }
  const allMarked = rangeHasMarkAll(editor, type, range.from, range.to)
  const caret = selection.from
  editor
    .chain()
    .focus()
    .setTextSelection(range)
    [allMarked ? commands.unset : commands.set]()
    .setTextSelection(Math.min(Math.max(caret, range.from), range.to))
    .run()
  return { applied: !allMarked, wholeNode: true }
}

// 光标在表格内时显示的表格操作条。
// 它 teleport 到不缩放的浮层里，坐标用屏幕像素测量表格矩形，
// 所以缩放/平移时尺寸恒定、位置仍贴着表格，不会被卡片层压小或裁掉。
const tableMenu = ref({ visible: false, left: 0, top: 0 })
const tableBarRef = ref(null)
const TABLE_BAR_GAP = 8
const TABLE_BAR_MARGIN = 8
let menuRaf = 0
let lastEditorRect = null

function hideTableMenu() {
  if (tableMenu.value.visible) tableMenu.value = { ...tableMenu.value, visible: false }
  lastEditorRect = null
}

/** 按表格的屏幕矩形定位操作条：左边界对齐表格，垂直贴在表格上边缘外侧。 */
function measureTableMenu() {
  const editor = instance.value
  const table = editor && !loading && editor.isActive('table')
    ? editor.view.dom.querySelector('table')
    : null
  if (!table) {
    hideTableMenu()
    return
  }
  const rect = table.getBoundingClientRect()
  if (!rect.width) {
    hideTableMenu()
    return
  }
  const bar = tableBarRef.value
  const barW = bar?.offsetWidth || 250
  const barH = bar?.offsetHeight || 30
  const viewportW = window.innerWidth
  const viewportH = window.innerHeight
  const maxLeft = Math.max(TABLE_BAR_MARGIN, viewportW - barW - TABLE_BAR_MARGIN)
  // 水平：默认与表格左边界对齐；右侧放不下时改为以表格为中心（允许溢出卡片，但不压缩按钮）。
  let left = rect.left
  if (left + barW > viewportW - TABLE_BAR_MARGIN) {
    left = rect.left + rect.width / 2 - barW / 2
  }
  left = Math.min(Math.max(TABLE_BAR_MARGIN, left), maxLeft)
  // 垂直：贴在表格上边缘之外；上方确实没有空间时才落到表格下方，避免压住首行。
  let top = rect.top - barH - TABLE_BAR_GAP
  if (top < TABLE_BAR_MARGIN) {
    const below = rect.bottom + TABLE_BAR_GAP
    top =
      below + barH <= viewportH - TABLE_BAR_MARGIN
        ? below
        : Math.max(TABLE_BAR_MARGIN, Math.min(top, viewportH - barH - TABLE_BAR_MARGIN))
  }
  const next = { visible: true, left: Math.round(left), top: Math.round(top) }
  const current = tableMenu.value
  if (
    !current.visible ||
    Math.abs(current.left - next.left) > 0.5 ||
    Math.abs(current.top - next.top) > 0.5
  ) {
    tableMenu.value = next
  }
}

// 编辑中允许平移/缩放，操作条在浮层里不会跟着 transform 走，用 rAF 跟随表格矩形。
function followTableMenu() {
  menuRaf = 0
  if (!tableMenu.value.visible) return
  const rootRect = root.value?.getBoundingClientRect()
  const moved =
    !rootRect ||
    !lastEditorRect ||
    Math.abs(rootRect.left - lastEditorRect.left) > 0.5 ||
    Math.abs(rootRect.top - lastEditorRect.top) > 0.5 ||
    Math.abs(rootRect.width - lastEditorRect.width) > 0.5
  if (moved && rootRect) {
    lastEditorRect = { left: rootRect.left, top: rootRect.top, width: rootRect.width }
    measureTableMenu()
  }
  if (tableMenu.value.visible) menuRaf = requestAnimationFrame(followTableMenu)
}

function updateTableMenu() {
  measureTableMenu()
  if (!tableMenu.value.visible) return
  // 首帧还没有 bar 的实测宽高，渲染出来后再校正一次位置。
  nextTick(measureTableMenu)
  if (!menuRaf) menuRaf = requestAnimationFrame(followTableMenu)
}

function stopTableMenuFollow() {
  if (menuRaf) cancelAnimationFrame(menuRaf)
  menuRaf = 0
  lastEditorRect = null
}

function runTableCommand(command) {
  const editor = instance.value
  if (!editor || !editor.can()[command]) return
  // 增删行列会打乱行下标，之前手动改过的行高不再对应当前行。
  rowHeightOverrides.clear()
  editor.chain().focus()[command]().run()
  flushPayload()
  nextTick(() => {
    updateRowHandles()
    updateColHandles()
    updateTableMenu()
  })
}

/**
 * 光标所在单元格（行/列）。工具面板的「第 X 行 · 第 Y 列」与对齐高亮读 tableFocus，
 * 光标一动就抛出去，面板打开时显示的是光标真正停留的那一格。
 */
let lastCellKey = ''

function caretCell(editor) {
  const { $from } = editor.state.selection
  let cellDepth = -1
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const name = $from.node(depth).type.name
    if (name === 'tableCell' || name === 'tableHeader') {
      cellDepth = depth
      break
    }
  }
  if (cellDepth < 2) return null
  const tableDepth = cellDepth - 2
  const rowDepth = cellDepth - 1
  const row = $from.index(tableDepth)
  const cellIndex = $from.index(rowDepth)
  let col = 0
  $from.node(rowDepth).forEach((cell, offset, index) => {
    if (index < cellIndex) col += Number(cell.attrs?.colspan) || 1
  })
  return { row, col }
}

function syncCaretCell(editor) {
  const next = editor ? caretCell(editor) : null
  const key = next ? `${next.row}:${next.col}` : ''
  if (key === lastCellKey) return
  lastCellKey = key
  emit('cell', next)
}

function measureNow(user) {
  clearTimeout(measureTimer)
  measureTimer = 0
  const element = root.value
  if (!element) {
    emit('measure', { w: 0, h: 0, user })
    return
  }
  const content = element.querySelector('.ProseMirror') || element
  updateRowHandles()
  updateColHandles()
  // ProseMirror 默认 width:100%，直接量 offsetWidth 永远等于旧卡片宽度，删字后无法收缩。
  // 先临时切到 max-content 量出内容真实宽度，再还原量高度，确保增删文字/表格/行高都能双向自适应。
  const prevWidth = content.style.width
  content.style.width = 'max-content'
  const width = Math.max(content.offsetWidth, content.scrollWidth)
  content.style.width = prevWidth
  emit('measure', {
    w: width,
    h: Math.max(content.offsetHeight, content.scrollHeight),
    user,
  })
}

// 输入过程中节流测量，避免每个字符都触发整图重排；输入结束后再落定。
function scheduleMeasure(user = true) {
  if (measureTimer) clearTimeout(measureTimer)
  measureTimer = setTimeout(() => measureNow(user), user ? 16 : 0)
}

function tableRowElements() {
  const rootEl = root.value
  if (!rootEl) return []
  return [...rootEl.querySelectorAll('.ProseMirror table tr')]
}

/** 把行高拖拽句柄贴到每一行底边上；行数变化或滚动/缩放后都要重算。 */
function updateRowHandles() {
  const rootEl = root.value
  const rows = rootEl ? tableRowElements() : []
  if (!rootEl || !rows.length) {
    if (rowHandles.value.length) rowHandles.value = []
    return
  }
  const rootRect = rootEl.getBoundingClientRect()
  const scale = viewScale || 1
  rowHandles.value = rows.map((row, index) => {
    const rect = row.getBoundingClientRect()
    return {
      index,
      left: Math.round((rect.left - rootRect.left) / scale),
      top: Math.round((rect.bottom - rootRect.top) / scale) - 4,
      width: Math.round(rect.width / scale),
    }
  })
}

function currentRowHeights() {
  const heights = []
  tableRowElements().forEach((row, index) => {
    const override = rowHeightOverrides.get(index)
    if (override) {
      heights[index] = override
      return
    }
    // 样式上的行高已经是场景坐标；只有实测尺寸需要除以缩放系数。
    const explicit = Number.parseFloat(row.style.height)
    const value = Number.isFinite(explicit)
      ? explicit
      : row.getBoundingClientRect().height / (viewScale || 1)
    heights[index] = Math.round(value) || 30
  })
  return heights
}

function startRowResize(event, index) {
  if (loading || rowDrag) return
  const row = tableRowElements()[index]
  if (!row) return
  event.preventDefault()
  event.stopPropagation()
  rowDrag = { index, startY: event.clientY, heights: currentRowHeights() }
  window.addEventListener('pointermove', onRowResizeMove)
  window.addEventListener('pointerup', onRowResizeEnd)
  window.addEventListener('pointercancel', onRowResizeEnd)
}

function onRowResizeMove(event) {
  const drag = rowDrag
  if (!drag) return
  const row = tableRowElements()[drag.index]
  if (!row) return
  const scale = viewScale || 1
  const delta = (event.clientY - drag.startY) / scale
  const next = clampNumber(Math.round((drag.heights[drag.index] || 30) + delta), 24, 160)
  row.style.height = `${next}px`
  rowHeightOverrides.set(drag.index, next)
  updateRowHandles()
  // 拖动中节流写回节点数据：卡片随行高一起变化，但整段拖拽只产生一条全局记录。
  if (rowDragFlushTimer) return
  rowDragFlushTimer = setTimeout(() => {
    rowDragFlushTimer = 0
    flushPayload()
  }, 16)
}

function onRowResizeEnd() {
  if (!rowDrag) return
  rowDrag = null
  window.removeEventListener('pointermove', onRowResizeMove)
  window.removeEventListener('pointerup', onRowResizeEnd)
  window.removeEventListener('pointercancel', onRowResizeEnd)
  clearTimeout(rowDragFlushTimer)
  rowDragFlushTimer = 0
  flushPayload()
  measureNow(true)
  updateRowHandles()
  updateColHandles()
}

function tableElement() {
  const rootEl = root.value
  return rootEl ? rootEl.querySelector('.ProseMirror table') : null
}

function tableFirstRowCells() {
  const table = tableElement()
  if (!table) return []
  return [...table.querySelectorAll('tr:first-child > td, tr:first-child > th')]
}

/** 当前列宽（节点坐标系）：优先读 colgroup，取不到时回退到首行单元格实测。 */
function currentColWidths() {
  const scale = viewScale || 1
  const table = tableElement()
  const cols = table ? [...table.querySelectorAll('colgroup > col')] : []
  const cells = tableFirstRowCells()
  if (cols.length) {
    return cols.map((col, index) => {
      // colgroup 上写的是场景坐标，实测尺寸才需要按缩放换算。
      const explicit = Number.parseFloat(col.style.width)
      if (Number.isFinite(explicit) && explicit > 0) return Math.round(explicit) || 36
      const measured = col.getBoundingClientRect?.().width || 0
      const fallback = cells[index]?.getBoundingClientRect().width || 0
      return Math.round((measured || fallback) / scale) || 36
    })
  }
  return cells.map((cell) => Math.round(cell.getBoundingClientRect().width / scale) || 36)
}

/** 拖动过程中直接改 colgroup 宽度：ProseMirror 表格当场跟着变，不用退出编辑。 */
function applyColWidths(widths) {
  const table = tableElement()
  if (!table) return
  const cols = [...table.querySelectorAll('colgroup > col')]
  if (!cols.length) return
  let total = 0
  widths.forEach((width, index) => {
    total += width
    if (cols[index]) cols[index].style.width = `${Math.round(width)}px`
  })
  table.style.width = `${Math.round(total)}px`
}

function updateColHandles() {
  const rootEl = root.value
  const table = tableElement()
  if (!rootEl || !table) {
    if (colHandles.value.length) colHandles.value = []
    return
  }
  const rootRect = rootEl.getBoundingClientRect()
  const tableRect = table.getBoundingClientRect()
  const scale = viewScale || 1
  const cells = tableFirstRowCells()
  if (!tableRect.width || !cells.length) {
    if (colHandles.value.length) colHandles.value = []
    return
  }
  const handles = []
  let acc = 0
  cells.forEach((cell, index) => {
    acc += cell.getBoundingClientRect().width
    if (index >= cells.length - 1) return
    handles.push({
      index,
      left: Math.round((tableRect.left - rootRect.left + acc) / scale) - 4,
      top: Math.round((tableRect.top - rootRect.top) / scale),
      height: Math.round(tableRect.height / scale),
    })
  })
  colHandles.value = handles
}

function startColResize(event, index) {
  if (loading || colDrag) return
  const widths = currentColWidths()
  if (widths.length < index + 2) return
  event.preventDefault()
  event.stopPropagation()
  colDrag = { index, startX: event.clientX, widths, current: widths }
  window.addEventListener('pointermove', onColResizeMove)
  window.addEventListener('pointerup', onColResizeEnd)
  window.addEventListener('pointercancel', onColResizeEnd)
}

function onColResizeMove(event) {
  const drag = colDrag
  if (!drag) return
  const scale = viewScale || 1
  const delta = (event.clientX - drag.startX) / scale
  const start = drag.widths[drag.index]
  const next = clampNumber(Math.round(start + delta), 36, 320)
  const rest = drag.widths[drag.index + 1]
  const nextRest = clampNumber(Math.round(rest - (next - start)), 36, 320)
  const widths = [...drag.widths]
  widths[drag.index] = next
  widths[drag.index + 1] = nextRest
  drag.current = widths
  applyColWidths(widths)
  updateColHandles()
  // 节流写回节点数据：卡片随列宽一起变化，整段拖拽最后只落一条全局记录。
  if (colDragFlushTimer) return
  colDragFlushTimer = setTimeout(() => {
    colDragFlushTimer = 0
    flushPayload()
  }, 16)
}

function onColResizeEnd() {
  if (!colDrag) return
  const widths = colDrag.current || currentColWidths()
  colDrag = null
  window.removeEventListener('pointermove', onColResizeMove)
  window.removeEventListener('pointerup', onColResizeEnd)
  window.removeEventListener('pointercancel', onColResizeEnd)
  clearTimeout(colDragFlushTimer)
  colDragFlushTimer = 0
  // 把最终列宽写回文档 colwidth，后续输入/重排不会退回旧宽度。
  applyColumnWidthsToDoc(widths)
  flushPayload()
  measureNow(true)
  updateRowHandles()
  updateColHandles()
}

/** 把列宽写进表格节点的 colwidth 属性，保证拖拽结果在 ProseMirror 内持久有效。 */
function applyColumnWidthsToDoc(widths) {
  const editor = instance.value
  if (!editor || !widths?.length) return
  const { state } = editor
  let tableNode = null
  let tablePos = -1
  state.doc.forEach((node, offset) => {
    if (tablePos < 0 && node.type.name === 'table') {
      tableNode = node
      tablePos = offset
    }
  })
  if (!tableNode) return
  // 节点内的列宽统一按场景坐标存储，与布局/导出保持同一套数值。
  const tr = state.tr
  let rowPos = tablePos + 1
  tableNode.forEach((row) => {
    let cellPos = rowPos + 1
    let col = 0
    row.forEach((cell) => {
      const span = Math.max(1, Number(cell.attrs?.colspan) || 1)
      const colwidth = []
      for (let index = 0; index < span; index += 1) {
        colwidth.push(Math.round(widths[col + index] || 36))
      }
      tr.setNodeMarkup(cellPos, undefined, { ...cell.attrs, colwidth })
      cellPos += cell.nodeSize
      col += span
    })
    rowPos += row.nodeSize
  })
  if (tr.docChanged) {
    tr.setMeta('addToHistory', false)
    editor.view.dispatch(tr)
  }
}

function flushPayload() {
  const editor = instance.value
  if (!editor || loading) return
  lastPayload = readPayload(editor)
  emit('update', lastPayload)
  updateFormatState()
  updateRowHandles()
  updateColHandles()
  scheduleMeasure(true)
}

let tableFlushTimer = 0
function scheduleTableFlush() {
  if (tableFlushTimer) return
  tableFlushTimer = setTimeout(() => {
    tableFlushTimer = 0
    flushPayload()
  }, 60)
}

function applyParagraphFormat(editor, apply) {
  const selection = editor.state.selection
  if (!selection.empty) {
    apply(editor.chain().focus()).run()
    return
  }
  // 未选中文字时，颜色 / 荧光 / 字号作用于光标所在整段。
  const start = selection.$from.start()
  const end = selection.$from.end()
  const caret = selection.from
  apply(editor.chain().focus().setTextSelection({ from: start, to: end }))
    .setTextSelection(caret)
    .run()
}

/** 同步节点基础样式（如整节点加粗），并在本地记下当前值避免重复回写。 */
function syncBaseMark(type, value) {
  if (!!baseStyle[type] === !!value) return
  baseStyle = { ...baseStyle, [type]: value }
  emit('style', { [type]: value })
}

function setFormat(type, value) {
  const editor = instance.value
  if (!editor) return
  ensureFormatSelection(editor)
  if (type === 'bold' || type === 'italic' || type === 'underline') {
    const result = applyTextMark(type)
    if (result?.wholeNode) {
      // 整个节点切换：同步节点基础样式，保证退出编辑后只读态渲染一致。
      syncBaseMark(type, result.applied)
    } else if (result && baseStyle[type]) {
      // 基础样式为 true 的节点（如根节点默认加粗）：去掉基础样式，只由行内标记决定。
      syncBaseMark(type, false)
    }
  } else if (type === 'color') {
    const color = value || ''
    const { empty } = editor.state.selection
    if (!empty) {
      // 有选区时严格只作用于选区，绝不扩散到整段或整个节点。
      if (color) editor.chain().focus().setColor(color).run()
      else editor.chain().focus().unsetColor().run()
    } else if (color) {
      applyParagraphFormat(editor, (chain) => chain.setColor(color))
    } else {
      applyParagraphFormat(editor, (chain) => chain.unsetColor())
    }
  } else if (type === 'align') {
    editor.chain().focus().setTextAlign(value).run()
    editorState.align = normalizeAlign(value)
  } else if (type === 'size') {
    applyParagraphFormat(editor, (chain) => chain.setFontSize(`${value}px`))
  } else if (type === 'highlight') {
    applyParagraphFormat(editor, (chain) => chain.toggleHighlight())
  }
  flushPayload()
}

/** 垂直对齐：只改光标所在单元格的属性，选区不动。 */
function setCellVAlign(value) {
  const editor = instance.value
  if (!editor || !caretCell(editor)) return
  editor.chain().focus().updateAttributes('tableCell', { valign: value }).run()
  flushPayload()
}

/** 把光标放回原来那一格：重建表格后位置全变，按行列序号重新定位。 */
function restoreCaretCell(editor, cell, table) {
  if (!cell || !table) return
  const positions = []
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') positions.push(pos)
  })
  if (!positions.length) return
  const cols = Math.max(1, Number(table.cols) || 1)
  const index = Math.max(0, Math.min(positions.length - 1, cell.row * cols + cell.col))
  editor.commands.setTextSelection(positions[index] + 1)
}

/**
 * 工具面板改了行高/列宽/行列数后，把节点上的表格数据推回编辑器，
 * 否则编辑器手里的还是旧表格，下一次输入就会把它写回节点、覆盖面板改动。
 */
function refreshTable(table) {
  const editor = instance.value
  if (!editor) return
  const caret = caretCell(editor)
  let pos = null
  let size = 0
  editor.state.doc.forEach((node, offset) => {
    if (pos !== null || node.type.name !== 'table') return
    pos = offset
    size = node.nodeSize
  })
  const html = buildTableHtml(table, 1)
  if (pos === null && !html) return
  loading = true
  if (pos === null) {
    editor.commands.insertContentAt(editor.state.doc.content.size, html)
  } else if (!html) {
    editor.commands.deleteRange({ from: pos, to: pos + size })
  } else {
    editor.commands.insertContentAt({ from: pos, to: pos + size }, html)
  }
  loading = false
  restoreCaretCell(editor, caret, table)
  flushPayload()
}

function insertLineBreak() {
  const editor = instance.value
  if (!editor) return
  editor.chain().focus().setHardBreak().run()
  flushPayload()
  measureNow(true)
}

const instance = useEditor({
  content: '<p></p>',
  // 输入/粘贴/加载都完整保留行首行尾与连续空格、制表符，不做 HTML 空白折叠。
  parseOptions: { preserveWhitespace: 'full' },
  extensions: [
    StarterKit.configure({
      history: { depth: 200 },
      heading: false,
      blockquote: false,
      bulletList: false,
      orderedList: false,
      listItem: false,
      codeBlock: false,
      horizontalRule: false,
      dropcursor: false,
      gapcursor: false,
    }),
    Underline,
    TextStyle,
    FontSize,
    Color,
    Highlight.configure({ multicolor: false }),
    TextAlign.configure({ types: ['paragraph'], defaultAlignment: 'left' }),
    Table.configure({ resizable: true, cellMinWidth: 36, lastColumnResizable: true }),
    NodeTableRow,
    TableHeader,
    NodeTableCell,
  ],
  editorProps: {
    attributes: { class: 'node-editor-prosemirror', spellcheck: 'false' },
    handleDOMEvents: {
      compositionstart() {
        composing = true
        return false
      },
      compositionend() {
        composing = false
        setTimeout(() => {
          flushPayload()
          measureNow(true)
        }, 0)
        return false
      },
    },
    handleKeyDown(view, event) {
      if (event.isComposing || event.keyCode === 229) return false
      const mod = event.metaKey || event.ctrlKey
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        const editor = instance.value
        const ok = event.shiftKey ? editor?.commands.redo() : editor?.commands.undo()
        if (ok) {
          emit('history')
          flushPayload()
        }
        return true
      }
      if (mod && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        if (instance.value?.commands.redo()) {
          emit('history')
          flushPayload()
        }
        return true
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        // 表格单元格内回车用于换行/新段落，不结束节点编辑。
        if (instance.value?.isActive('table')) return false
        event.preventDefault()
        emit('commit')
        return true
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        emit('cancel')
        return true
      }
      return false
    },
  },
  onUpdate({ editor }) {
    payloadSource = editor
    // 中文组合输入期间不同步、不重排，等上屏后一次性同步。
    if (loading || composing) return
    flushPayload()
    updateTableMenu()
  },
  onSelectionUpdate({ editor }) {
    payloadSource = editor
    const selection = editor.state.selection
    if (!selection.empty) {
      lastTextSelection = { from: selection.from, to: selection.to }
    } else if (editor.view.hasFocus()) {
      // 在编辑器内主动收起光标是有效操作，不能再用旧选区。
      lastTextSelection = null
    }
    updateFormatState()
    updateTableMenu()
    syncCaretCell(editor)
  },
  onTransaction({ editor }) {
    payloadSource = editor
    updateFormatState()
    updateTableMenu()
    syncCaretCell(editor)
    // 表格列宽拖拽等事务不一定触发 onUpdate；节流同步一次，让分界线移动即时反映到画布节点。
    if (!loading && !composing && editor.isActive('table')) scheduleTableFlush()
  },
  onBlur() {
    if (loading) return
    // 失焦提交前先同步一次最新内容，避免切换节点/退出编辑时漏掉最后一次输入。
    flushPayload()
    emit('blur')
  },
})

function clearHistory(editor) {  // 单实例跨节点复用；切换节点前清空编辑器历史，避免撤销窜到上一个节点。
  let guard = 0
  while (guard < 200 && editor.can().undo()) {
    editor.commands.undo()
    guard += 1
  }
}

function load(options = {}) {
  const editor = instance.value
  if (!editor) return
  const {
    paragraphs = [],
    highlightRanges = [],
    nodeStyle = {},
    table = null,
    scale = 1,
    focusAtStart = false,
  } = options
  loading = true
  composing = false
  viewScale = Number(scale) || 1
  baseStyle = nodeStyle || {}
  lastTextSelection = null
  rowHeightOverrides.clear()
  rowDrag = null
  rowHandles.value = []
  lastCellKey = ''
  clearHistory(editor)
  // Tiptap 默认按 HTML 规则折叠空白，会把行首/行尾/连续空格吃掉；加载内容时必须完整保留。
  editor.commands.setContent(
    buildContent(paragraphs, highlightRanges, nodeStyle, table, 1),
    false,
    { preserveWhitespace: 'full' }
  )
  payloadSource = editor
  lastPayload = readPayload(editor)
  editorState.active = true
  updateFormatState()
  nextTick(() => {
    loading = false
    editor.commands.focus(focusAtStart ? 'start' : 'end')
    measureNow(false)
    updateRowHandles()
    updateColHandles()
    updateTableMenu()
    syncCaretCell(editor)
  })
}

function unload() {
  loading = false
  composing = false
  lastTextSelection = null
  rowDrag = null
  clearTimeout(rowDragFlushTimer)
  rowDragFlushTimer = 0
  rowHandles.value = []
  colDrag = null
  clearTimeout(colDragFlushTimer)
  colDragFlushTimer = 0
  colHandles.value = []
  hideTableMenu()
  stopTableMenuFollow()
  lastCellKey = ''
  editorState.active = false
  instance.value?.commands.blur()
}

// 恢复编辑器焦点时保持当前选区，绝不把光标挪到末尾。
function focus() {
  instance.value?.commands.focus()
}

function getPayload() {
  return lastPayload || readPayload(instance.value)
}

function isEmpty() {
  const payload = getPayload()
  return (
    !payload.table &&
    payload.paragraphs.every((item) => !String(item.text || '').trim())
  )
}

function undo() {
  const editor = instance.value
  if (!editorState.active || !editor?.can().undo()) return false
  editor.commands.undo()
  emit('history')
  flushPayload()
  return true
}

function redo() {
  const editor = instance.value
  if (!editorState.active || !editor?.can().redo()) return false
  editor.commands.redo()
  emit('history')
  flushPayload()
  return true
}

// 把 ProseMirror 的 DOM 一次性挂到固定容器里；之后无论怎么重渲染都不再搬动它。
function mountEditor() {
  const editor = instance.value
  const target = mountEl.value
  if (!editor || !target) return
  const dom = editor.options.element
  if (dom && dom.parentNode !== target) target.appendChild(dom)
}

onMounted(() => {
  editorActions.setFormat = setFormat
  editorActions.toggleHighlight = () => setFormat('highlight')
  editorActions.lineBreak = insertLineBreak
  editorActions.undo = undo
  editorActions.redo = redo
  editorActions.focus = focus
  editorActions.setCellVAlign = setCellVAlign
  mountEditor()
  nextTick(mountEditor)
})

onBeforeUnmount(() => {
  clearTimeout(measureTimer)
  clearTimeout(rowDragFlushTimer)
  clearTimeout(colDragFlushTimer)
  stopTableMenuFollow()
  window.removeEventListener('pointermove', onRowResizeMove)
  window.removeEventListener('pointerup', onRowResizeEnd)
  window.removeEventListener('pointercancel', onRowResizeEnd)
  window.removeEventListener('pointermove', onColResizeMove)
  window.removeEventListener('pointerup', onColResizeEnd)
  window.removeEventListener('pointercancel', onColResizeEnd)
  resetEditorState()
})

// 视图缩放变化时更新换算系数（卡片层 transform 变了，屏幕尺寸与场景尺寸的比例也跟着变）。
function setScale(value) {
  viewScale = Number(value) || 1
}

defineExpose({ load, unload, focus, setScale, measure: () => measureNow(true), setFormat, getPayload, isEmpty, undo, redo, refreshTable })

defineOptions({ name: 'NodeEditorOverlay' })
</script>

<template>
  <div ref="root" class="node-editor-tiptap">
    <!-- 固定挂载点：只用 DOM 方式挂载一次编辑器，避免组件重渲染时移动 ProseMirror 节点导致光标跳到末尾。 -->
    <div ref="mountEl" class="node-editor-mount"></div>
    <!-- 每行底边一个行高拖拽句柄：拖动即可单独调整这一行的高度。 -->
    <div
      v-for="handle in rowHandles"
      :key="`row-handle-${handle.index}`"
      class="node-row-handle"
      :style="{ left: `${handle.left}px`, top: `${handle.top}px`, width: `${handle.width}px` }"
      :aria-label="t('调整行高')"
      @pointerdown.prevent.stop="startRowResize($event, handle.index)"
    ></div>
    <!-- 每条列分界线一个列宽拖拽句柄：拖动时直接改 ProseMirror 的 colgroup 宽度，表格当场跟着变。 -->
    <div
      v-for="handle in colHandles"
      :key="`col-handle-${handle.index}`"
      class="node-col-handle"
      :style="{ left: `${handle.left}px`, top: `${handle.top}px`, height: `${handle.height}px` }"
      :aria-label="t('调整列宽')"
      @pointerdown.prevent.stop="startColResize($event, handle.index)"
    ></div>
    <!--
      表格操作条：脱离随缩放的卡片层，用屏幕坐标定位（position: fixed），
      任何倍率下尺寸与字号恒定，水平对齐表格左边界、垂直贴在表格上边缘外侧。
    -->
    <Teleport to=".app">
      <div
        v-if="tableMenu.visible"
        ref="tableBarRef"
        class="node-table-tools"
        :style="{ left: `${tableMenu.left}px`, top: `${tableMenu.top}px` }"
        role="toolbar"
        :aria-label="t('表格操作')"
        @pointerdown.prevent.stop
      >
        <button type="button" :title="t('上方插入行')" :aria-label="t('上方插入行')" @click="runTableCommand('addRowBefore')">行↑</button>
        <button type="button" :title="t('下方插入行')" :aria-label="t('下方插入行')" @click="runTableCommand('addRowAfter')">行↓</button>
        <button type="button" :title="t('左侧插入列')" :aria-label="t('左侧插入列')" @click="runTableCommand('addColumnBefore')">列←</button>
        <button type="button" :title="t('右侧插入列')" :aria-label="t('右侧插入列')" @click="runTableCommand('addColumnAfter')">列→</button>
        <button type="button" :title="t('删除行')" :aria-label="t('删除行')" @click="runTableCommand('deleteRow')">删行</button>
        <button type="button" :title="t('删除列')" :aria-label="t('删除列')" @click="runTableCommand('deleteColumn')">删列</button>
        <button type="button" class="danger" :title="t('删除表格')" :aria-label="t('删除表格')" @click="runTableCommand('deleteTable')">删表</button>
      </div>
    </Teleport>
  </div>
</template>
