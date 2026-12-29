import { Capacitor } from '@capacitor/core'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import {
  CELL_LINE_HEIGHT,
  CELL_PAD_X,
  CELL_TEXT_FONT,
  computeLayout,
  NODE_PAD_X,
  relationRoutes,
} from '../model/layout'
import { richToMarkdown } from '../model/rich'
import { settings, state, THEMES } from '../store/mindmap'
import { t } from '../i18n'
import { buildVectorPdfBase64 } from './pdf'
import { buildXmindBlob } from './xmind'
import { createZip } from './zip'

const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif'
const FONT_STACK_SVG = FONT_STACK.replace(/"/g, "'")
const HIGHLIGHT_FILL = '#FDE047'

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function safeDocFilename(doc, extension) {
  const title = String(doc?.title || '思维导图')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim()
    .slice(0, 40)
  return `${title || '思维导图'}.${extension}`
}

function safeFilename(extension) {
  return safeDocFilename(state.doc, extension)
}

function currentTheme() {
  return THEMES.find((item) => item.name === settings.theme) || THEMES[0]
}

// 仅 Web/PWA 的 iOS Safari 需要压低画布上限，原生包维持原行为。
function isIOSWeb() {
  if (Capacitor.isNativePlatform() || typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  return /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

function layoutOptions(theme, doc = state.doc) {
  const docSettings = doc?.settings || {}
  return {
    mode: docSettings.layout || 'both',
    edge: docSettings.edge || 'curve',
    colorMode: docSettings.colorMode || 'color',
    primary: theme.primary,
    palette: theme.palette,
  }
}

function markdownInline(html, fallback) {
  const value = richToMarkdown(html || '', fallback || '')
  return value || fallback || ''
}

function markdownCell(table, row, col) {
  const html = table.cellHtml?.[row]?.[col]
  const text = table.cells?.[row]?.[col] || ''
  return markdownInline(html, text)
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, '<br>')
}

function markdownTable(table) {
  if (!table?.cells?.length) return []
  const rows = []
  for (let row = 0; row < table.cells.length; row += 1) {
    rows.push(
      Array.from({ length: table.cols }, (_, col) => markdownCell(table, row, col))
    )
  }
  const header = rows[0]
  const aligns = table.aligns?.[0] || []
  const divider = Array.from({ length: table.cols }, (_, col) => {
    const align = aligns[col]
    if (align === 'left') return ':---'
    if (align === 'right') return '---:'
    return ':---:'
  })
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${divider.join(' | ')} |`,
    ...rows.slice(1).map((row) => `| ${row.join(' | ')} |`),
    '',
  ]
  return lines
}

/** 代码块内容里最长的连续反引号长度，用来决定围栏长度。 */
function longestBacktickRun(lines) {
  let longest = 0
  for (const line of lines) {
    for (const run of String(line).match(/`+/g) || []) {
      longest = Math.max(longest, run.length)
    }
  }
  return longest
}

function isCodeParagraph(paragraph) {
  return /^\s*<code>[\s\S]*<\/code>\s*$/i.test(paragraph?.html || '')
}

function paragraphContent(paragraph) {
  const quote = /^▍\s*/.test(paragraph.text || '')
  const content = markdownInline(paragraph.html, paragraph.text).replace(
    /^(?:\*+▍\s*\*+|▍\s*)/,
    ''
  )
  return { quote, content }
}

/**
 * 与导入器保持可往返：标题导入的节点还原成 `#`，列表导入的节点（listKind）还原成
 * `-` / `1.` 列表并按嵌套层级缩进；正文段落、表格、图片、行内格式输出对应语法；
 * 代码块围栏按内容里最长的连续反引号自动加长，避免内容里的 ``` 提前结束围栏。
 */
