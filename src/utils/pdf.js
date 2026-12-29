import { computeLayout, NODE_PAD_X, relationRoutes } from '../model/layout'
import { settings, state, THEMES } from '../store/mindmap'
import { t } from '../i18n'

const NODE_FILL = '#F6F7F9'
const NODE_BORDER = 'rgba(23, 26, 43, 0.16)'
const BRANCH_TEXT = '#FFFFFF'
const HIGHLIGHT_FILL = '#FDE047'
const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif'
const MAX_PAGE_POINTS = 14400
// 图片按原图分辨率嵌入，只做单边/总像素上限保护：手机 4096，桌面 12000。
// 只要原图在上限内就原样嵌入（JPEG 直接原字节），不再降到 1600px 重编码。
const MAX_IMAGE_SIDE_MOBILE = 4096
const MAX_IMAGE_SIDE = 12000
const MAX_IMAGE_PIXELS = 36_000_000

function imageSideCap() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : ''
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) ? MAX_IMAGE_SIDE_MOBILE : MAX_IMAGE_SIDE
}

function currentTheme() {
  return THEMES.find((item) => item.name === settings.theme) || THEMES[0]
}

function layoutOptions(theme, doc) {
  const docSettings = doc?.settings || {}
  return {
    mode: docSettings.layout || 'both',
    edge: docSettings.edge || 'curve',
    colorMode: docSettings.colorMode || 'color',
    primary: theme.primary,
    palette: theme.palette,
  }
}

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

function fmt(value) {
  return Number(value).toFixed(2)
}

let colorCanvas = null

function parseColor(value, fallback = [0, 0, 0]) {
  if (!value) return fallback
  const text = String(value).trim()
  if (!text || text === 'none' || text === 'transparent') return null
  let normalized = text
  if (!/^#|^rgba?\(/i.test(text)) {
    if (typeof document !== 'undefined') {
      if (!colorCanvas) colorCanvas = document.createElement('canvas')
      const context = colorCanvas.getContext('2d')
      context.fillStyle = '#000000'
      context.fillStyle = text
      normalized = context.fillStyle
    }
  }
  const hex = normalized.match(/^#([0-9a-f]{3,8})$/i)
  if (hex) {
    let raw = hex[1]
    if (raw.length === 3 || raw.length === 4) {
      raw = raw
        .split('')
        .map((char) => char + char)
        .join('')
    }
    if (raw.length >= 6) {
      return [
        parseInt(raw.slice(0, 2), 16),
        parseInt(raw.slice(2, 4), 16),
        parseInt(raw.slice(4, 6), 16),
      ]
    }
  }
  const rgb = normalized.match(/^rgba?\(([^)]+)\)$/i)
  if (rgb) {
    const parts = rgb[1].split(',').map((part) => Number(part.trim()))
    if (parts.length >= 3) return parts.slice(0, 3).map((part) => Math.max(0, Math.min(255, part)))
  }
  return fallback
}

function colorOp(rgb) {
  const [r, g, b] = rgb || [0, 0, 0]
  return `${fmt(r / 255)} ${fmt(g / 255)} ${fmt(b / 255)}`
}

function toUtf16Hex(text) {
  let hex = ''
  for (const char of String(text ?? '')) {
    const code = char.codePointAt(0)
    if (code <= 0xffff) {
      hex += code.toString(16).padStart(4, '0')
    } else {
      const value = code - 0x10000
      hex += (0xd800 + (value >> 10)).toString(16).padStart(4, '0')
      hex += (0xdc00 + (value & 0x3ff)).toString(16).padStart(4, '0')
    }
  }
  return hex.toUpperCase()
}

const CJK_PATTERN = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFF60\uFFE0-\uFFE6]/

// 内置字体没有上/下标字形，按普通字符缩小并升降绘制，保证角标能显示且位置正确。
const SUPERSCRIPT_MAP = {
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
  '⁺': '+', '⁻': '-', '⁼': '=', '⁽': '(', '⁾': ')', 'ⁿ': 'n', 'ⁱ': 'i',
}
const SUBSCRIPT_MAP = {
  '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9',
  '₊': '+', '₋': '-', '₌': '=', '₍': '(', '₎': ')',
}

