import MarkdownIt from 'markdown-it'
import { applyParagraphsToNode, createNode, isValidAlign } from '../model/mindmap'
import { t } from '../i18n'

// 与画布/编辑器一致的安全 HTML 清洗；这里只生成白名单内的标签。
const md = new MarkdownIt({
  html: false,
  linkify: false,
  breaks: false,
})

// 图片下载限制：并发 3、单图 8MB、总 40MB、最多 24 张、12 秒超时。
const IMAGE_LIMITS = {
  concurrency: 3,
  maxBytes: 8 * 1024 * 1024,
  maxTotal: 40 * 1024 * 1024,
  maxCount: 24,
  timeout: 12000,
}

const TASK_RE = /^\[([ xX])\]\s+/
const TABLE_MAX_COLS = 20
const TABLE_MAX_ROWS = 20
const TABLE_SOFT_MAX_COLS = 8

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function stripFrontMatter(text) {
  // 只处理文件最开头的一段 YAML front matter。
  return String(text).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
}

function parseAlign(styleText) {
  const match = /text-align\s*:\s*(left|center|right)/i.exec(String(styleText || ''))
  const value = match?.[1]?.toLowerCase()
  return isValidAlign(value) ? value : 'center'
}

function cellWidth(text) {
  let width = 0
  for (const char of Array.from(String(text || ''))) width += /[\u2e80-\u9fff]/.test(char) ? 14 : 7.2
  return Math.round(Math.min(240, Math.max(72, width + 18)))
}