export function buildMarkdown(doc = state.doc) {
  const lines = []

  const blank = () => {
    if (lines.length && lines[lines.length - 1] !== '') lines.push('')
  }

  // 节点正文（首个段落是节点标题，已单独输出）。
  const bodyLines = (node, indent) => {
    const out = []
    let code = []
    const flushCode = () => {
      if (!code.length) return
      const fence = '`'.repeat(Math.max(3, longestBacktickRun(code) + 1))
      if (out.length) out.push('')
      out.push(`${indent}${fence}`)
      for (const line of code) out.push(line ? `${indent}${line}` : '')
      out.push(`${indent}${fence}`)
      code = []
    }
    for (const paragraph of (node.paragraphs || []).slice(1)) {
      if (isCodeParagraph(paragraph)) {
        code.push(paragraph.text || '')
        continue
      }
      flushCode()
      const { quote, content } = paragraphContent(paragraph)
      if (!content.trim()) continue
      if (out.length) out.push('')
      out.push(quote ? `${indent}> ${content}` : `${indent}${content}`)
    }
    flushCode()
    // 多图按原顺序逐行导出，保证往返后数量与顺序不变。
    for (const image of node.images || (node.image ? [node.image] : [])) {
      if (!image?.src) continue
      if (out.length) out.push('')
      out.push(`${indent}![图片](${image.src})`)
    }
    if (node.table) {
      if (out.length) out.push('')
      out.push(...markdownTable(node.table).map((line) => `${indent}${line}`))
    }
    return out
  }

  const titleLine = (node, ordered) => {
    const first = node.paragraphs?.[0]
    let value = markdownInline(first?.html, first?.text ?? node.text ?? '')
    // 有序列表项文本里带着导入时补的序号，导出改由列表标记重新编号。
    if (ordered) value = value.replace(/^\d+[.)]\s*/, '')
    return value.replace(/\s+$/, '')
  }

  const heading = (node, level) => {
    blank()
    lines.push(`${'#'.repeat(Math.min(6, Math.max(1, level)))} ${titleLine(node, false)}`.trimEnd())
    const body = bodyLines(node, '')
    if (body.length) {
      blank()
      lines.push(...body)
    }
    childrenOf(node, level, '')
  }

  const listItem = (node, level, indent, marker) => {
    const bodyIndent = `${indent}${' '.repeat(marker.length + 1)}`
    lines.push(`${indent}${marker} ${titleLine(node, node.listKind === 'ol')}`.trimEnd())
    const body = bodyLines(node, bodyIndent)
    if (body.length) {
      lines.push('')
      lines.push(...body)
    }
    // 子列表按标记宽度缩进，保证仍是该列表项的子列表。
    childrenOf(node, level, bodyIndent)
  }

  const childrenOf = (parent, level, indent) => {
    let ordered = 0
    let inList = false
    for (const child of parent.children || []) {
      if (child.listKind !== 'ul' && child.listKind !== 'ol') {
        ordered = 0
        inList = false
        heading(child, level + 1)
        continue
      }
      if (!inList) blank()
      inList = true
      if (child.listKind === 'ol') {
        ordered += 1
        listItem(child, level, indent, `${ordered}.`)
      } else {
        ordered = 0
        listItem(child, level, indent, '-')
      }
    }
  }

  const root = doc?.root
  if (root) {
    if (root.listKind === 'ul' || root.listKind === 'ol') {
      // 纯列表导入的根没有标题层级，按顶层列表输出。
      childrenOf({ children: [root] }, 0, '')
    } else {
      heading(root, 1)
    }
  }
  return `${lines.join('\n').trimEnd()}\n`
}

export function buildTxt(doc = state.doc) {
  const lines = []
  const walk = (node, depth) => {
    const link = node.link ? ` (${node.link})` : ''
    lines.push(`${'  '.repeat(depth)}${node.text || ''}${link}`)
    for (const child of node.children || []) walk(child, depth + 1)
  }
  walk(doc.root, 0)
  return `${lines.join('\n')}\n`
}

const NODE_FILL = '#F6F7F9'
const NODE_BORDER = 'rgba(23, 26, 43, 0.16)'
const BRANCH_TEXT = '#FFFFFF'

function nodeTextColor(node, theme) {
  if (node.textColor) return node.textColor
  if (node.depth <= 1) return BRANCH_TEXT
  return theme.text
}

function textAnchor(node, line) {
  const align = line?.align || node.align
  return align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle'
}