/**
 * 估算内置宋体在 PDF 里的排版宽度：中文按 1em、西文按 0.52em。
 * 用它给每段文字设置水平缩放，让段落宽度与画布测量值一致，避免字距差异和文字超出节点。
 */
function estimatePdfWidth(text, size, letterSpacing = 0) {
  const chars = Array.from(String(text ?? ''))
  let width = 0
  for (const char of chars) width += CJK_PATTERN.test(char) ? size : size * 0.52
  return width + letterSpacing * chars.length
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error(t('PDF 图片渲染失败')))
    image.src = src
  })
}

function dataUrlToBytes(src) {
  const comma = src.indexOf(',')
  if (comma < 0) return null
  const meta = src.slice(5, comma)
  if (!/;base64/i.test(meta)) return null
  const binary = atob(src.slice(comma + 1))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return { bytes, mime: meta.split(';')[0] }
}

/** 读取 JPEG 的组件数：1=灰度，3=YCbCr/RGB，4=CMYK（回退到重绘路径）。 */
function jpegComponents(bytes) {
  let index = 2
  while (index + 9 < bytes.length) {
    if (bytes[index] !== 0xff) {
      index += 1
      continue
    }
    const marker = bytes[index + 1]
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      index += 2
      continue
    }
    const length = (bytes[index + 2] << 8) | bytes[index + 3]
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)) {
      return bytes[index + 9]
    }
    index += 2 + length
  }
  return 0
}

async function deflateBytes(bytes) {
  if (typeof CompressionStream !== 'function') return null
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))
    return new Uint8Array(await new Response(stream).arrayBuffer())
  } catch {
    return null
  }
}