/** 行内 token → 安全 HTML + 纯文本 + 图片列表。 */
function inlineToHtml(children) {
  let html = ''
  let text = ''
  const images = []
  for (const token of children || []) {
    switch (token.type) {
      case 'text':
        html += escapeHtml(token.content)
        text += token.content
        break
      case 'strong_open':
        html += '<strong>'
        break
      case 'strong_close':
        html += '</strong>'
        break
      case 'em_open':
        html += '<em>'
        break
      case 'em_close':
        html += '</em>'
        break
      case 's_open':
        html += '<s>'
        break
      case 's_close':
        html += '</s>'
        break
      case 'code_inline':
        html += `<code>${escapeHtml(token.content)}</code>`
        text += token.content
        break
      case 'link_open': {
        const href = token.attrGet('href') || ''
        html += /^(https?:|mailto:|tel:|#)/i.test(href) ? `<a href="${escapeHtml(href)}">` : ''
        break
      }
      case 'link_close':
        html += '</a>'
        break
      case 'image': {
        const src = token.attrGet('src') || ''
        const alt = token.content || ''
        images.push({ src, alt, title: token.attrGet('title') || '' })
        // 行内图片降级为“alt + 链接”，节点图片由外层单独处理。
        html += `<a href="${escapeHtml(src)}">${escapeHtml(alt || '图片')}</a>`
        text += alt || '图片'
        break
      }
      case 'softbreak':
        html += ' '
        text += ' '
        break
      case 'hardbreak':
        html += '<br>'
        text += '\n'
        break
      default:
        if (token.type === 'html_inline') {
          html += escapeHtml(token.content)
          text += token.content
        }
    }
  }
  return { html, text, images }
}

function makeNode(text, html, align = 'left') {
  const node = createNode('')
  const safeHtml = html && html !== escapeHtml(text) ? html : ''
  applyParagraphsToNode(node, [{ text, align, html: safeHtml }], align)
  return node
}

function isImageOnly(children) {
  const meaningful = (children || []).filter(
    (token) => token.type !== 'text' || token.content.trim()
  )
  return meaningful.length === 1 && meaningful[0].type === 'image'
}

function createBuilder(fallbackTitle) {
  let title = ''
  let root = null
  let virtualRoot = false
  let currentNode = null
  const headingStack = new Map()
  const listStack = []
  const liStack = []
  let quoteDepth = 0
  let pendingHeading = 0
  let tableFrame = null
  let cellFrame = null
  let rowFrame = null
  const images = []
  const warnings = []
  let tableWidthLimited = 0
  let tableTruncated = 0
  let imageFallback = 0

  const ensureRoot = () => {
    if (root) return root
    root = createNode(fallbackTitle)
    virtualRoot = true
    headingStack.set(0, root)
    currentNode = root
    return root
  }

  const headingParent = (level) => {
    for (let current = level - 1; current >= 1; current -= 1) {
      if (headingStack.has(current)) return headingStack.get(current)
    }
    return root
  }

  const addHeading = (level, text, html) => {
    if (level === 1 && !title) title = text
    const node = makeNode(text, html)
    if (!root) {
      if (level === 1) {
        root = node
        virtualRoot = false
        headingStack.set(1, node)
        currentNode = node
        pendingHeading = 0
        return node
      }
      ensureRoot()
    }
    if (virtualRoot && level === 1) {
      // 文首先出现正文、之后才有 H1：把正文并入 H1，避免丢失。
      const previous = root
      node.paragraphs = [...previous.paragraphs, ...node.paragraphs]
      applyParagraphsToNode(node, node.paragraphs, 'left')
      root = node
      virtualRoot = false
      headingStack.clear()
      headingStack.set(1, node)
      currentNode = node
      pendingHeading = 0
      return node
    }
    if (node !== root) headingParent(level).children.push(node)
    for (const key of [...headingStack.keys()]) {
      if (key >= level) headingStack.delete(key)
    }
    headingStack.set(level, node)
    currentNode = node
    liStack.length = 0
    listStack.length = 0
    pendingHeading = 0
    return node
  }

  // 正文/表格/图片的挂载目标：列表项内的内容属于该列表项节点，其余仍归当前标题节点。
  const contentTarget = () => liStack[liStack.length - 1]?.node || currentNode || root

  const addParagraph = (text, html, align = 'left') => {
    ensureRoot()
    const target = contentTarget() || root
    target.paragraphs.push({ text, align: isValidAlign(align) ? align : 'left', html: html || '' })
  }

  const addTable = (rows, aligns) => {
    if (!rows.length) return
    let cols = rows.reduce((max, row) => Math.max(max, row.cells.length), 0)
    let useRows = rows
    if (useRows.length > TABLE_MAX_ROWS || cols > TABLE_MAX_COLS) {
      useRows = useRows.slice(0, TABLE_MAX_ROWS)
      cols = Math.min(cols, TABLE_MAX_COLS)
      tableTruncated += 1
    }
    const cells = useRows.map((row) =>
      Array.from({ length: cols }, (_, index) => String(row.cells[index]?.text ?? ''))
    )
    const cellHtml = useRows.map((row) =>
      Array.from({ length: cols }, (_, index) => {
        const cell = row.cells[index]
        if (!cell?.html) return ''
        const text = escapeHtml(cell.text)
        return cell.html === text ? '' : cell.html
      })
    )
    const limited = cols > TABLE_SOFT_MAX_COLS
    if (limited) tableWidthLimited += 1
    const colWidths = Array.from({ length: cols }, (_, index) => {
      if (limited) return Math.max(56, Math.floor(900 / cols))
      const maxText = useRows.reduce(
        (max, row) => Math.max(max, cellWidth(row.cells[index]?.text || '')),
        72
      )
      return maxText
    })
    const rowHeights = useRows.map((_, index) => (index === 0 ? 34 : 30))
    const alignMatrix = useRows.map((row) =>
      Array.from({ length: cols }, (_, index) => row.aligns[index] || 'center')
    )
    const table = {
      rows: useRows.length,
      cols,
      cells,
      cellHtml,
      colWidths,
      rowHeights,
      aligns: alignMatrix,
    }
    ensureRoot()
    const target = contentTarget() || root
    if (target.table) {
      // 一个节点只保留一张表：后续表格挂到新子节点，避免覆盖。
      const holder = createNode('表格')
      holder.table = table
      target.children.push(holder)
    } else {
      target.table = table
    }
    void aligns
  }

  const addListItem = (children) => {
    const frame = liStack[liStack.length - 1]
    const { html, text, images: inlineImages } = inlineToHtml(children)
    let label = text.trim()
    let labelHtml = html
    const task = TASK_RE.exec(label)
    if (task) {
      const mark = task[1] === ' ' ? '☐ ' : '☑ '
      label = label.replace(TASK_RE, mark)
      labelHtml = labelHtml.replace(TASK_RE, mark)
    }
    if (frame?.list?.ordered) {
      const prefix = `${frame.list.counter}. `
      frame.list.counter += 1
      label = `${prefix}${label}`
      labelHtml = `${escapeHtml(prefix)}${labelHtml}`
    }
    const node = makeNode(label, labelHtml)
    // 记录来源列表类型：导出时还原成 `-` / `1.` 列表，而不是标题层级。
    node.listKind = frame?.list?.ordered ? 'ol' : 'ul'
    const parent =
      liStack.length > 1
        ? liStack[liStack.length - 2].node
        : currentNode || ensureRoot()
    parent.children.push(node)
    if (frame) frame.node = node
    // 列表项里的图片没有独立节点可挂，按文字链接保留。
    if (inlineImages.length) {
      node.paragraphs.push({
        text: inlineImages.map((item) => item.alt || item.src).join(' '),
        align: 'left',
        html: inlineImages
          .map((item) => `<a href="${escapeHtml(item.src)}">${escapeHtml(item.alt || '图片')}</a>`)
          .join(' '),
      })
      applyParagraphsToNode(node, node.paragraphs, 'left')
    }
  }

  const handleInline = (token) => {
    const children = token.children || []
    if (cellFrame) {
      const { html, text } = inlineToHtml(children)
      cellFrame.html = html
      cellFrame.text = text.trim()
      return
    }
    if (pendingHeading) {
      const { html, text } = inlineToHtml(children)
      addHeading(pendingHeading, text.trim(), html)
      return
    }
    if (liStack.length && !liStack[liStack.length - 1].node) {
      addListItem(children)
      return
    }
    if (isImageOnly(children)) {
      const imageToken = children.find((child) => child.type === 'image')
      ensureRoot()
      const target = contentTarget() || root
      images.push({
        node: target,
        src: imageToken.attrGet('src') || '',
        alt: imageToken.content || '',
        href: imageToken.attrGet('title') || '',
      })
      return
    }
    const { html, text } = inlineToHtml(children)
    const prefix = quoteDepth > 0 ? '▍ ' : ''
    // 引用正文带缩进标识；导出时会把标识换回 `>`。
    addParagraph(`${prefix}${text}`, `${prefix ? '<em>▍ </em>' : ''}${html}`)
  }

  const walk = (tokens) => {
    for (const token of tokens) {
      switch (token.type) {
        case 'heading_open':
          pendingHeading = Number(token.tag.slice(1)) || 1
          break
        case 'heading_close':
          pendingHeading = 0
          break
        case 'inline':
          handleInline(token)
          break
        case 'paragraph_open':
        case 'paragraph_close':
          break
        case 'bullet_list_open':
          listStack.push({ ordered: false, counter: 1 })
          break
        case 'ordered_list_open': {
          const start = Number(token.attrGet('start')) || 1
          listStack.push({ ordered: true, counter: start })
          break
        }
        case 'bullet_list_close':
        case 'ordered_list_close':
          listStack.pop()
          break
        case 'list_item_open':
          liStack.push({ node: null, list: listStack[listStack.length - 1] })
          break
        case 'list_item_close':
          liStack.pop()
          break
        case 'blockquote_open':
          quoteDepth += 1
          break
        case 'blockquote_close':
          quoteDepth = Math.max(0, quoteDepth - 1)
          break
        case 'fence':
        case 'code_block': {
          const lines = String(token.content || '').replace(/\n$/, '').split('\n')
          for (const line of lines) {
            addParagraph(line, line ? `<code>${escapeHtml(line)}</code>` : '')
          }
          break
        }
        case 'hr':
        case 'html_block':
          break
        case 'table_open':
          tableFrame = { rows: [], aligns: [] }
          break
        case 'tr_open':
          rowFrame = { cells: [], aligns: [] }
          break
        case 'th_open':
        case 'td_open':
          cellFrame = {
            html: '',
            text: '',
            align: parseAlign(token.attrGet('style')),
          }
          break
        case 'th_close':
        case 'td_close':
          if (rowFrame && cellFrame) {
            rowFrame.cells.push({ text: cellFrame.text, html: cellFrame.html })
            rowFrame.aligns.push(cellFrame.align)
          }
          cellFrame = null
          break
        case 'tr_close':
          if (tableFrame && rowFrame) tableFrame.rows.push(rowFrame)
          rowFrame = null
          break
        case 'table_close':
          if (tableFrame) addTable(tableFrame.rows, tableFrame.aligns)
          tableFrame = null
          break
        default:
          break
      }
    }
  }

  const finalize = () => {
    const visit = (node) => {
      if (!node) return
      applyParagraphsToNode(node, node.paragraphs || [], 'left')
      for (const child of node.children || []) visit(child)
    }
    visit(root)
  }

  return {
    walk,
    finalize,
    images,
    warnings,
    noteTable: () => {
      if (tableWidthLimited) {
        warnings.push(t('{n} 个超宽表格已限宽', { n: tableWidthLimited }))
      }
      if (tableTruncated) {
        warnings.push(t('{n} 个表格超出 20 行/列，已截断', { n: tableTruncated }))
      }
    },
    get title() {
      return title
    },
    get root() {
      return root
    },
    setRoot(value) {
      root = value
    },
    hasContent() {
      return !!root
    },
    countImageFallback() {
      imageFallback += 1
    },
    flushImageFallback() {
      if (imageFallback) {
        warnings.push(t('{n} 张图片下载失败，已保留文字链接', { n: imageFallback }))
      }
    },
    ensureRoot,
  }
}

function loadImageSize(src) {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined') {
      resolve(null)
      return
    }
    const image = new Image()
    const timer = setTimeout(() => resolve(null), IMAGE_LIMITS.timeout)
    image.onload = () => {
      clearTimeout(timer)
      resolve({
        w: image.naturalWidth || image.width || 1,
        h: image.naturalHeight || image.height || 1,
      })
    }
    image.onerror = () => {
      clearTimeout(timer)
      resolve(null)
    }
    image.src = src
  })
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(blob)
  })
}