function textX(node, line) {
  const align = line?.align || node.align
  if (align === 'left') return -node.w / 2 + NODE_PAD_X
  if (align === 'right') return node.w / 2 - NODE_PAD_X
  return 0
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

function textDecoration(segment) {
  return [segment.underline ? 'underline' : '', segment.strike ? 'line-through' : '']
    .filter(Boolean)
    .join(' ')
}

export function buildSvgMarkup(doc = state.doc) {
  const theme = currentTheme()
  const layout = computeLayout(doc.root, layoutOptions(theme, doc))
  const padding = 64
  const width = Math.max(240, Math.ceil(layout.bounds.maxX - layout.bounds.minX + padding * 2))
  const height = Math.max(160, Math.ceil(layout.bounds.maxY - layout.bounds.minY + padding * 2))
  const offsetX = padding - layout.bounds.minX
  const offsetY = padding - layout.bounds.minY
  const background = theme.canvas

  const parts = []
  // 节点插图在 SVG 里照常输出（保底），同时记录位置，栅格化后再用原图直绘一遍，
  // 避免图片经过“SVG → 位图”两次重采样导致发虚。
  const images = []
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
  )
  parts.push(
    `<defs><marker id="relationArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="#F59E0B"/></marker><marker id="branchArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="context-stroke"/></marker></defs>`
  )
  parts.push(`<rect width="${width}" height="${height}" fill="${background}"/>`)
  parts.push(
    `<g font-family="${FONT_STACK_SVG}" transform="translate(${offsetX.toFixed(1)} ${offsetY.toFixed(
      1
    )})">`
  )

  for (const edge of layout.edges) {
    const dash = edge.line === 'dashed' ? '7 5' : edge.line === 'dotted' ? '2 4' : ''
    const arrow =
      edge.arrow === 'both'
        ? ' marker-start="url(#branchArrow)" marker-end="url(#branchArrow)"'
        : edge.arrow === 'end'
          ? ' marker-end="url(#branchArrow)"'
          : edge.arrow === 'start'
            ? ' marker-start="url(#branchArrow)"'
            : ''
    parts.push(
      `<path d="${edge.path}" fill="none" stroke="${edge.color}" stroke-width="${
        edge.depth === 1 ? 2.6 : 1.7
      }"${dash ? ` stroke-dasharray="${dash}"` : ''}${arrow} stroke-linecap="round" opacity="0.85"/>`
    )
  }

  if (layout.spine) {
    parts.push(
      `<path d="${layout.spine}" fill="none" stroke="${theme.border}" stroke-width="2.4" stroke-linecap="round" opacity="0.75"/>`
    )
  }

  for (const relation of relationRoutes(doc.relations || [], layout)) {
    parts.push(
      `<path d="${relation.path}" fill="none" stroke="#F59E0B" stroke-width="1.8" stroke-dasharray="6 4" stroke-linecap="round" marker-end="url(#relationArrow)" opacity="0.9"/>`
    )
  }

  for (const node of layout.nodes) {
    const isRoot = node.depth === 0
    const isBranch = node.depth === 1
    const branchColor = node.color || theme.primary
    const rx = isRoot ? 16 : isBranch ? 13 : 11
    const fill = isRoot ? node.bg || theme.primary : isBranch ? node.bg || branchColor : node.bg || NODE_FILL
    const stroke = isRoot ? theme.primary : isBranch ? branchColor : branchColor || NODE_BORDER
    const strokeWidth = isRoot ? 2 : isBranch ? 1.5 : 1.3
    const baseColor = nodeTextColor(node, theme)

    parts.push(`<g transform="translate(${node.x.toFixed(1)} ${node.y.toFixed(1)})">`)
    parts.push(
      `<rect x="${(-node.w / 2).toFixed(1)}" y="${(-node.h / 2).toFixed(
        1
      )}" width="${node.w.toFixed(1)}" height="${node.h.toFixed(1)}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`
    )

    for (const image of node.images || (node.image ? [node.image] : [])) {
      if (!image?.src) continue
      parts.push(
        `<image href="${escapeXml(image.src)}" x="${image.x.toFixed(1)}" y="${image.y.toFixed(
          1
        )}" width="${image.w.toFixed(1)}" height="${image.h.toFixed(
          1
        )}" preserveAspectRatio="xMidYMid meet"/>`
      )
      images.push({
        src: image.src,
        x: node.x + image.x + offsetX,
        y: node.y + image.y + offsetY,
        w: image.w,
        h: image.h,
      })
    }

    const textBlocks =
      node.textBlocks && node.textBlocks.length
        ? node.textBlocks
        : [{ lines: node.lines, highlights: node.highlights, textOffsetY: node.textOffsetY }]

    for (const block of textBlocks) {
      for (const item of block.highlights || []) {
        const line = block.lines[item.line]
        if (!line) continue
        const height = Math.min(
          Math.round(node.fontSize * 1.45),
          Math.max(10, node.lineHeight - 1)
        )
        const align = line.align || node.align
        const lineLeft =
          textX(node, line) -
          (align === 'center' ? line.width / 2 : align === 'right' ? line.width : 0)
        const x = lineLeft + item.x
        const centerY =
          block.textOffsetY + (item.line - (block.lines.length - 1) / 2) * node.lineHeight
        const minY = -node.h / 2 + 1
        const maxY = node.h / 2 - 1 - height
        const y = Math.max(minY, Math.min(Math.max(minY, maxY), centerY - height / 2))
        parts.push(
          `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${item.width.toFixed(
            1
          )}" height="${height}" rx="1.5" fill="${HIGHLIGHT_FILL}" fill-opacity="0.78"/>`
        )
      }

      block.lines.forEach((line, lineIndex) => {
        const y = block.textOffsetY + (lineIndex - (block.lines.length - 1) / 2) * node.lineHeight
        const tspans = line.segments
          .map((segment) => {
            const attrs = [
              `font-weight="${segment.bold ? 700 : 500}"`,
              segment.italic ? 'font-style="italic"' : '',
              segment.underline ? 'text-decoration="underline"' : '',
              `fill="${escapeXml(
                segment.hl && node.depth <= 1 ? '#171A2B' : segment.color || baseColor
              )}"`,
            ]
              .filter(Boolean)
              .join(' ')
            return `<tspan ${attrs}>${escapeXml(segment.text)}</tspan>`
          })
          .join('')
        parts.push(
          `<text x="${textX(node, line).toFixed(1)}" y="${y.toFixed(
            1
          )}" text-anchor="${textAnchor(node, line)}" dominant-baseline="central" font-size="${
            node.fontSize
          }" letter-spacing="${node.letterSpacing}" fill="${baseColor}">${tspans}</text>`
        )
      })
    }

    if (node.table) {
      parts.push(
        `<rect x="${node.table.x.toFixed(1)}" y="${node.table.y.toFixed(1)}" width="${node.table.width.toFixed(
          1
        )}" height="${node.table.height.toFixed(1)}" rx="6" fill="${NODE_FILL}" stroke="${NODE_BORDER}" stroke-width="1"/>`
      )
      for (let row = 0; row < node.table.rows; row += 1) {
        for (let col = 0; col < node.table.cols; col += 1) {
          const x = tableCellX(node, col)
          const y = tableCellY(node, row)
          const width = node.table.colWidths[col]
          const height = node.table.rowHeights[row]
          parts.push(
            `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${width.toFixed(
              1
            )}" height="${height.toFixed(1)}" fill="none" stroke="${theme.border}" stroke-width="1"/>`
          )
          // 单元格文本直接消费布局阶段的几何，不再自行换行/估算宽度。
          const cell = node.table.cellGeom?.[row]?.[col]
          const lines = cell?.lines || []
          const align = cell?.align || 'center'
          lines.forEach((line, lineIndex) => {
            if (!line.segments.length) return
            const lineWidth = line.textWidth ?? line.width ?? 0
            const left =
              align === 'left'
                ? x + CELL_PAD_X
                : align === 'right'
                  ? x + width - CELL_PAD_X - lineWidth
                  : x + width / 2 - lineWidth / 2
            const lineY =
              y + (cell?.textOffsetY ?? height / 2 - (lines.length - 1) * CELL_LINE_HEIGHT / 2) +
              lineIndex * CELL_LINE_HEIGHT
            const tspans = line.segments
              .map((segment) => {
                const attrs = [
                  `font-weight="${segment.bold ? 700 : 500}"`,
                  segment.italic ? 'font-style="italic"' : '',
                  segment.underline || segment.strike
                    ? `text-decoration="${textDecoration(segment)}"`
                    : '',
                  `fill="${escapeXml(segment.color || theme.text)}"`,
                ]
                  .filter(Boolean)
                  .join(' ')
                return `<tspan ${attrs}>${escapeXml(segment.text)}</tspan>`
              })
              .join('')
            parts.push(
              `<text x="${left.toFixed(1)}" y="${lineY.toFixed(
                1
              )}" text-anchor="start" dominant-baseline="central" xml:space="preserve" font-size="${CELL_TEXT_FONT}" fill="${escapeXml(
                theme.text
              )}">${tspans}</text>`
            )
          })
        }
      }
    }

    parts.push('</g>')
  }

  parts.push('</g></svg>')
  return { markup: parts.join(''), width, height, images }
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error(t('导出图片渲染失败')))
    image.src = src
  })
}