function canvasToJpegBytes(canvas) {
  const dataUrl = canvas.toDataURL('image/jpeg', 0.95)
  const binary = atob(dataUrl.split(',')[1] || '')
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/**
 * 准备 PDF 图片对象：
 * - 原图是 JPEG 且尺寸在上限内：直接嵌入原始字节（DCTDecode），零重编码；
 * - 其他格式/超大图：解码成 RGB 后 Flate 压缩嵌入，仍不做 JPEG 有损重编码；
 * - 环境不支持 CompressionStream 时才退回高质量 JPEG。
 */
async function preparePdfImage(src, background = '#FFFFFF') {
  const image = await loadImage(src)
  const naturalW = image.naturalWidth || image.width || 1
  const naturalH = image.naturalHeight || image.height || 1
  const cap = imageSideCap()
  const original = dataUrlToBytes(src)
  if (
    original &&
    original.mime === 'image/jpeg' &&
    Math.max(naturalW, naturalH) <= cap &&
    naturalW * naturalH <= MAX_IMAGE_PIXELS
  ) {
    const components = jpegComponents(original.bytes)
    if (components === 3 || components === 1) {
      return {
        bytes: original.bytes,
        width: naturalW,
        height: naturalH,
        filter: 'DCTDecode',
        colorSpace: components === 1 ? 'DeviceGray' : 'DeviceRGB',
      }
    }
  }
  const ratio = Math.min(
    1,
    cap / Math.max(naturalW, naturalH),
    Math.sqrt(MAX_IMAGE_PIXELS / (naturalW * naturalH))
  )
  const width = Math.max(1, Math.round(naturalW * ratio))
  const height = Math.max(1, Math.round(naturalH * ratio))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  context.imageSmoothingQuality = 'high'
  // 透明 PNG 需要垫底色，否则转 RGB 后透明区域会变成黑色。
  context.fillStyle = background
  context.fillRect(0, 0, width, height)
  context.drawImage(image, 0, 0, width, height)
  const pixels = context.getImageData(0, 0, width, height).data
  const rgb = new Uint8Array(width * height * 3)
  for (let index = 0, out = 0; index < pixels.length; index += 4) {
    rgb[out] = pixels[index]
    rgb[out + 1] = pixels[index + 1]
    rgb[out + 2] = pixels[index + 2]
    out += 3
  }
  const deflated = await deflateBytes(rgb)
  if (deflated) {
    return { bytes: deflated, width, height, filter: 'FlateDecode', colorSpace: 'DeviceRGB' }
  }
  return {
    bytes: canvasToJpegBytes(canvas),
    width,
    height,
    filter: 'DCTDecode',
    colorSpace: 'DeviceRGB',
  }
}

function pathTokens(path) {
  return String(path || '').match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || []
}

/**
 * 把布局里生成的 SVG path（M/L/Q/C/Z）转换为 PDF 路径操作。
 * 同时记录末端方向，用于关联线箭头。
 */
function svgPathToPdf(path, projectX, projectY) {
  const tokens = pathTokens(path)
  const ops = []
  let index = 0
  let command = ''
  let current = { x: 0, y: 0 }
  let start = { x: 0, y: 0 }
  let previous = null
  let last = null
  const list = []
  let guard = 0
  while (index < tokens.length && guard < 20000) {
    guard += 1
    const token = tokens[index]
    if (/^[a-z]$/i.test(token)) {
      command = token
      index += 1
      if (command.toLowerCase() === 'z') {
        ops.push('h')
        current = { ...start }
      }
      continue
    }
    const rel = command === command.toLowerCase()
    const baseX = rel ? current.x : 0
    const baseY = rel ? current.y : 0
    const read = () => Number(tokens[index++])
    switch (command.toUpperCase()) {
      case 'M': {
        const x = baseX + read()
        const y = baseY + read()
        ops.push(`${fmt(projectX(x))} ${fmt(projectY(y))} m`)
        current = { x, y }
        start = { x, y }
        command = rel ? 'l' : 'L'
        break
      }
      case 'L': {
        const x = baseX + read()
        const y = baseY + read()
        ops.push(`${fmt(projectX(x))} ${fmt(projectY(y))} l`)
        previous = { ...current }
        current = { x, y }
        break
      }
      case 'C': {
        const x1 = baseX + read()
        const y1 = baseY + read()
        const x2 = baseX + read()
        const y2 = baseY + read()
        const x = baseX + read()
        const y = baseY + read()
        ops.push(
          `${fmt(projectX(x1))} ${fmt(projectY(y1))} ${fmt(projectX(x2))} ${fmt(
            projectY(y2)
          )} ${fmt(projectX(x))} ${fmt(projectY(y))} c`
        )
        previous = { x: x2, y: y2 }
        last = { x, y }
        current = { x, y }
        break
      }
      case 'Q': {
        const qx = baseX + read()
        const qy = baseY + read()
        const x = baseX + read()
        const y = baseY + read()
        const c1x = current.x + (2 / 3) * (qx - current.x)
        const c1y = current.y + (2 / 3) * (qy - current.y)
        const c2x = x + (2 / 3) * (qx - x)
        const c2y = y + (2 / 3) * (qy - y)
        ops.push(
          `${fmt(projectX(c1x))} ${fmt(projectY(c1y))} ${fmt(projectX(c2x))} ${fmt(
            projectY(c2y)
          )} ${fmt(projectX(x))} ${fmt(projectY(y))} c`
        )
        previous = { x: qx, y: qy }
        last = { x, y }
        current = { x, y }
        break
      }
      case 'Z': {
        ops.push('h')
        current = { ...start }
        index += 1
        break
      }
      default:
        index += 1
    }
    list.push({ current, previous, last })
  }
  return {
    ops,
    end: last || current,
    direction: previous ? { x: current.x - previous.x, y: current.y - previous.y } : null,
  }
}

export async function buildVectorPdfBase64(doc = state.doc) {
  const theme = currentTheme()
  const layout = computeLayout(doc.root, layoutOptions(theme, doc))
  const padding = 64
  const pixelWidth = Math.max(240, Math.ceil(layout.bounds.maxX - layout.bounds.minX + padding * 2))
  const pixelHeight = Math.max(160, Math.ceil(layout.bounds.maxY - layout.bounds.minY + padding * 2))
  const scale = Math.min(0.75, MAX_PAGE_POINTS / pixelWidth, MAX_PAGE_POINTS / pixelHeight)
  const pageWidth = pixelWidth * scale
  const pageHeight = pixelHeight * scale
  const offsetX = padding - layout.bounds.minX
  const offsetY = padding - layout.bounds.minY
  const projectX = (x) => (x + offsetX) * scale
  const projectY = (y) => pageHeight - (y + offsetY) * scale

  const content = []
  const fill = (value) => {
    const rgb = parseColor(value, [0, 0, 0])
    if (!rgb) return false
    content.push(`${colorOp(rgb)} rg`)
    return true
  }
  const stroke = (value) => {
    const rgb = parseColor(value, [0, 0, 0])
    if (!rgb) return false
    content.push(`${colorOp(rgb)} RG`)
    return true
  }
  const lineWidth = (value) => content.push(`${fmt(Math.max(0.05, value * scale))} w`)

  content.push('q')
  fill(theme.canvas)
  content.push(`0 0 ${fmt(pageWidth)} ${fmt(pageHeight)} re f`)
  content.push('Q')

  const drawPath = (path, options = {}) => {
    const parsed = svgPathToPdf(path, projectX, projectY)
    if (!parsed.ops.length) return parsed
    content.push('q')
    if (options.dash) {
      content.push(`[${fmt(options.dash[0] * scale)} ${fmt(options.dash[1] * scale)}] 0 d`)
    }
    let colorSet = false
    if (options.stroke && options.stroke !== 'none') colorSet = stroke(options.stroke)
    if (options.fill && options.fill !== 'none') fill(options.fill)
    lineWidth(options.width ?? 1)
    content.push(parsed.ops.join(' '))
    content.push(options.fill && options.stroke ? 'B' : options.fill ? 'f' : colorSet ? 'S' : 'n')
    content.push('Q')
    return parsed
  }

  // 分支线箭头：与画布一致，按线段末/首端方向画实心三角。
  const drawArrowHead = (tip, direction, color, size = 7) => {
    if (!tip || !direction) return
    const length = Math.hypot(direction.x, direction.y) || 1
    const dx = direction.x / length
    const dy = direction.y / length
    const base = { x: tip.x - dx * size, y: tip.y - dy * size }
    const half = size * 0.45
    const points = [
      tip,
      { x: base.x + dy * half, y: base.y - dx * half },
      { x: base.x - dy * half, y: base.y + dx * half },
    ]
    content.push('q')
    fill(color)
    content.push(
      `${fmt(projectX(points[0].x))} ${fmt(projectY(points[0].y))} m ${fmt(
        projectX(points[1].x)
      )} ${fmt(projectY(points[1].y))} l ${fmt(projectX(points[2].x))} ${fmt(
        projectY(points[2].y)
      )} l h f`
    )
    content.push('Q')
  }

  for (const edge of layout.edges) {
    const color = edge.color || theme.primary
    const parsed = drawPath(edge.path, {
      stroke: color,
      width: edge.depth === 1 ? 2.6 : 1.7,
      ...(edge.line === 'dashed'
        ? { dash: [7, 5] }
        : edge.line === 'dotted'
          ? { dash: [2, 4] }
          : {}),
    })
    if (edge.arrow && edge.arrow !== 'none') {
      if (edge.arrow === 'end' || edge.arrow === 'both') {
        drawArrowHead(parsed?.end, parsed?.direction, color)
      }
      if ((edge.arrow === 'start' || edge.arrow === 'both') && edge.samples?.length > 1) {
        const start = edge.samples[0]
        const next = edge.samples[1]
        drawArrowHead(start, { x: start.x - next.x, y: start.y - next.y }, color)
      }
    }
  }

  if (layout.spine) {
    drawPath(layout.spine, { stroke: theme.border, width: 2.4 })
  }

  for (const relation of relationRoutes(doc.relations || [], layout)) {
    const parsed = drawPath(relation.path, {
      stroke: '#F59E0B',
      width: 1.8,
      dash: [6, 4],
    })
    if (parsed?.end && parsed.direction) {
      const length = Math.hypot(parsed.direction.x, parsed.direction.y) || 1
      const dx = parsed.direction.x / length
      const dy = parsed.direction.y / length
      const tip = parsed.end
      const base = { x: tip.x - dx * 8, y: tip.y - dy * 8 }
      content.push('q')
      fill('#F59E0B')
      const points = [
        tip,
        { x: base.x + dy * 3.2, y: base.y - dx * 3.2 },
        { x: base.x - dy * 3.2, y: base.y + dx * 3.2 },
      ]
      content.push(
        `${fmt(projectX(points[0].x))} ${fmt(projectY(points[0].y))} m ${fmt(
          projectX(points[1].x)
        )} ${fmt(projectY(points[1].y))} l ${fmt(projectX(points[2].x))} ${fmt(
          projectY(points[2].y)
        )} l h f`
      )
      content.push('Q')
    }
  }

  const imageCache = new Map()
  for (const node of layout.nodes) {
    for (const image of node.images || (node.image ? [node.image] : [])) {
      if (!image?.src || imageCache.has(image.src)) continue
      try {
        imageCache.set(image.src, await preparePdfImage(image.src, theme.canvas))
      } catch {
        imageCache.set(image.src, null)
      }
    }
  }
  const imageList = []
  const imageIndex = new Map()
  for (const [src, image] of imageCache) {
    if (!image) continue
    imageIndex.set(src, imageList.length)
    imageList.push(image)
  }

  const roundedRectOps = (x, y, width, height, radius) => {
    const r = Math.max(0, Math.min(radius, width / 2, height / 2))
    const k = 0.5522847498 * r
    const p = (px, py) => `${fmt(projectX(px))} ${fmt(projectY(py))}`
    const ops = []
    ops.push(`${p(x + r, y)} m`)
    ops.push(`${p(x + width - r, y)} l`)
    ops.push(`${p(x + width - r + k, y)} ${p(x + width, y + r - k)} ${p(x + width, y + r)} c`)
    ops.push(`${p(x + width, y + height - r)} l`)
    ops.push(
      `${p(x + width, y + height - r + k)} ${p(x + width - r + k, y + height)} ${p(
        x + width - r,
        y + height
      )} c`
    )
    ops.push(`${p(x + r, y + height)} l`)
    ops.push(
      `${p(x + r - k, y + height)} ${p(x, y + height - r + k)} ${p(x, y + height - r)} c`
    )
    ops.push(`${p(x, y + r)} l`)
    ops.push(`${p(x, y + r - k)} ${p(x + r - k, y)} ${p(x + r, y)} c`)
    ops.push('h')
    return ops.join(' ')
  }

  const drawTextRun = (x, y, text, options) => {
    if (!text) return
    const raw = String(text)
    if (SUPERSCRIPT_MAP[raw] || SUBSCRIPT_MAP[raw] || /[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎]/.test(raw)) {
      // 含角标：逐字符绘制，按原总宽均分位置，避免后续文字错位。
      const chars = Array.from(raw)
      const unit = options.width ? options.width / chars.length : 0
      chars.forEach((char, index) => {
        const sup = SUPERSCRIPT_MAP[char]
        const sub = SUBSCRIPT_MAP[char]
        const mapped = sup || sub || char
        const scaleSize = sup || sub ? 0.66 : 1
        const raise = sup ? options.size * 0.36 : sub ? -options.size * 0.14 : 0
        drawTextRun(x + unit * index, y - raise, mapped, {
          ...options,
          size: options.size * scaleSize,
          width: unit || estimatePdfWidth(mapped, options.size * scaleSize),
        })
      })
      return
    }
    content.push('BT')
    content.push(`/F1 ${fmt(options.size * scale)} Tf`)
    content.push(`${fmt((options.letterSpacing || 0) * scale)} Tc`)
    fill(options.color)
    const skew = options.italic ? 0.2 : 0
    content.push(
      `1 0 ${fmt(skew)} 1 ${fmt(projectX(x))} ${fmt(
        projectY(y + options.size * 0.36)
      )} Tm`
    )
    // 内置宋体与画布字体度量不同：按目标宽度水平缩放，保证字距与后续分段位置跟画布一致。
    const targetWidth = Number(options.width) || 0
    const pdfWidth = estimatePdfWidth(text, options.size * scale, (options.letterSpacing || 0) * scale)
    if (targetWidth > 0 && pdfWidth > 0) {
      const horizontal = Math.max(40, Math.min(220, (targetWidth * scale * 100) / pdfWidth))
      content.push(`${fmt(horizontal)} Tz`)
    }
    if (options.bold) {
      stroke(options.color)
      content.push(`2 Tr ${fmt(Math.max(0.2, options.size * scale * 0.035))} w`)
    }
    content.push(`<${toUtf16Hex(text)}> Tj`)
    if (options.bold) content.push('0 Tr')
    content.push('100 Tz')
    content.push('ET')
    if (options.underline) {
      content.push('q')
      stroke(options.color)
      lineWidth(0.8)
      const lineY = y + options.size * 0.55
      content.push(
        `${fmt(projectX(x))} ${fmt(projectY(lineY))} m ${fmt(
          projectX(x + (options.width || 0))
        )} ${fmt(projectY(lineY))} l S`
      )
      content.push('Q')
    }
    if (options.strike) {
      content.push('q')
      stroke(options.color)
      lineWidth(0.7)
      const lineY = y + options.size * 0.32
      content.push(
        `${fmt(projectX(x))} ${fmt(projectY(lineY))} m ${fmt(
          projectX(x + (options.width || 0))
        )} ${fmt(projectY(lineY))} l S`
      )
      content.push('Q')
    }
  }

  for (const node of layout.nodes) {
    const isRoot = node.depth === 0
    const isBranch = node.depth === 1
    const branchColor = node.color || theme.primary
    const radius = isRoot ? 16 : isBranch ? 13 : 11
    const nodeFill = isRoot ? node.bg || theme.primary : isBranch ? node.bg || branchColor : node.bg || NODE_FILL
    const nodeStroke = isRoot ? theme.primary : isBranch ? branchColor : branchColor || NODE_BORDER
    const strokeWidth = isRoot ? 2 : isBranch ? 1.5 : 1.3
    const baseColor = nodeTextColor(node, theme)
    const originX = node.x - node.w / 2
    const originY = node.y - node.h / 2

    content.push('q')
    fill(nodeFill)
    stroke(nodeStroke)
    lineWidth(strokeWidth)
    content.push(roundedRectOps(originX, originY, node.w, node.h, radius))
    content.push('B')
    content.push('Q')

    for (const image of node.images || (node.image ? [node.image] : [])) {
      if (!image?.src || !imageIndex.has(image.src)) continue
      const index = imageIndex.get(image.src)
      content.push('q')
      content.push(
        `${fmt(image.w * scale)} 0 0 ${fmt(image.h * scale)} ${fmt(
          projectX(node.x + image.x)
        )} ${fmt(projectY(node.y + image.y + image.h))} cm /Im${index} Do`
      )
      content.push('Q')
    }

    const blocks =
      node.textBlocks && node.textBlocks.length
        ? node.textBlocks
        : [{ lines: node.lines, highlights: node.highlights, textOffsetY: node.textOffsetY }]

    for (const block of blocks) {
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
        const x = node.x + lineLeft + item.x
        const centerY =
          node.y +
          block.textOffsetY +
          (item.line - (block.lines.length - 1) / 2) * node.lineHeight
        const minY = originY + 1
        const maxY = originY + node.h - 1 - height
        const y = Math.max(minY, Math.min(Math.max(minY, maxY), centerY - height / 2))
        content.push('q')
        fill(HIGHLIGHT_FILL)
        content.push(roundedRectOps(x, y, item.width, height, 1.5))
        content.push('f')
        content.push('Q')
      }

      block.lines.forEach((line, lineIndex) => {
        const align = line.align || node.align
        const lineLeft =
          textX(node, line) -
          (align === 'center' ? line.width / 2 : align === 'right' ? line.width : 0)
        const lineY =
          node.y +
          block.textOffsetY +
          (lineIndex - (block.lines.length - 1) / 2) * node.lineHeight
        let cursor = 0
        for (const segment of line.segments || []) {
          const color =
            segment.hl && node.depth <= 1 ? '#171A2B' : segment.color || baseColor
          drawTextRun(node.x + lineLeft + cursor, lineY, segment.text, {
            size: node.fontSize,
            color,
            bold: segment.bold,
            italic: segment.italic,
            underline: segment.underline,
            strike: segment.strike,
            letterSpacing: node.letterSpacing,
            width: segment.width,
          })
          cursor += segment.width
        }
      })
    }

    if (node.table) {
      const tableX = node.x + node.table.x
      const tableY = node.y + node.table.y
      content.push('q')
      fill(NODE_FILL)
      stroke(NODE_BORDER)
      lineWidth(1)
      content.push(roundedRectOps(tableX, tableY, node.table.width, node.table.height, 6))
      content.push('B')
      content.push('Q')
      for (let row = 0; row < node.table.rows; row += 1) {
        for (let col = 0; col < node.table.cols; col += 1) {
          const x = tableX + tableCellX(node, col)
          const y = tableY + tableCellY(node, row)
          content.push('q')
          stroke(theme.border)
          lineWidth(1)
          content.push(
            `${fmt(projectX(x))} ${fmt(projectY(y))} ${fmt(node.table.colWidths[col] * scale)} ${fmt(
              node.table.rowHeights[row] * scale
            )} re S`
          )
          content.push('Q')
          // 单元格文本直接消费布局阶段的几何（cellGeom），换行与对齐和画布/PNG 完全一致。
          const cell = node.table.cellGeom?.[row]?.[col]
          const lines = cell?.lines || []
          const cellWidth = node.table.colWidths[col]
          const cellHeight = node.table.rowHeights[row]
          const cellAlign = cell?.align || 'center'
          const cellPad = 6
          const lineHeight = 12
          lines.forEach((line, lineIndex) => {
            if (!line.segments.length) return
            const lineWidth = line.textWidth ?? line.width ?? 0
            const lineX =
              cellAlign === 'left'
                ? x + cellPad
                : cellAlign === 'right'
                  ? x + cellWidth - cellPad - lineWidth
                  : x + cellWidth / 2 - lineWidth / 2
            const lineY =
              y +
              (cell?.textOffsetY ?? cellHeight / 2 - (lines.length - 1) * lineHeight / 2) +
              lineIndex * lineHeight
            let cursorX = lineX
            line.segments.forEach((segment) => {
              if (segment.text) {
                drawTextRun(cursorX, lineY, segment.text, {
                  size: segment.fontSize || 11,
                  color: segment.color || theme.text,
                  bold: !!segment.bold,
                  italic: !!segment.italic,
                  underline: !!segment.underline,
                  strike: !!segment.strike,
                  width: segment.width,
                })
              }
              cursorX += segment.width
            })
          })
        }
      }
    }
  }

  const contentBytes = new TextEncoder().encode(content.join('\n'))
  const imageObjectStart = 8
  const imageObjects = imageList.map((image, index) => {
    const header = `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${
      image.height
    } /ColorSpace /${image.colorSpace} /BitsPerComponent 8 /Filter /${image.filter} /Length ${
      image.bytes.length
    } >>\nstream\n`
    return { header, bytes: image.bytes, objectNumber: imageObjectStart + index }
  })
  const resourceImages = imageObjects
    .map((image, index) => `/Im${index} ${image.objectNumber} 0 R`)
    .join(' ')
  const resources = `<< /Font << /F1 5 0 R >> ${
    resourceImages ? `/XObject << ${resourceImages} >> ` : ''
  }>>`
  const pageObject = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(pageWidth)} ${fmt(
    pageHeight
  )}] /Resources ${resources} /Contents 4 0 R >>`

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    pageObject,
    null,
    '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [6 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> /FontDescriptor 7 0 R /DW 1000 >>',
    '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 4 /FontBBox [-25 -244 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 80 >>',
  ]

  const encoder = new TextEncoder()
  const chunks = []
  let byteLength = 0
  const raw = (value) => {
    const bytes = typeof value === 'string' ? encoder.encode(value) : value
    chunks.push(bytes)
    byteLength += bytes.length
  }
  const offsets = [0]
  const addObject = (number, parts) => {
    offsets[number] = byteLength
    raw(`${number} 0 obj\n`)
    for (const part of parts) raw(part)
    raw('\nendobj\n')
  }

  raw('%PDF-1.4\n')
  objects.forEach((body, index) => {
    if (index === 3) {
      addObject(index + 1, [
        `<< /Length ${contentBytes.length} >>\nstream\n`,
        contentBytes,
        '\nendstream',
      ])
    } else {
      addObject(index + 1, [body])
    }
  })
  for (const image of imageObjects) {
    addObject(image.objectNumber, [image.header, image.bytes, '\nendstream'])
  }

  const xrefStart = byteLength
  const totalObjects = objects.length + imageObjects.length
  raw(`xref\n0 ${totalObjects + 1}\n0000000000 65535 f \n`)
  for (let number = 1; number <= totalObjects; number += 1) {
    raw(`${String(offsets[number] || 0).padStart(10, '0')} 00000 n \n`)
  }
  raw(
    `trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`
  )

  const binary = new Uint8Array(byteLength)
  let cursor = 0
  for (const chunk of chunks) {
    binary.set(chunk, cursor)
    cursor += chunk.length
  }
  let output = ''
  const block = 0x8000
  for (let index = 0; index < binary.length; index += block) {
    output += String.fromCharCode(...binary.subarray(index, index + block))
  }
  return btoa(output)
}