async function downloadImage(src) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), IMAGE_LIMITS.timeout)
  try {
    const response = await fetch(src, { signal: controller.signal, mode: 'cors' })
    if (!response.ok) return null
    const blob = await response.blob()
    if (!blob.type.startsWith('image/') || blob.size > IMAGE_LIMITS.maxBytes) return null
    return await blobToDataUrl(blob)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function resolveImages(builder) {
  const tasks = builder.images
  if (!tasks.length) return
  if (tasks.length > IMAGE_LIMITS.maxCount) {
    const dropped = tasks.splice(IMAGE_LIMITS.maxCount)
    for (const item of dropped) {
      item.node.paragraphs.push({
        text: `图片：${item.alt || item.src}`,
        align: 'left',
        html: `<a href="${escapeHtml(item.src)}">${escapeHtml(item.alt || '图片')}</a>`,
      })
      builder.countImageFallback()
    }
  }
  let totalBytes = 0
  const queue = [...tasks]
  const worker = async () => {
    for (;;) {
      const item = queue.shift()
      if (!item) return
      let src = item.src
      if (src.startsWith('data:image/')) {
        // 内嵌图直接用，不再下载。
      } else if (/^https?:/i.test(src)) {
        const dataUrl = await downloadImage(src)
        if (!dataUrl) {
          item.node.paragraphs.push({
            text: `图片：${item.alt || src}`,
            align: 'left',
            html: `<a href="${escapeHtml(src)}">${escapeHtml(item.alt || '图片')}</a>`,
          })
          builder.countImageFallback()
          continue
        }
        totalBytes += dataUrl.length
        if (totalBytes > IMAGE_LIMITS.maxTotal) {
          item.node.paragraphs.push({
            text: `图片：${item.alt || src}`,
            align: 'left',
            html: `<a href="${escapeHtml(src)}">${escapeHtml(item.alt || '图片')}</a>`,
          })
          builder.countImageFallback()
          continue
        }
        src = dataUrl
      } else {
        item.node.paragraphs.push({
          text: `图片：${item.alt || src}`,
          align: 'left',
          html: src ? `<a href="${escapeHtml(src)}">${escapeHtml(item.alt || '图片')}</a>` : '',
        })
        builder.countImageFallback()
        continue
      }
      const size = await loadImageSize(src)
      if (!size) {
        item.node.paragraphs.push({
          text: `图片：${item.alt || item.src}`,
          align: 'left',
          html: `<a href="${escapeHtml(item.src)}">${escapeHtml(item.alt || '图片')}</a>`,
        })
        builder.countImageFallback()
        continue
      }
      // 自适应尺寸：按原图自然宽，超上限（子节点 276）才等比缩小。
      if (!Array.isArray(item.node.images)) item.node.images = []
      item.node.images.push({
        src,
        w: size.w,
        h: size.h,
        displayW: Math.max(24, Math.min(276, Math.round(size.w))),
      })
      item.node.image = item.node.images[0]
    }
  }
  const workers = Array.from(
    { length: Math.min(IMAGE_LIMITS.concurrency, queue.length) },
    () => worker()
  )
  await Promise.all(workers)
}

/**
 * 解析 Markdown 为导图节点树。
 * @returns {{title: string, root: object, warnings: string[]}}
 */
export async function parseMarkdown(text, fallbackTitle = '导入的导图') {
  if (!text || !text.trim()) throw new Error(t('文件内容为空'))
  const source = stripFrontMatter(text)
  const tokens = md.parse(source, {})
  const builder = createBuilder(fallbackTitle || '导入的导图')
  builder.walk(tokens)
  if (!builder.hasContent()) throw new Error(t('未识别到标题或列表内容'))
  await resolveImages(builder)
  builder.finalize()
  builder.noteTable()
  builder.flushImageFallback()
  return {
    title: (builder.title || fallbackTitle || '导入的导图').trim(),
    root: builder.root,
    warnings: builder.warnings,
  }
}