/**
 * 用原图在导出位图上重绘节点插图。
 * 位置/大小与 SVG `<image>` 的 xMidYMid meet 完全一致，但像素来自原图而不是
 * “SVG 位图化后的结果”，高倍率导出时插图不会被二次降采样。
 */
async function drawNodeImages(context, images, ratio) {
  if (!images?.length) return
  const cache = new Map()
  // 同一张图可能被多个节点复用：统计剩余次数，用完即释放解码后的位图。
  const remaining = new Map()
  images.forEach((item) => remaining.set(item.src, (remaining.get(item.src) || 0) + 1))
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  for (const item of images) {
    const left = remaining.get(item.src) - 1
    if (left > 0) remaining.set(item.src, left)
    else {
      remaining.delete(item.src)
    }
    let pending = cache.get(item.src)
    if (!pending) {
      pending = loadImage(item.src).catch(() => null)
      cache.set(item.src, pending)
    }
    const image = await pending
    if (!image) continue
    const naturalW = image.naturalWidth || image.width
    const naturalH = image.naturalHeight || image.height
    if (!naturalW || !naturalH) continue
    // 与 preserveAspectRatio="xMidYMid meet" 一致：等比缩放后居中。
    const fit = Math.min(item.w / naturalW, item.h / naturalH)
    const drawW = naturalW * fit
    const drawH = naturalH * fit
    const drawX = item.x + (item.w - drawW) / 2
    const drawY = item.y + (item.h - drawH) / 2
    context.drawImage(
      image,
      drawX * ratio,
      drawY * ratio,
      drawW * ratio,
      drawH * ratio
    )
    if (!remaining.has(item.src)) cache.delete(item.src)
  }
}

async function renderToCanvas(scale = 3, doc = state.doc) {
  const { markup, width, height, images } = buildSvgMarkup(doc)
  const blob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  try {
    const image = await loadImage(url)
    // 上限只用于兜底防 OOM，不再低于推荐倍率：桌面单边 12000 / 6400 万像素，
    // 超出时按倍率整体降级（仍保留 rAF 外的最大可用分辨率），不做图像内压缩。
    const iosWeb = isIOSWeb()
    const maxSide = iosWeb ? 4096 : 12000
    const maxPixels = iosWeb ? 16_000_000 : 64_000_000
    const ratio = Math.max(
      0.1,
      Math.min(
        Number(scale) || 1,
        maxSide / width,
        maxSide / height,
        Math.sqrt(maxPixels / (width * height))
      )
    )
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    const context = canvas.getContext('2d')
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.fillStyle = currentTheme().canvas
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    await drawNodeImages(context, images, ratio)
    return { canvas, width, height, scale: ratio }
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function buildPngDataUrl(scale = 3, doc = state.doc) {
  const { canvas } = await renderToCanvas(scale, doc)
  return canvas.toDataURL('image/png')
}

/** PDF 直接按布局绘制矢量路径与文字，不把整张位图塞进页面。 */
export async function buildPdfBase64String(doc = state.doc) {
  return buildVectorPdfBase64(doc)
}

function base64ToBlob(base64, mime) {
  return new Blob([base64ToBytes(base64)], { type: mime })
}

function base64ToBytes(base64) {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '')
    reader.onerror = () => reject(new Error(t('压缩包读取失败')))
    reader.readAsDataURL(blob)
  })
}

function uniqueName(name, used) {
  if (!used.has(name)) {
    used.add(name)
    return name
  }
  const dot = name.lastIndexOf('.')
  const base = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  let index = 2
  let candidate = `${base} (${index})${ext}`
  while (used.has(candidate)) {
    index += 1
    candidate = `${base} (${index})${ext}`
  }
  used.add(candidate)
  return candidate
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1500)
}

async function saveFile({ filename, data, mime, base64 = false }) {
  if (Capacitor.isNativePlatform()) {
    const result = await Filesystem.writeFile({
      path: `exports/${filename}`,
      data,
      directory: Directory.Cache,
      recursive: true,
      ...(base64 ? {} : { encoding: Encoding.UTF8 }),
    })
    await Share.share({
      title: filename,
      url: result.uri,
      dialogTitle: t('导出导图'),
    })
    return
  }

  let blob
  if (base64) {
    blob = base64ToBlob(data, mime)
  } else {
    blob = new Blob([data], { type: `${mime};charset=utf-8` })
  }
  downloadBlob(blob, filename)
}

async function shareGenerated({ filename, data, mime }) {
  if (Capacitor.isNativePlatform()) {
    const result = await Filesystem.writeFile({
      path: `exports/${filename}`,
      data,
      directory: Directory.Cache,
      recursive: true,
    })
    await Share.share({
      title: filename,
      url: result.uri,
      dialogTitle: t('分享导图'),
    })
    return { shared: true, downloaded: false }
  }

  const blob = base64ToBlob(data, mime)
  const file = new File([blob], filename, { type: mime })
  if (typeof navigator !== 'undefined' && navigator.share && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename })
      return { shared: true, downloaded: false }
    } catch (error) {
      if (error?.name === 'AbortError') return { shared: false, downloaded: false, cancelled: true }
    }
  }
  downloadBlob(blob, filename)
  return { shared: false, downloaded: true }
}

export async function sharePng(scale = 3) {
  const dataUrl = await buildPngDataUrl(scale)
  return shareGenerated({
    filename: safeFilename('png'),
    data: dataUrl.split(',')[1],
    mime: 'image/png',
  })
}

export async function sharePdf() {
  const base64 = await buildPdfBase64String()
  return shareGenerated({ filename: safeFilename('pdf'), data: base64, mime: 'application/pdf' })
}

export async function exportPng(scale = 3) {
  const dataUrl = await buildPngDataUrl(scale)
  const base64 = dataUrl.split(',')[1]
  await saveFile({ filename: safeFilename('png'), data: base64, mime: 'image/png', base64: true })
}

export async function exportXmind(doc = state.doc) {
  const blob = await buildXmindBlob(doc)
  const base64 = await blobToBase64(blob)
  await saveFile({
    filename: safeDocFilename(doc, 'xmind'),
    data: base64,
    mime: 'application/vnd.xmind.workbook',
    base64: true,
  })
}

export async function exportMarkdown() {
  await saveFile({
    filename: safeFilename('md'),
    data: buildMarkdown(),
    mime: 'text/markdown',
  })
}

export async function exportPdf() {
  const base64 = await buildPdfBase64String()
  await saveFile({ filename: safeFilename('pdf'), data: base64, mime: 'application/pdf', base64: true })
}

export async function exportTxt() {
  await saveFile({
    filename: safeFilename('txt'),
    data: buildTxt(),
    mime: 'text/plain',
  })
}

export async function exportFolderZip({ folderName, docs, format, onProgress }) {
  if (!docs || !docs.length) throw new Error(t('文件夹内没有可导出的文档'))
  const encoder = new TextEncoder()
  const used = new Set()
  const entries = []
  const total = docs.length

  for (let index = 0; index < docs.length; index += 1) {
    const doc = docs[index]
    onProgress?.({ done: index, total, title: doc.title || '未命名导图' })
    let extension = 'txt'
    let data = null

    if (format === 'png') {
      extension = 'png'
      const dataUrl = await buildPngDataUrl(3, doc)
      data = base64ToBytes(dataUrl.split(',')[1])
    } else if (format === 'pdf') {
      extension = 'pdf'
      data = base64ToBytes(await buildPdfBase64String(doc))
    } else if (format === 'md') {
      extension = 'md'
      data = encoder.encode(buildMarkdown(doc))
    } else {
      extension = 'txt'
      data = encoder.encode(buildTxt(doc))
    }

    entries.push({
      name: uniqueName(safeDocFilename(doc, extension), used),
      data,
    })
    onProgress?.({ done: index + 1, total, title: doc.title || '未命名导图' })
  }

  const zip = createZip(entries)
  const safeFolder = String(folderName || '文件夹')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim()
    .slice(0, 40)
  const filename = `${safeFolder || '文件夹'}.zip`

  if (Capacitor.isNativePlatform()) {
    const base64 = await blobToBase64(zip)
    await saveFile({ filename, data: base64, mime: 'application/zip', base64: true })
    return { filename, shared: true }
  }

  downloadBlob(zip, filename)
  return { filename, shared: false }
}
