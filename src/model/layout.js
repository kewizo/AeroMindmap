import { normalizeHighlightRanges } from './mindmap'
import { parseRich, splitRichMedia } from './rich'

// 表格单元格排版常量：画布、PNG、PDF 共用，保证换行与对齐完全一致。
export const CELL_TEXT_FONT = 11
export const CELL_LINE_HEIGHT = 12
export const CELL_PAD_X = 6
export const CELL_PAD_Y = 4

// 前 10 个为常用色，色相间隔大；其余按色相环顺序补足，尽量不循环。
export const BRANCH_COLORS = [
  '#ED121B',
  '#0B8E3A',
  '#1272ED',
  '#DB2499',
  '#399306',
  '#11809C',
  '#A247F5',
  '#DD370E',
  '#06937C',
  '#7661E5',
  '#CA531C',
  '#BF5808',
  '#A7691B',
  '#9B6E0D',
  '#8E7510',
  '#918608',
  '#818514',
  '#798E0B',
  '#678811',
  '#5A9009',
  '#4A8712',
  '#318816',
  '#1C8D0C',
  '#0F8A0F',
  '#089118',
  '#158A31',
  '#11884A',
  '#09905A',
  '#128766',
  '#15847F',
  '#0C828D',
  '#0A80B8',
  '#1D7AC3',
  '#3C73E7',
  '#496BF3',
  '#5D69E9',
  '#564FF8',
  '#8156F0',
  '#9255EC',
  '#AA45E3',
  '#BE25EF',
  '#C71BDE',
  '#D30DD3',
  '#D31DBD',
  '#DC09AA',
  '#E61481',
  '#E6196B',
  '#ED0C4B',
  '#E02E4B',
  '#E43021',
]

export const BRANCH_COUNT = BRANCH_COLORS.length

const branchPaletteCache = new Map()

function parseHexColor(hex) {
  const value = String(hex || '').trim()
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) return null
  const raw = value.length === 4 ? value.replace(/(.)/g, '$1$1').slice(1) : value.slice(1)
  const num = parseInt(raw, 16)
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 }
}

function rgbToHsl({ r, g, b }) {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return { h: 0, s: 0, l }
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0)
  else if (max === gn) h = (bn - rn) / d + 2
  else h = (rn - gn) / d + 4
  return { h: h * 60, s, l }
}

function hslToHex(h, s, l) {
  const hue = ((h % 360) + 360) % 360
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = l - c / 2
  let rgb
  if (hue < 60) rgb = [c, x, 0]
  else if (hue < 120) rgb = [x, c, 0]
  else if (hue < 180) rgb = [0, c, x]
  else if (hue < 240) rgb = [0, x, c]
  else if (hue < 300) rgb = [x, 0, c]
  else rgb = [c, 0, x]
  return `#${rgb
    .map((value) => Math.round((value + m) * 255).toString(16).padStart(2, '0'))
    .join('')}`.toUpperCase()
}

/**
 * 按主题主色生成协调的分支配色：
 * 统一饱和度与明度，色相以 100° 步长错开，既避开主题色本身，
 * 又保证相邻分支颜色差异明显，避免出现多组相近的绿/青色。
 */
export function buildBranchPalette(primary) {
  const key = String(primary || '')
  if (branchPaletteCache.has(key)) return branchPaletteCache.get(key)
  const rgb = parseHexColor(key)
  if (!rgb) {
    branchPaletteCache.set(key, BRANCH_COLORS)
    return BRANCH_COLORS
  }
  const hsl = rgbToHsl(rgb)
  const saturation = Math.max(0.5, Math.min(0.72, hsl.s || 0.5))
  const colors = Array.from({ length: 18 }, (_, index) =>
    hslToHex(hsl.h + 30 + index * 100, saturation, 0.44)
  )
  branchPaletteCache.set(key, colors)
  return colors
}

export const NODE_PAD_X = 14
export const NODE_PAD_Y = 10
export const LINE_H = 20

// 字体栈唯一来源：优先读 CSS 变量 --node-font（卡片渲染与测量共用同一处声明），
// 无 DOM 环境时退回同一份常量，避免两边各写一份字体导致测量与渲染不一致。
export const NODE_FONT_FALLBACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif'

export function nodeFontStack() {
  if (typeof document === 'undefined' || !document.documentElement) return NODE_FONT_FALLBACK
  const value = getComputedStyle(document.documentElement).getPropertyValue('--node-font')
  return String(value || '').trim() || NODE_FONT_FALLBACK
}

const FONT = 14
const ROOT_FONT = 17
const PAD_X = NODE_PAD_X
const PAD_Y = 10
const MIN_W = 76
const ROOT_MIN_W = 108
const ROOT_H = 52
const NODE_MIN_H = 40

let domMeasurer = null
let domMeasureSpan = null
let measureCtx = null
const widthCache = new Map()
const renderedWidthCache = new Map()

function ensureDomMeasurer() {
  if (typeof document === 'undefined' || !document.body) return null
  if (!domMeasurer) {
    domMeasurer = document.createElement('div')
    domMeasurer.setAttribute('aria-hidden', 'true')
    domMeasurer.style.cssText =
      'position:absolute;left:-99999px;top:0;visibility:hidden;pointer-events:none;contain:layout style;white-space:pre;'
    domMeasureSpan = document.createElement('span')
    domMeasureSpan.className = 'text-measure-line'
    domMeasureSpan.style.cssText = 'display:inline-block;white-space:pre;'
    domMeasurer.appendChild(domMeasureSpan)
    document.body.appendChild(domMeasurer)
  }
  return domMeasureSpan
}

/**
 * DOM 测量：与 .node-card-line 完全相同的字体族/字号/字重/字距/white-space，
 * 用 Range 量字形范围宽度（与渲染后卡片上的量法一致）。
 * 返回 null 表示当前环境没有 DOM（SSR/单测），调用方退回 SVG/canvas 兜底。
 */
export function measureDomText(text, size, weight = 500, letterSpacing = 0) {
  const span = ensureDomMeasurer()
  if (!span) return null
  const content = String(text ?? '')
  if (!content) return 0
  span.style.fontFamily = nodeFontStack()
  span.style.fontSize = `${size}px`
  span.style.fontWeight = String(weight)
  span.style.letterSpacing = `${letterSpacing}px`
  span.style.lineHeight = '1'
  span.textContent = content
  const range = document.createRange()
  range.selectNodeContents(span)
  const rect = range.getBoundingClientRect()
  const width = rect.width || rect.right - rect.left
  return Number.isFinite(width) && width > 0 ? width : null
}

/** 行盒高度实测：与卡片 inline line-height 同一引擎、同一字体。 */
export function measureDomLineHeight(size, weight, lineHeightPx) {
  const span = ensureDomMeasurer()
  if (!span) return null
  span.style.fontFamily = nodeFontStack()
  span.style.fontSize = `${size}px`
  span.style.fontWeight = String(weight)
  span.style.letterSpacing = '0px'
  span.style.lineHeight = `${lineHeightPx}px`
  span.textContent = '中Ag'
  const height = span.getBoundingClientRect().height
  return Number.isFinite(height) && height > 0 ? height : null
}

function measureWithCanvas(str, size, weight) {
  if (typeof document === 'undefined') return 0
  if (!measureCtx) {
    measureCtx = document.createElement('canvas').getContext('2d')
  }
  measureCtx.font = `${weight} ${size}px ${nodeFontStack()}`
  return measureCtx.measureText(str).width
}

function measure(str, size, weight = 500) {
  const key = `${size}|${weight}|${str}`
  const cached = widthCache.get(key)
  if (cached !== undefined) return cached
  const domWidth = measureDomText(str, size, weight, 0)
  const width = domWidth === null ? measureWithCanvas(str, size, weight) : domWidth
  if (widthCache.size > 4000) widthCache.clear()
  widthCache.set(key, width)
  return width
}

let svgMeasurer = null
let svgMeasureText = null

function measureWithSvg(text, size, weight, letterSpacing) {
  if (typeof document === 'undefined' || !document.body) return null
  if (!svgMeasurer) {
    svgMeasurer = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svgMeasurer.setAttribute('width', '0')
    svgMeasurer.setAttribute('height', '0')
    svgMeasurer.setAttribute(
      'style',
      'position:absolute;left:-9999px;top:-9999px;overflow:hidden;opacity:0;pointer-events:none;'
    )
    svgMeasureText = document.createElementNS('http://www.w3.org/2000/svg', 'text')
    svgMeasureText.setAttribute('xml:space', 'preserve')
    svgMeasurer.appendChild(svgMeasureText)
    document.body.appendChild(svgMeasurer)
  }
  svgMeasureText.setAttribute(
    'style',
    `font-family:${nodeFontStack()};white-space:pre;font-size:${size}px;font-weight:${weight};letter-spacing:${letterSpacing}px;`
  )
  svgMeasureText.textContent = text
  const width = svgMeasureText.getComputedTextLength()
  return Number.isFinite(width) ? width : null
}

/**
 * 文本宽度：DOM（与卡片同一引擎/字体）优先，SVG getComputedTextLength 次之，canvas 兜底。
 * Android 上 SVG 与 DOM 的字体回退可能不同，所以 SVG 只作为没有 DOM 时的兜底。
 */
function measureRendered(text, size, weight, letterSpacing) {
  const content = String(text ?? '')
  if (!content) return 0
  const key = `${size}|${weight}|${letterSpacing}|${content}`
  const cached = renderedWidthCache.get(key)
  if (cached !== undefined) return cached

  let width = measureDomText(content, size, weight, letterSpacing)
  if (width === null) width = measureWithSvg(content, size, weight, letterSpacing)
  if (width === null || !Number.isFinite(width)) {
    width = measureWithCanvas(content, size, weight) + letterSpacing * Array.from(content).length
  }
  if (renderedWidthCache.size > 4000) renderedWidthCache.clear()
  renderedWidthCache.set(key, width)
  return width
}

// 供只读表格等场景按真实字体测量文本宽度，保证对齐位置与渲染一致。
export function measureRenderedWidth(text, size, weight = 500, letterSpacing = 0) {
  return measureRendered(text, size, weight, letterSpacing)
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

/**
 * 多图统一尺寸：垂直排列时所有图片同宽、高度各自按比例；
 * 水平排列时所有图片同高（行高一致）、宽度按各自比例。
 * 统一值存在 node.imageSize 上（垂直为宽度、水平为高度），
 * 画布、缩略图、大纲与 PNG/PDF/SVG 导出都从这里取几何，保证完全一致。
 * 返回 items 的坐标以分组左上角为原点。
 */
export function resolveImageGroup(node, options = {}) {
  const cap = Math.max(24, Number(options.cap) || 276)
  const maxHeight = Number(options.maxHeight) || Infinity
  const list = (
    Array.isArray(node?.images) && node.images.length
      ? node.images
      : node?.image && node.image.src
        ? [node.image]
        : []
  )
    .filter((item) => item && item.src)
    .map((item) => {
      const naturalW = Math.max(1, Number(item.w) || 1)
      const naturalH = Math.max(1, Number(item.h) || 1)
      return { src: item.src, ratio: naturalW / naturalH, naturalW }
    })
  const horizontal = node?.imageLayout === 'horizontal' && list.length > 1
  if (!list.length) {
    return { layout: horizontal ? 'horizontal' : 'vertical', width: 0, height: 0, items: [], gap: 8 }
  }

  const first = node.images?.[0] || node.image || {}
  const storedFirst = Number(first.displayW)
  const base = Number(node.imageSize) > 0
    ? Number(node.imageSize)
    : storedFirst > 0
      ? storedFirst
      : list[0].naturalW
  const gap = 8

  if (!horizontal) {
    // 垂直：所有图片共用同一宽度；气泡模式再把宽度收进高度上限，仍保持同宽。
    const minRatio = Math.min(...list.map((item) => item.ratio))
    let width = Math.min(Math.max(24, base), cap)
    if (Number.isFinite(maxHeight)) width = Math.min(width, maxHeight * minRatio)
    width = Math.max(4, width)
    const items = list.map((item) => ({ src: item.src, w: width, h: width / item.ratio }))
    return { layout: 'vertical', width, height: 0, items, gap }
  }

  // 水平：行高统一，宽度 = 行高 × 各自宽高比；总宽超上限时先把间距压到 2，
  // 再按可用宽度收行高，保证不溢出、也不出现某张图单独变小。
  const ratioSum = list.reduce((sum, item) => sum + item.ratio, 0)
  let useGap = gap
  if (base * ratioSum + gap * (list.length - 1) > cap) useGap = 2
  const available = Math.max(1, cap - useGap * (list.length - 1))
  let height = Math.min(base, available / ratioSum)
  if (Number.isFinite(maxHeight)) height = Math.min(height, maxHeight)
  height = Math.max(1, height)
  let cursor = 0
  const items = list.map((item) => {
    const width = height * item.ratio
    const placed = { src: item.src, w: width, h: height, x: cursor, y: 0 }
    cursor += width + useGap
    return placed
  })
  return { layout: 'horizontal', width: cursor - useGap, height, items, gap: useGap }
}

function resolveBase(node, depth) {
  const style = node.style || {}
  const fontSize = clamp(Number(style.fontSize) || (depth === 0 ? ROOT_FONT : FONT), 10, 36)
  return {
    fontSize,
    bold: typeof style.bold === 'boolean' ? style.bold : depth <= 1,
    italic: !!style.italic,
    underline: !!style.underline,
    // 节点文字默认水平左对齐：同级节点首字才会自然落在同一条竖线上。
    // 显式设置过的对齐写在段落上（alignExplicit），不走这里。
    align: ['left', 'center', 'right'].includes(style.align) ? style.align : 'left',
    color: style.color || '',
    bg: style.bg || '',
    letterSpacing: clamp(Number(style.letterSpacing) || 0, -2, 8),
    lineSpacing: clamp(Number(style.lineSpacing) || 1.42, 1, 2.6),
    branchLine:
      style.branchLine === 'dashed' || style.branchLine === 'dotted' ? style.branchLine : 'solid',
    branchArrow:
      style.branchArrow === 'end' || style.branchArrow === 'start' || style.branchArrow === 'both'
        ? style.branchArrow
        : 'none',
    // 节点文字的垂直对齐：上/中/下，参与排版与导出。
    vAlign: style.vAlign === 'top' || style.vAlign === 'bottom' ? style.vAlign : 'middle',
    highlightRanges: style.highlightRanges,
  }
}

function buildRunsFromHtml(html, base) {
  return toRunItems(parseRich(html), base)
}

function toRunItems(runs, base) {
  let offset = 0
  return runs.map((run) => {
    const item = {
      text: run.text,
      bold: base.bold || !!run.bold,
      italic: base.italic || !!run.italic,
      underline: base.underline || !!run.underline,
      strike: !!run.strike,
      code: !!run.code,
      href: run.href || '',
      color: run.color || '',
      fontSize: Number.parseFloat(run.fontSize) || 0,
      start: offset,
    }
    offset += run.text.length
    return item
  })
}

function wrapRuns(runs, maxWidth, size, letterSpacing = 0, highlightRanges = [], startChar = 0) {
  const lines = []
  let current = { segments: [], width: 0 }
  let charIndex = startChar

  const isHighlighted = (index) =>
    highlightRanges.some(([start, end]) => index >= start && index < end)

  const startLine = () => {
    lines.push(current)
    current = { segments: [], width: 0 }
  }
  const addSegment = (run, text, hl) => {
    if (!text) return
    const runSize = Number.parseFloat(run.fontSize) || size
    const width = measureRendered(text, runSize, run.bold ? 700 : 500, letterSpacing)
    current.segments.push({
      text,
      bold: run.bold,
      italic: run.italic,
      underline: run.underline,
      strike: !!run.strike,
      code: !!run.code,
      href: run.href || '',
      color: run.color || '',
      fontSize: runSize,
      hl,
      width,
    })
  }

  for (const run of runs) {
    let buffer = ''
    let bufferHl = false
    const flush = () => {
      if (!buffer) return
      addSegment(run, buffer, bufferHl)
      buffer = ''
    }
    for (const ch of Array.from(run.text)) {
      if (ch === '\n') {
        flush()
        charIndex += 1
        startLine()
        continue
      }
      const hl = isHighlighted(charIndex)
      const runSize = Number.parseFloat(run.fontSize) || size
      const charWidth = measure(ch, runSize, run.bold ? 700 : 500) + letterSpacing
      if (current.width > 0 && current.width + charWidth > maxWidth) {
        flush()
        startLine()
      }
      if (buffer && hl !== bufferHl) flush()
      bufferHl = hl
      buffer += ch
      current.width += charWidth
      charIndex += ch.length
    }
    flush()
  }
  lines.push(current)

  if (!lines.length) lines.push({ segments: [], width: 0 })

  // 末尾由占位换行产生的空行不应参与排版；但只包含空格的段落是用户内容，必须保留。
  while (lines.length > 1) {
    const last = lines[lines.length - 1]
    if (last.segments.some((segment) => String(segment.text ?? '') !== '')) break
    lines.pop()
  }

  for (const line of lines) {
    line.width = line.segments.reduce((sum, segment) => sum + segment.width, 0)
  }

  return lines
}

function collectHighlights(lines) {
  const highlights = []
  lines.forEach((line, lineIndex) => {
    let cursor = 0
    for (const segment of line.segments) {
      if (segment.hl && segment.width > 0) {
        highlights.push({ line: lineIndex, x: cursor, width: segment.width })
      }
      cursor += segment.width
    }
  })
  return highlights
}

function countDescendants(node) {
  let total = 0
  for (const child of node.children) total += 1 + countDescendants(child)
  return total
}

/**
 * 轻量树形布局，支持双向 / 仅右侧 / 仅左侧 / 组织结构图四种模式，
 * 连线支持曲线 / 直线 / 折线，并返回富文本行片段供 SVG 渲染。
 */
const RELATION_MARGIN = 12

function expandNodeRect(node, margin = RELATION_MARGIN) {
  return {
    l: node.x - node.w / 2 - margin,
    r: node.x + node.w / 2 + margin,
    t: node.y - node.h / 2 - margin,
    b: node.y + node.h / 2 + margin,
  }
}

/** 节点矩形在指定角度方向上的半径，用于气泡图避免父子节点互相压住。 */
function radialExtent(size, angle) {
  const cos = Math.abs(Math.cos(angle))
  const sin = Math.abs(Math.sin(angle))
  const denom = Math.max(cos / (size.width / 2), sin / (size.height / 2), 1e-6)
  return 1 / denom
}

function segmentHitsRect(a, b, rect) {
  let t0 = 0
  let t1 = 1
  const dx = b.x - a.x
  const dy = b.y - a.y
  const checks = [
    [-dx, a.x - rect.l],
    [dx, rect.r - a.x],
    [-dy, a.y - rect.t],
    [dy, rect.b - a.y],
  ]
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-6) {
      if (q < 0) return false
      continue
    }
    const ratio = q / p
    if (p < 0) {
      if (ratio > t1) return false
      if (ratio > t0) t0 = ratio
    } else {
      if (ratio < t0) return false
      if (ratio < t1) t1 = ratio
    }
  }
  return true
}

function segmentsCross(a, b, c, d) {
  const cross = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)
  const d1 = cross(c, d, a)
  const d2 = cross(c, d, b)
  const d3 = cross(a, b, c)
  const d4 = cross(a, b, d)
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
}

function pointOnSegment(point, a, b) {
  const cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x)
  if (Math.abs(cross) > 0.8) return false
  return (
    point.x >= Math.min(a.x, b.x) - 0.8 &&
    point.x <= Math.max(a.x, b.x) + 0.8 &&
    point.y >= Math.min(a.y, b.y) - 0.8 &&
    point.y <= Math.max(a.y, b.y) + 0.8
  )
}

function segmentsIntersect(a, b, c, d) {
  if (segmentsCross(a, b, c, d)) return true
  return (
    pointOnSegment(a, c, d) ||
    pointOnSegment(b, c, d) ||
    pointOnSegment(c, a, b) ||
    pointOnSegment(d, a, b)
  )
}

function pointSegmentDistance(point, a, b) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lengthSq = dx * dx + dy * dy
  if (!lengthSq) {
    const px = point.x - a.x
    const py = point.y - a.y
    return Math.sqrt(px * px + py * py)
  }
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSq))
  const px = point.x - (a.x + t * dx)
  const py = point.y - (a.y + t * dy)
  return Math.sqrt(px * px + py * py)
}

function segmentGap(a, b, c, d) {
  return Math.min(
    pointSegmentDistance(a, c, d),
    pointSegmentDistance(b, c, d),
    pointSegmentDistance(c, a, b),
    pointSegmentDistance(d, a, b)
  )
}

function sampleQuadratic(p0, p1, p2, steps = 10) {
  const points = []
  for (let index = 0; index <= steps; index += 1) {
    const t = index / steps
    const mt = 1 - t
    points.push({
      x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
      y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
    })
  }
  return points
}

/** 解析布局自身生成的 M/L/H/V/C/Q 路径，供关联线避让分支线使用。 */
function sampleSvgPath(d, curveSteps = 8) {
  const tokens = String(d || '').match(/[MLHVCQZ]|-?\d+(?:\.\d+)?/g) || []
  const points = []
  let cursor = { x: 0, y: 0 }
  let index = 0
  const push = (point) => {
    const last = points[points.length - 1]
    if (!last || Math.abs(last.x - point.x) > 0.01 || Math.abs(last.y - point.y) > 0.01) {
      points.push(point)
    }
  }
  while (index < tokens.length) {
    const command = tokens[index]
    index += 1
    if (command === 'M' || command === 'L') {
      cursor = { x: Number(tokens[index]), y: Number(tokens[index + 1]) }
      index += 2
      push({ ...cursor })
    } else if (command === 'H') {
      cursor = { x: Number(tokens[index]), y: cursor.y }
      index += 1
      push({ ...cursor })
    } else if (command === 'V') {
      cursor = { x: cursor.x, y: Number(tokens[index]) }
      index += 1
      push({ ...cursor })
    } else if (command === 'C') {
      const c1 = { x: Number(tokens[index]), y: Number(tokens[index + 1]) }
      const c2 = { x: Number(tokens[index + 2]), y: Number(tokens[index + 3]) }
      const end = { x: Number(tokens[index + 4]), y: Number(tokens[index + 5]) }
      index += 6
      for (const point of sampleCubic(cursor, c1, c2, end, curveSteps)) push(point)
      cursor = end
    } else if (command === 'Q') {
      const control = { x: Number(tokens[index]), y: Number(tokens[index + 1]) }
      const end = { x: Number(tokens[index + 2]), y: Number(tokens[index + 3]) }
      index += 4
      for (const point of sampleQuadratic(cursor, control, end, curveSteps)) push(point)
      cursor = end
    }
  }
  return points
}

function roundedOrthogonalPath(points, radius = 12) {
  if (points.length < 2) return ''
  if (points.length === 2) {
    return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)} L ${points[1].x.toFixed(
      1
    )} ${points[1].y.toFixed(1)}`
  }
  const toward = (from, to, distance) => {
    const dx = to.x - from.x
    const dy = to.y - from.y
    const length = Math.hypot(dx, dy) || 1
    return { x: from.x + (dx / length) * distance, y: from.y + (dy / length) * distance }
  }
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`
  for (let index = 1; index < points.length - 1; index += 1) {
    const prev = points[index - 1]
    const corner = points[index]
    const next = points[index + 1]
    const before = toward(corner, prev, Math.min(radius, Math.hypot(corner.x - prev.x, corner.y - prev.y) / 2))
    const after = toward(corner, next, Math.min(radius, Math.hypot(next.x - corner.x, next.y - corner.y) / 2))
    d += ` L ${before.x.toFixed(1)} ${before.y.toFixed(1)} Q ${corner.x.toFixed(1)} ${corner.y.toFixed(
      1
    )} ${after.x.toFixed(1)} ${after.y.toFixed(1)}`
  }
  const last = points[points.length - 1]
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`
  return d
}

function dedupePoints(points) {
  const result = []
  for (const point of points) {
    const last = result[result.length - 1]
    if (!last || Math.abs(last.x - point.x) > 0.4 || Math.abs(last.y - point.y) > 0.4) {
      result.push({ x: point.x, y: point.y })
    }
  }
  return result
}

function pathLength(points) {
  let length = 0
  for (let index = 1; index < points.length; index += 1) {
    length += Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y)
  }
  return length
}

/** 直角连线的候选折点：中点主干、靠近父节点的短支干、靠近子节点的接入干。 */
function orthogonalCandidates(start, end, axis) {
  const list = []
  if (axis === 'h') {
    const dir = Math.sign(end.x - start.x) || 1
    const span = Math.abs(end.x - start.x)
    const trunkOffset = Math.min(26, Math.max(10, span * 0.45))
    const trunks = [(start.x + end.x) / 2, start.x + dir * trunkOffset, end.x - dir * trunkOffset]
    for (const x of trunks) {
      if (dir * (x - start.x) < 2 || dir * (end.x - x) < 2) continue
      list.push([start, { x, y: start.y }, { x, y: end.y }, end])
    }
    if (!list.length) {
      list.push([start, { x: start.x, y: end.y }, end])
      list.push([start, { x: end.x, y: start.y }, end])
    }
  } else {
    const dir = Math.sign(end.y - start.y) || 1
    const span = Math.abs(end.y - start.y)
    const trunkOffset = Math.min(26, Math.max(10, span * 0.45))
    const trunks = [(start.y + end.y) / 2, start.y + dir * trunkOffset, end.y - dir * trunkOffset]
    for (const y of trunks) {
      if (dir * (y - start.y) < 2 || dir * (end.y - y) < 2) continue
      list.push([start, { x: start.x, y }, { x: end.x, y }, end])
    }
    if (!list.length) {
      list.push([start, { x: end.x, y: start.y }, end])
      list.push([start, { x: start.x, y: end.y }, end])
    }
  }
  return list
}

/**
 * 直角连线路由：按主方向生成若干折线候选，避开其他节点矩形后取最优。
 * 取代原来固定取中点的 H-V-H / V-H-V，减少穿节点和别扭的长横线。
 */
function orthogonalRoute(parent, child, axis, obstacles) {
  const dirH = Math.sign(child.x - parent.x) || 1
  const dirV = Math.sign(child.y - parent.y) || 1
  let start
  let end
  if (axis === 'h') {
    start = { x: parent.x + (dirH * parent.w) / 2, y: parent.y }
    end = { x: child.x - (dirH * child.w) / 2, y: child.y }
  } else {
    start = { x: parent.x, y: parent.y + (dirV * parent.h) / 2 }
    end = { x: child.x, y: child.y - (dirV * child.h) / 2 }
  }

  let best = null
  for (const raw of orthogonalCandidates(start, end, axis)) {
    const points = dedupePoints(raw)
    if (points.length < 2) continue
    let hits = 0
    for (let index = 1; index < points.length; index += 1) {
      const a = points[index - 1]
      const b = points[index]
      for (const entry of obstacles) {
        if (entry.id === parent.id || entry.id === child.id) continue
        if (segmentHitsRect(a, b, entry.rect)) {
          hits += 1
          break
        }
      }
    }
    const score = pathLength(points) * 0.5 + hits * 900
    if (!best || score < best.score) best = { points, score }
  }

  if (!best) {
    const points = dedupePoints([start, end])
    return { path: roundedOrthogonalPath(points, 8), points }
  }
  return { path: roundedOrthogonalPath(best.points, 10), points: best.points }
}

function sampleCubic(p0, p1, p2, p3, steps = 32) {
  const points = []
  for (let index = 0; index <= steps; index += 1) {
    const t = index / steps
    const mt = 1 - t
    points.push({
      x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
      y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
    })
  }
  return points
}

const RELATION_NODE_CLEARANCE = 6
const RELATION_MIN_GAP = 6
const RELATION_LENGTH_FACTOR = 1.8
const RELATION_STUB = 12
const RELATION_CURVE_STEPS = 32

const RELATION_SIDE_VECTOR = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
}
const RELATION_SIDE_LIST = ['left', 'right', 'top', 'bottom']

function relationSideBetween(from, to) {
  const dx = to.x - from.x
  const dy = to.y - from.y
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'right' : 'left'
  return dy >= 0 ? 'bottom' : 'top'
}

/**
 * 统计每个节点已被分支线占用的边：
 * 子节点分支在节点朝外的一侧，父级连线在朝向父级的一侧；根节点按实际子节点所在侧统计。
 */
function buildRelationOccupancy(layout) {
  const occupied = new Map()
  const mark = (id, side) => {
    let set = occupied.get(id)
    if (!set) {
      set = new Set()
      occupied.set(id, set)
    }
    set.add(side)
  }
  for (const node of layout?.nodes || []) {
    const outward = node.side >= 0 ? 'right' : 'left'
    const inward = node.side >= 0 ? 'left' : 'right'
    if (node.parentId) {
      // 父节点这一侧有分支线接出，本节点这一侧有父级连线接入。
      mark(node.parentId, outward)
      mark(node.id, inward)
    }
    if (node.depth > 0 && node.childCount && !node.collapsed) mark(node.id, outward)
  }
  return occupied
}

/**
 * 关联线选边：优先朝向对方，但避开已有分支线占用的边，
 * 让引出/指向位置分散到空闲边，减少与分支线重叠。
 */
function chooseRelationSide(node, other, occupied) {
  const dx = other.x - node.x
  const dy = other.y - node.y
  const distance = Math.hypot(dx, dy) || 1
  const preferred = relationSideBetween(node, other)
  const blocked = occupied.get(node.id)
  let best = preferred
  let bestScore = Infinity
  for (const side of RELATION_SIDE_LIST) {
    const vector = RELATION_SIDE_VECTOR[side]
    let score = -((vector.x * dx + vector.y * dy) / distance) * 6
    if (side === preferred) score -= 1
    // 上下边作为备选，优先保持水平引线。
    if (side === 'top' || side === 'bottom') score += 8
    if (blocked?.has(side)) score += 60
    if (score < bestScore) {
      bestScore = score
      best = side
    }
  }
  return best
}

function relationPortPoint(node, side, ratio) {
  const halfW = node.w / 2
  const halfH = node.h / 2
  if (side === 'left') return { x: node.x - halfW, y: node.y - halfH + ratio * node.h }
  if (side === 'right') return { x: node.x + halfW, y: node.y - halfH + ratio * node.h }
  if (side === 'top') return { x: node.x - halfW + ratio * node.w, y: node.y - halfH }
  return { x: node.x - halfW + ratio * node.w, y: node.y + halfH }
}

/**
 * 固定端口分配：关联线统一从“朝向对方的一侧”进出；同一节点同一侧内，
 * 按另一端的位置排序后均匀分配端口，汇聚到同一节点的形状与箭头保持一致。
 */
function buildRelationPorts(relations, byId, occupied) {
  const grouped = new Map()
  const addEntry = (node, side, entry) => {
    let sides = grouped.get(node.id)
    if (!sides) {
      sides = new Map()
      grouped.set(node.id, sides)
    }
    let entries = sides.get(side)
    if (!entries) {
      entries = []
      sides.set(side, entries)
    }
    entries.push(entry)
  }
  const prepared = []
  for (const relation of relations) {
    const from = byId?.get(relation.from)
    const to = byId?.get(relation.to)
    if (!from || !to || from.id === to.id) continue
    const fromSide = chooseRelationSide(from, to, occupied)
    // 两端各自避开被分支线占用的边；通常仍是一进一出，减少端点重叠。
    const toSide = chooseRelationSide(to, from, occupied)
    prepared.push({ relation, from, to, fromSide, toSide })
    addEntry(from, fromSide, { relation, end: 'from', other: to })
    addEntry(to, toSide, { relation, end: 'to', other: from })
  }
  const ports = new Map()
  for (const [nodeId, sides] of grouped) {
    const node = byId.get(nodeId)
    for (const [side, entries] of sides) {
      const horizontalSide = side === 'left' || side === 'right'
      entries.sort((a, b) => {
        const av = horizontalSide ? a.other.y : a.other.x
        const bv = horizontalSide ? b.other.y : b.other.x
        if (Math.abs(av - bv) > 0.5) return av - bv
        const ax = horizontalSide ? a.other.x : a.other.y
        const bx = horizontalSide ? b.other.x : b.other.y
        if (Math.abs(ax - bx) > 0.5) return ax - bx
        return String(a.relation.id) < String(b.relation.id) ? -1 : 1
      })
      const maxIndex = entries.length
      const baseRatios = entries.map((_, index) => (index + 1) / (maxIndex + 1))
      // 分支线通常接在边中点，端口整体错开，避免箭头与分支起点重合。
      const avoidCenter = baseRatios.some((ratio) => Math.abs(ratio - 0.5) < 0.06)
      const ratios = avoidCenter
        ? baseRatios.map((ratio) => Math.min(0.9, ratio + 0.1))
        : baseRatios
      entries.forEach((entry, index) => {
        const point = relationPortPoint(node, side, ratios[index])
        const vector = RELATION_SIDE_VECTOR[side]
        const stub = {
          x: point.x + vector.x * RELATION_STUB,
          y: point.y + vector.y * RELATION_STUB,
        }
        let record = ports.get(entry.relation.id)
        if (!record) {
          record = {}
          ports.set(entry.relation.id, record)
        }
        record[entry.end] = { side, point, stub }
      })
    }
  }
  return prepared
    .map((item) => {
      const record = ports.get(item.relation.id)
      return { ...item, fromPort: record?.from, toPort: record?.to }
    })
    .filter((item) => item.fromPort && item.toPort)
}

function relationSegmentLength(a, b) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  return Math.sqrt(dx * dx + dy * dy)
}

function simplifyOrthogonalPoints(points) {
  const result = []
  for (const point of points) {
    const last = result[result.length - 1]
    if (last && Math.abs(last.x - point.x) < 0.01 && Math.abs(last.y - point.y) < 0.01) continue
    result.push(point)
    while (result.length >= 3) {
      const a = result[result.length - 3]
      const b = result[result.length - 2]
      const c = result[result.length - 1]
      const sameX = Math.abs(a.x - b.x) < 0.01 && Math.abs(c.x - b.x) < 0.01
      const sameY = Math.abs(a.y - b.y) < 0.01 && Math.abs(c.y - b.y) < 0.01
      if (!sameX && !sameY) break
      result.splice(result.length - 2, 1)
    }
  }
  return result
}

function quadraticPolyline(p0, control, p1, steps = RELATION_CURVE_STEPS) {
  const points = []
  for (let index = 0; index <= steps; index += 1) {
    const t = index / steps
    const mt = 1 - t
    points.push({
      x: mt * mt * p0.x + 2 * mt * t * control.x + t * t * p1.x,
      y: mt * mt * p0.y + 2 * mt * t * control.y + t * t * p1.y,
    })
  }
  return points
}

function linePath(p0, p1) {
  return `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} L ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`
}

function quadraticPath(p0, control, p1) {
  return `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} Q ${control.x.toFixed(1)} ${control.y.toFixed(
    1
  )} ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`
}

function polylinePath(points) {
  if (points.length < 2) return ''
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`
  for (let index = 1; index < points.length; index += 1) {
    d += ` L ${points[index].x.toFixed(1)} ${points[index].y.toFixed(1)}`
  }
  return d
}

/**
 * 候选路径的精确判交：
 * - 线段 vs 节点外扩矩形（最小间距 6px）
 * - 线段 vs 分支线段（精确相交）
 * - 线段 vs 已排布关联线（相交或最小距离 < 6px）
 */
function relationCandidateStats(points, context) {
  let nodeHit = false
  let branchCrossings = 0
  let overlap = false
  let length = 0
  const rects = context.rects
  const branchSegments = context.branchSegments
  const placed = context.placed
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]
    const b = points[index]
    length += relationSegmentLength(a, b)
    if (!nodeHit) {
      for (let r = 0; r < rects.length; r += 1) {
        if (segmentHitsRect(a, b, rects[r])) {
          nodeHit = true
          break
        }
      }
    }
    for (let s = 0; s < branchSegments.length; s += 1) {
      const segment = branchSegments[s]
      // 只统计真正穿越，贴着分支线平行走不算交叉。
      if (segmentsCross(a, b, segment.a, segment.b)) branchCrossings += 1
    }
    if (!overlap && placed.length) {
      for (let p = 0; p < placed.length && !overlap; p += 1) {
        const line = placed[p]
        for (let k = 1; k < line.length; k += 1) {
          const c = line[k - 1]
          const d = line[k]
          if (
            segmentsIntersect(a, b, c, d) ||
            segmentGap(a, b, c, d) < RELATION_MIN_GAP
          ) {
            overlap = true
            break
          }
        }
      }
    }
  }
  return { nodeHit, branchCrossings, overlap, length }
}

/** 候选枚举：直线 → 单弧（两侧 ±20/40/60/90）→ Z/L 折线。 */
function buildRelationCandidates(item) {
  const p0 = item.fromPort.point
  const p1 = item.toPort.point
  const candidates = [{ kind: 'line', points: [p0, p1], d: linePath(p0, p1) }]
  const dx = p1.x - p0.x
  const dy = p1.y - p0.y
  const distance = Math.sqrt(dx * dx + dy * dy)
  if (distance > 1) {
    const nx = -dy / distance
    const ny = dx / distance
    const mx = (p0.x + p1.x) / 2
    const my = (p0.y + p1.y) / 2
    for (const offset of [20, -20, 40, -40, 60, -60, 90, -90]) {
      const control = { x: mx + nx * offset, y: my + ny * offset }
      candidates.push({
        kind: 'arc',
        points: quadraticPolyline(p0, control, p1),
        d: quadraticPath(p0, control, p1),
      })
    }
  }
  const midX = (p0.x + p1.x) / 2
  const midY = (p0.y + p1.y) / 2
  const zVertical = simplifyOrthogonalPoints([
    p0,
    { x: midX, y: p0.y },
    { x: midX, y: p1.y },
    p1,
  ])
  candidates.push({ kind: 'z', points: zVertical, d: roundedOrthogonalPath(zVertical, 8) })
  const zHorizontal = simplifyOrthogonalPoints([
    p0,
    { x: p0.x, y: midY },
    { x: p1.x, y: midY },
    p1,
  ])
  candidates.push({ kind: 'z', points: zHorizontal, d: roundedOrthogonalPath(zHorizontal, 8) })
  const lHorizontal = simplifyOrthogonalPoints([p0, { x: p1.x, y: p0.y }, p1])
  candidates.push({ kind: 'l', points: lHorizontal, d: roundedOrthogonalPath(lHorizontal, 8) })
  const lVertical = simplifyOrthogonalPoints([p0, { x: p0.x, y: p1.y }, p1])
  candidates.push({ kind: 'l', points: lVertical, d: roundedOrthogonalPath(lVertical, 8) })
  return candidates
}

function ancestorChain(nodeId, byId) {
  const chain = []
  const guard = new Set()
  let cursor = byId.get(nodeId)
  while (cursor && !guard.has(cursor.id)) {
    chain.push(cursor)
    guard.add(cursor.id)
    cursor = cursor.parentId ? byId.get(cursor.parentId) : null
  }
  return chain
}

function offsetPolyline(points, offset) {
  if (points.length < 2) return points
  const result = []
  for (let index = 0; index < points.length; index += 1) {
    let nx = 0
    let ny = 0
    if (index > 0) {
      const dx = points[index].x - points[index - 1].x
      const dy = points[index].y - points[index - 1].y
      const length = Math.hypot(dx, dy) || 1
      nx += -dy / length
      ny += dx / length
    }
    if (index < points.length - 1) {
      const dx = points[index + 1].x - points[index].x
      const dy = points[index + 1].y - points[index].y
      const length = Math.hypot(dx, dy) || 1
      nx += -dy / length
      ny += dx / length
    }
    const norm = Math.hypot(nx, ny) || 1
    result.push({
      x: points[index].x + (nx / norm) * offset,
      y: points[index].y + (ny / norm) * offset,
    })
  }
  return result
}

function dedupeConsecutivePoints(points) {
  const result = []
  for (const point of points) {
    const last = result[result.length - 1]
    if (last && Math.abs(last.x - point.x) < 0.01 && Math.abs(last.y - point.y) < 0.01) continue
    result.push({ x: point.x, y: point.y })
  }
  return result
}

/** 在节点外侧从 from 绕到 to，避免切换分支线时穿过节点本身。 */
function routeAroundNode(node, from, to, pad = 4) {
  const halfW = node.w / 2
  const halfH = node.h / 2
  const strict = {
    l: node.x - halfW + 0.5,
    r: node.x + halfW - 0.5,
    t: node.y - halfH + 0.5,
    b: node.y + halfH - 0.5,
  }
  const corners = [
    { x: node.x - halfW - pad, y: node.y - halfH - pad },
    { x: node.x + halfW + pad, y: node.y - halfH - pad },
    { x: node.x + halfW + pad, y: node.y + halfH + pad },
    { x: node.x - halfW - pad, y: node.y + halfH + pad },
  ]
  let best = null
  let bestLength = Infinity
  for (const first of corners) {
    for (const second of corners) {
      const points = dedupeConsecutivePoints([from, first, second, to])
      let hit = false
      let length = 0
      for (let index = 1; index < points.length; index += 1) {
        if (segmentHitsRect(points[index - 1], points[index], strict)) {
          hit = true
          break
        }
        length += relationSegmentLength(points[index - 1], points[index])
      }
      if (!hit && length < bestLength) {
        bestLength = length
        best = points
      }
    }
  }
  return best || [from, to]
}

/** 分支线采样点的首尾弦可能擦到节点圆角，向内收 3px 再参与骨架拼接。 */
function insetPolylineEnds(points, inset = 3) {
  if (points.length < 2) return points
  const result = points.map((point) => ({ x: point.x, y: point.y }))
  const insetEnd = (from, toward) => {
    const dx = toward.x - from.x
    const dy = toward.y - from.y
    const length = Math.hypot(dx, dy)
    if (length < 0.01) return { x: from.x, y: from.y }
    const ratio = Math.min(1, inset / length)
    return { x: from.x + dx * ratio, y: from.y + dy * ratio }
  }
  result[0] = insetEnd(result[0], result[1])
  result[result.length - 1] = insetEnd(result[result.length - 1], result[result.length - 2])
  return result
}

/** 兜底：沿父子分支线（而不是节点中心）上溯到公共祖先再下行，做 ±4px 平行偏移。 */
function buildSkeletonCandidates(item, context) {
  const byId = context.byId
  const edgeMap = context.edgeMap
  if (!edgeMap) return []
  const fromChain = ancestorChain(item.from.id, byId)
  const toChain = ancestorChain(item.to.id, byId)
  const toSet = new Set(toChain.map((node) => node.id))
  const common = fromChain.find((node) => toSet.has(node.id))
  if (!common) return []
  const legs = []
  const guard = new Set()
  let cursor = byId.get(item.from.id)
  while (cursor && cursor.id !== common.id && !guard.has(cursor.id)) {
    guard.add(cursor.id)
    const edge = edgeMap.get(cursor.id)
    if (!edge) return []
    legs.push({
      jointNode: cursor,
      points: insetPolylineEnds([...edge.samples].reverse()),
    })
    cursor = byId.get(edge.parentId)
  }
  const down = []
  cursor = byId.get(item.to.id)
  while (cursor && cursor.id !== common.id && !guard.has(cursor.id)) {
    guard.add(cursor.id)
    const edge = edgeMap.get(cursor.id)
    if (!edge) return []
    down.push({ jointNode: byId.get(edge.parentId), points: insetPolylineEnds(edge.samples) })
    cursor = byId.get(edge.parentId)
  }
  down.reverse()
  legs.push(...down)
  const spine = [item.fromPort.point]
  const append = (points) => {
    for (const point of points) {
      const last = spine[spine.length - 1]
      if (last && Math.abs(last.x - point.x) < 0.01 && Math.abs(last.y - point.y) < 0.01) continue
      spine.push({ x: point.x, y: point.y })
    }
  }
  for (const leg of legs) {
    const jointNode = leg.jointNode
    const current = spine[spine.length - 1]
    const endpoint = jointNode.id === item.from.id || jointNode.id === item.to.id
    if (endpoint) {
      // 端点节点与端口直接相连，避免沿边界绕行产生锯齿与多余交叉。
      append([leg.points[0]])
    } else {
      append(routeAroundNode(jointNode, current, leg.points[0], 4))
    }
    append(leg.points)
  }
  append([item.toPort.point])
  if (spine.length < 2) return []
  const rects = context.allRects || context.rects
  const cleanPath = (points) => {
    for (let index = 1; index < points.length; index += 1) {
      for (let r = 0; r < rects.length; r += 1) {
        if (segmentHitsRect(points[index - 1], points[index], rects[r])) return false
      }
    }
    return true
  }
  const candidates = []
  // 偏移一版作为优先候选，若偏移会碰到任何节点就退回贴分支线的原始骨架。
  for (const offset of [4, -4]) {
    const shifted = offsetPolyline(spine, offset)
    if (cleanPath(shifted)) {
      candidates.push({ kind: 'skeleton', points: shifted, d: polylinePath(shifted) })
    }
  }
  candidates.push({ kind: 'skeleton', points: spine, d: polylinePath(spine) })
  return candidates
}

function evaluateCandidate(candidate, context) {
  if (!candidate.stats) candidate.stats = relationCandidateStats(candidate.points, context)
  return candidate.stats
}

/** 最后的保险：沿全部节点包围盒外扩 20/40/60 绕行，只在骨架仍穿节点时启用。 */
function relationContentBounds(rects) {
  let minL = Infinity
  let maxR = -Infinity
  let minT = Infinity
  let maxB = -Infinity
  for (const rect of rects) {
    minL = Math.min(minL, rect.l)
    maxR = Math.max(maxR, rect.r)
    minT = Math.min(minT, rect.t)
    maxB = Math.max(maxB, rect.b)
  }
  return { minL, maxR, minT, maxB }
}

function buildDetourPoints(item, bounds, pad) {
  const p0 = item.fromPort.point
  const p1 = item.toPort.point
  const left = bounds.minL - pad
  const right = bounds.maxR + pad
  const top = bounds.minT - pad
  const bottom = bounds.maxB + pad
  const exitOf = (point, side) => {
    const vector = RELATION_SIDE_VECTOR[side]
    if (vector.x > 0) return { x: right, y: point.y, horizontal: true }
    if (vector.x < 0) return { x: left, y: point.y, horizontal: true }
    if (vector.y > 0) return { x: point.x, y: bottom, horizontal: false }
    return { x: point.x, y: top, horizontal: false }
  }
  const start = exitOf(p0, item.fromPort.side)
  const end = exitOf(p1, item.toPort.side)
  const middle = [start]
  if (start.horizontal && end.horizontal) {
    if (Math.abs(start.x - end.x) > 0.6) {
      const midY = (p0.y + p1.y) / 2
      const channelY = midY > (bounds.minT + bounds.maxB) / 2 ? bottom : top
      middle.push({ x: start.x, y: channelY }, { x: end.x, y: channelY })
    }
  } else if (!start.horizontal && !end.horizontal) {
    if (Math.abs(start.y - end.y) > 0.6) {
      const midX = (p0.x + p1.x) / 2
      const channelX = midX > (bounds.minL + bounds.maxR) / 2 ? right : left
      middle.push({ x: channelX, y: start.y }, { x: channelX, y: end.y })
    }
  } else if (start.horizontal) {
    middle.push({ x: start.x, y: end.y })
  } else {
    middle.push({ x: end.x, y: start.y })
  }
  middle.push(end)
  return [p0, ...middle, p1]
}

/**
 * 固定顺序取第一个合格解。硬约束：不穿节点、路径长度 ≤ 直线距离 × 1.8。
 * 软约束按“不重合 > 不跨分支线”的顺序逐级放宽，最后退回树骨架路径。
 */
function chooseRelationRoute(item, context) {
  const p0 = item.fromPort.point
  const p1 = item.toPort.point
  const straight = relationSegmentLength(p0, p1)
  const limit = Math.max(straight * RELATION_LENGTH_FACTOR, 1)
  const candidates = buildRelationCandidates(item)
  const passes = [
    (stats) =>
      !stats.nodeHit && stats.length <= limit && !stats.overlap && stats.branchCrossings === 0,
    (stats) => !stats.nodeHit && stats.length <= limit && !stats.overlap,
    (stats) => !stats.nodeHit && stats.length <= limit && stats.branchCrossings === 0,
    (stats) => !stats.nodeHit && stats.length <= limit,
  ]
  for (const pass of passes) {
    for (const candidate of candidates) {
      if (pass(evaluateCandidate(candidate, context))) return candidate
    }
  }
  let best = null
  let bestScore = null
  for (const candidate of buildSkeletonCandidates(item, context)) {
    const stats = evaluateCandidate(candidate, context)
    const score = [stats.nodeHit ? 1 : 0, stats.branchCrossings, stats.overlap ? 1 : 0, stats.length]
    let better = !best
    if (!better) {
      for (let index = 0; index < score.length; index += 1) {
        if (score[index] !== bestScore[index]) {
          better = score[index] < bestScore[index]
          break
        }
      }
    }
    if (better) {
      best = candidate
      bestScore = score
    }
  }
  if (best && !evaluateCandidate(best, context).nodeHit) return best
  if (context.rects.length) {
    const bounds = relationContentBounds(context.rects)
    let safety = null
    let safetyStats = null
    for (const pad of [20, 40, 60]) {
      const points = buildDetourPoints(item, bounds, pad)
      const stats = relationCandidateStats(points, context)
      if (!safety || (safetyStats.nodeHit && !stats.nodeHit)) {
        safety = { kind: 'detour', points, d: polylinePath(points) }
        safetyStats = stats
      }
      if (!stats.nodeHit) break
    }
    if (safety && (!best || !safetyStats.nodeHit)) {
      return safety
    }
    if (safety && safetyStats.nodeHit === false) return safety
  }
  return best || candidates[0]
}

// 路由结果按“关系 + 节点几何 + 分支路径”做轻量签名缓存，仅布局真正变化时重算。
let relationRoutesCache = { key: '', routes: [] }

function buildRelationCacheKey(relations, layout) {
  const parts = []
  for (const relation of relations) {
    parts.push(`${relation.id}:${relation.from}>${relation.to}`)
  }
  parts.push('|')
  for (const node of layout.nodes) {
    parts.push(
      `${node.id},${node.parentId || ''},${Math.round(node.x)},${Math.round(node.y)},${Math.round(
        node.w
      )},${Math.round(node.h)}`
    )
  }
  parts.push('|')
  for (const edge of layout.edges || []) {
    parts.push(`${edge.id}=${edge.path || ''}`)
  }
  return parts.join(';')
}

function isFinitePoint(point) {
  return !!point && Number.isFinite(point.x) && Number.isFinite(point.y)
}

function isDrawablePath(d) {
  return typeof d === 'string' && d.length > 0 && !/NaN|Infinity/.test(d)
}

/** 最终兜底：无论约束怎么判，都返回一条可见的直连贝塞尔。 */
function fallbackRelationPath(item) {
  const p0 = isFinitePoint(item?.fromPort?.point)
    ? item.fromPort.point
    : { x: item.from.x, y: item.from.y }
  const p1 = isFinitePoint(item?.toPort?.point)
    ? item.toPort.point
    : { x: item.to.x, y: item.to.y }
  if (!isFinitePoint(p0) || !isFinitePoint(p1)) return ''
  const dx = p1.x - p0.x
  const dy = p1.y - p0.y
  const distance = Math.sqrt(dx * dx + dy * dy)
  // 两端重合时画一个小回环，仍然保证有可见路径。
  if (distance < 0.5) {
    const x = p0.x
    const y = p0.y
    return `M ${x.toFixed(1)} ${y.toFixed(1)} C ${(x + 30).toFixed(1)} ${(y - 26).toFixed(
      1
    )}, ${(x + 30).toFixed(1)} ${(y + 26).toFixed(1)}, ${(x + 10).toFixed(1)} ${(y + 10).toFixed(
      1
    )}`
  }
  const control = {
    x: (p0.x + p1.x) / 2 - (dy / distance) * Math.min(18, distance * 0.12),
    y: (p0.y + p1.y) / 2 + (dx / distance) * Math.min(18, distance * 0.12),
  }
  return quadraticPath(p0, control, p1)
}

function directRelationPath(from, to) {
  if (!isFinitePoint(from) || !isFinitePoint(to)) return ''
  const dx = to.x - from.x
  const dy = to.y - from.y
  const distance = Math.sqrt(dx * dx + dy * dy)
  if (distance < 0.5) {
    const x = from.x
    const y = from.y
    return `M ${x.toFixed(1)} ${y.toFixed(1)} C ${(x + 30).toFixed(1)} ${(y - 26).toFixed(
      1
    )}, ${(x + 30).toFixed(1)} ${(y + 26).toFixed(1)}, ${(x + 10).toFixed(1)} ${(y + 10).toFixed(
      1
    )}`
  }
  const bend = Math.min(18, distance * 0.12)
  const control = {
    x: (from.x + to.x) / 2 - (dy / distance) * bend,
    y: (from.y + to.y) / 2 + (dx / distance) * bend,
  }
  return quadraticPath(from, control, to)
}

export function relationRoutes(relations, layout) {
  const list = relations || []
  const byId = layout?.byId || new Map()
  const routes = []
  for (const relation of list) {
    const from = byId.get(relation.from)
    const to = byId.get(relation.to)
    if (!from || !to) continue
    const path = relationCurvePath(from, to)
    if (isDrawablePath(path)) routes.push({ id: relation.id, path })
  }
  return routes
}

/** 主流做法：端点取节点矩形边界，控制点沿边法线拉出，形成自然的三次贝塞尔。 */
function relationCurvePath(from, to) {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const distance = Math.hypot(dx, dy) || 1
  const horizontal = Math.abs(dx) >= Math.abs(dy)
  const sign = horizontal ? (dx >= 0 ? 1 : -1) : dy >= 0 ? 1 : -1
  const pull = Math.max(28, Math.min(140, distance * 0.4))
  let x1
  let y1
  let x2
  let y2
  let c1x
  let c1y
  let c2x
  let c2y
  if (horizontal) {
    x1 = from.x + (sign * from.w) / 2
    y1 = from.y
    x2 = to.x - (sign * to.w) / 2
    y2 = to.y
    c1x = x1 + sign * pull
    c1y = y1
    c2x = x2 - sign * pull
    c2y = y2
  } else {
    x1 = from.x
    y1 = from.y + (sign * from.h) / 2
    x2 = to.x
    y2 = to.y - (sign * to.h) / 2
    c1x = x1
    c1y = y1 + sign * pull
    c2x = x2
    c2y = y2 - sign * pull
  }
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(
    1
  )} ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`
}

function computeRelationRoutes(list, layout) {
  const cacheKey = buildRelationCacheKey(list, layout)
  if (relationRoutesCache.key === cacheKey) return relationRoutesCache.routes
  const byId = layout.byId || new Map()
  const prepared = buildRelationPorts(list, byId, buildRelationOccupancy(layout))
  const rects = layout.nodes.map((node) => expandNodeRect(node, RELATION_NODE_CLEARANCE))
  const rectOwners = layout.nodes.map((node) => node.id)
  const branchSegments = []
  const edgeMap = new Map()
  for (const edge of layout.edges || []) {
    const [parentId, childId] = String(edge.id).split('->')
    const samples = edge.samples?.length
      ? edge.samples
      : edge.path
        ? sampleSvgPath(edge.path, 6)
        : []
    if (!samples.length) continue
    edgeMap.set(childId, { parentId, samples })
    for (let index = 1; index < samples.length; index += 1) {
      branchSegments.push({ a: samples[index - 1], b: samples[index] })
    }
  }
  const routes = []
  const placed = []
  for (const item of prepared) {
    const skip = new Set([item.from.id, item.to.id])
    const context = {
      rects: rects.filter((_, index) => !skip.has(rectOwners[index])),
      branchSegments,
      placed,
      byId,
      edgeMap,
      allRects: rects,
    }
    let chosen = null
    try {
      chosen = chooseRelationRoute(item, context)
    } catch (error) {
      chosen = null
    }
    let path = chosen?.d
    if (!isDrawablePath(path)) path = fallbackRelationPath(item)
    // 永不返回空路径：连兜底都画不出来时也给出一条直连贝塞尔。
    if (!isDrawablePath(path)) {
      path = fallbackRelationPath(item) || linePath(item.fromPort.point, item.toPort.point)
    }
    if (!isDrawablePath(path)) continue
    routes.push({ id: item.relation.id, path })
    placed.push(
      Array.isArray(chosen?.points) && chosen.points.length >= 2
        ? chosen.points
        : [item.fromPort.point, item.toPort.point]
    )
  }
  relationRoutesCache = { key: cacheKey, routes }
  return routes
}

export function horizontalEdgePath(parent, child, edgeStyle = 'curve', side = 1) {
  const sx = parent.x + (side * parent.w) / 2
  const sy = parent.y
  const ex = child.x - (side * child.w) / 2
  const ey = child.y
  if (edgeStyle === 'straight') {
    return `M ${sx.toFixed(1)} ${sy.toFixed(1)} L ${ex.toFixed(1)} ${ey.toFixed(1)}`
  }
  if (edgeStyle === 'polyline') {
    const midX = (sx + ex) / 2
    return `M ${sx.toFixed(1)} ${sy.toFixed(1)} H ${midX.toFixed(1)} V ${ey.toFixed(
      1
    )} H ${ex.toFixed(1)}`
  }
  const bend = Math.max(Math.abs(ex - sx) * 0.5, 18)
  return `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${(sx + side * bend).toFixed(1)} ${sy.toFixed(
    1
  )}, ${(ex - side * bend).toFixed(1)} ${ey.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`
}

export function computeLayout(root, options = {}) {
  const mode = options.mode || 'both'
  // 渲染层自校正：按节点传入实测内容宽（display-only，不改文档数据）。
  const textWidthOverrides = options.textWidths || null
  const edgeStyle = options.edge || 'curve'
  const colorMode = options.colorMode || 'color'
  const solidColor = options.primary || BRANCH_COLORS[0]
  const branchColors = buildBranchPalette(options.primary || options.palette?.[0])
  const branchCount = branchColors.length
  // 导图上「−」只做本地隐藏展示，不写入 node.collapsed，避免影响大纲。
  const collapsedIds = options.collapsedIds instanceof Set ? options.collapsedIds : null
  const isCollapsed = (node) => !!node.collapsed || !!collapsedIds?.has(node.id)
  // 文档设置里的节点间距增量；默认 0，保证旧文档布局与之前完全一致。
  const hGap = Math.max(-12, Math.min(48, Number(options.hGap) || 0))
  const vGap = Math.max(-12, Math.min(48, Number(options.vGap) || 0))
  // 长行自动换行：开启后每行最多占 maxLineWidth，避免节点无限变宽。
  const wrapLines = options.wrapLines !== false
  const maxLineWidth = wrapLines
    ? Math.max(180, Math.min(900, Number(options.maxLineWidth) || 340))
    : Number.POSITIVE_INFINITY

  const nodes = []
  const byId = new Map()
  const cache = new Map()

  function sizeOf(node, depth) {
    const widthFix = textWidthOverrides && typeof textWidthOverrides.get === 'function' ? textWidthOverrides.get(node.id) : null
    const key = `${node.id}|${depth}|${Number.isFinite(widthFix) ? widthFix : ''}`
    const cached = cache.get(key)
    if (cached) return cached
    const base = resolveBase(node, depth)
    const isRoot = depth === 0
    let lineHeight = Math.round(base.fontSize * base.lineSpacing)
    const compactMedia = mode === 'bubble'
    // 多图统一尺寸：垂直同宽、水平同高，几何全部由 resolveImageGroup 统一给出。
    const imageMaxW = compactMedia ? (isRoot ? 234 : 198) : isRoot ? 312 : 276
    const imageMaxH = compactMedia ? (isRoot ? 150 : 124) : Infinity
    const resolveTable = () => {
      if (!(node.table && node.table.rows > 0 && node.table.cols > 0)) return null
      let colWidths = Array.from({ length: node.table.cols }, (_, index) =>
        Math.max(36, Number(node.table.colWidths?.[index]) || 84)
      )
      const rowHeights = Array.from({ length: node.table.rows }, (_, index) =>
        Math.max(24, Number(node.table.rowHeights?.[index]) || 30)
      )
      let scale = 1
      if (compactMedia) {
        const naturalWidth = colWidths.reduce((sum, value) => sum + value, 0)
        const limit = isRoot ? 196 : 184
        if (naturalWidth > limit) {
          scale = limit / naturalWidth
          colWidths = colWidths.map((value) => value * scale)
        }
      }
      // 单元格几何在这里一次性算好：列宽、行高、每行文本与实测宽度、对齐，
      // 画布、PNG、PDF 共用同一份，避免导出时各自估算导致错位或溢出。
      const cellGeom = Array.from({ length: node.table.rows }, (_, row) =>
        Array.from({ length: node.table.cols }, (_, col) => {
          const width = colWidths[col] || 84
          const height = rowHeights[row] || 30
          const plain = String(node.table.cells?.[row]?.[col] ?? '')
          const html = node.table.cellHtml?.[row]?.[col] || ''
          const alignValue = node.table.aligns?.[row]?.[col]
          const align =
            alignValue === 'left' || alignValue === 'right' ? alignValue : 'center'
          const valignValue = node.table.valigns?.[row]?.[col]
          const valign =
            valignValue === 'top' || valignValue === 'bottom' ? valignValue : 'middle'
          const runs = html
            ? buildRunsFromHtml(html, { bold: false, italic: false, underline: false })
            : plain
              ? toRunItems(
                  [{ text: plain, bold: false, italic: false, underline: false, color: '' }],
                  { bold: false, italic: false, underline: false }
                )
              : []
          const maxWidth = Math.max(1, width - CELL_PAD_X * 2)
          const maxLines = Math.max(1, Math.floor((height - CELL_PAD_Y * 2) / CELL_LINE_HEIGHT))
          let lines = runs.length
            ? wrapRuns(runs, maxWidth, CELL_TEXT_FONT, 0, [], 0)
            : [{ segments: [], width: 0 }]
          if (lines.length > maxLines) {
            lines = lines.slice(0, maxLines)
            const last = lines[lines.length - 1]
            if (last) {
              const ellipsisWidth = measure('…', CELL_TEXT_FONT, 500)
              last.segments.push({
                text: '…',
                bold: false,
                italic: false,
                underline: false,
                color: '',
                fontSize: CELL_TEXT_FONT,
                hl: false,
                width: ellipsisWidth,
              })
              last.width += ellipsisWidth
            }
          }
          if (!lines.length) lines = [{ segments: [], width: 0 }]
          lines.forEach((line) => {
            let cursorX = 0
            line.segments.forEach((segment) => {
              segment.highlight = !!segment.hl
              segment.x = cursorX
              cursorX += segment.width
            })
            line.textWidth = line.width
          })
          // 首行文本的基线中心：画布（flex 布局）与 PNG/PDF（绘制坐标）都用它定位，
          // 垂直对齐改成哪种都不会出现「画布上居中、导出后贴顶」。
          const blockHeight = (lines.length - 1) * CELL_LINE_HEIGHT
          const textOffsetY =
            valign === 'top'
              ? CELL_PAD_Y + CELL_LINE_HEIGHT / 2
              : valign === 'bottom'
                ? height - CELL_PAD_Y - CELL_LINE_HEIGHT / 2 - blockHeight
                : height / 2 - blockHeight / 2
          return { width, height, align, valign, textOffsetY, lines }
        })
      )
      return {
        rows: node.table.rows,
        cols: node.table.cols,
        cells: node.table.cells,
        cellHtml: node.table.cellHtml,
        cellGeom,
        colWidths,
        rowHeights,
        aligns: node.table.aligns,
        valigns: node.table.valigns,
        scale,
        width: colWidths.reduce((sum, value) => sum + value, 0),
        height: rowHeights.reduce((sum, value) => sum + value, 0),
      }
    }

    // 段落是文本与对齐的唯一来源；媒体仍作为节点级块参与排版。
    const paragraphs =
      Array.isArray(node.paragraphs) && node.paragraphs.length
        ? node.paragraphs
        : [{ text: String(node.text ?? ''), align: base.align, html: node.rich || '' }]
    const totalTextLength = paragraphs.reduce(
      (total, paragraph, index) =>
        total + String(paragraph.text ?? '').length + (index ? 1 : 0),
      0
    )
    const ranges = normalizeHighlightRanges(base.highlightRanges, totalTextLength)

    const imageGroup = resolveImageGroup(node, { cap: imageMaxW, maxHeight: imageMaxH })
    const images = imageGroup.items
    // 水平排列时多图合并成一个 media 块参与纵向排版，块内再横向排布各图。
    const imageRow =
      imageGroup.layout === 'horizontal' && imageGroup.items.length > 1
        ? { width: imageGroup.width, height: imageGroup.height, items: imageGroup.items }
        : null
    const pushImageBlocks = () => {
      if (!images.length) return
      if (imageRow) {
        sourceBlocks.push({ type: 'media', media: 'image-row' })
        return
      }
      for (let index = 0; index < images.length; index += 1) {
        sourceBlocks.push({ type: 'media', media: 'image', index })
      }
    }
    const sourceBlocks = []
    if (compactMedia) {
      sourceBlocks.push({ type: 'text' })
      pushImageBlocks()
      if (node.table) sourceBlocks.push({ type: 'media', media: 'table' })
    } else {
      pushImageBlocks()
      sourceBlocks.push({ type: 'text' })
      if (node.table) sourceBlocks.push({ type: 'media', media: 'table' })
    }

    const drafts = []
    for (const source of sourceBlocks) {
      if (source.type === 'media') {
        const data =
          source.media === 'image'
            ? images[source.index]
            : source.media === 'image-row'
              ? imageRow
              : resolveTable()
        if (!data) continue
        drafts.push({ type: 'media', kind: source.media, data })
      } else {
        drafts.push({ type: 'text' })
      }
    }
    if (!drafts.some((block) => block.type === 'text')) drafts.push({ type: 'text' })

    const content = []
    let textWidth = 0
    let mediaWidth = 0
    let charCursor = 0
    for (const block of drafts) {
      if (block.type === 'media') {
        mediaWidth = Math.max(mediaWidth, block.kind === 'image' ? block.data.w : block.data.width)
        content.push(block)
        continue
      }
      const lines = []
      for (const paragraph of paragraphs) {
        const text = String(paragraph.text ?? '')
        const runs = paragraph.html
          ? buildRunsFromHtml(paragraph.html, base)
          : toRunItems(
              [{ text, bold: false, italic: false, underline: false, color: '' }],
              base
            )
        const paragraphLines = wrapRuns(
          runs,
          maxLineWidth,
          base.fontSize,
          base.letterSpacing,
          ranges,
          charCursor
        )
        // 段落只有被用户显式设置过对齐才生效，否则回到节点默认（右对齐为左侧分支的镜像）。
        // 这样迁移过来的老文档里被自动写成 center 的段落也会回到默认对齐。
        const explicitAlign =
          paragraph.alignExplicit === true &&
          (paragraph.align === 'left' || paragraph.align === 'center' || paragraph.align === 'right')
        const align = explicitAlign ? paragraph.align : base.align
        // 每段独立对齐，居中/右对齐按该段自身宽度重新计算。
        paragraphLines.forEach((line) => {
          line.align = align
          // 记录对齐来源：左侧分支要把默认对齐镜像成右对齐，显式设置的段落保持原样。
          line.alignExplicit = explicitAlign
        })
        lines.push(...paragraphLines)
        charCursor += text.length + 1
      }
      // 只有完全空的文本块才跳过；纯空格是用户输入，要参与排版与渲染。
      const hasText = lines.some((line) =>
        line.segments.some((segment) => String(segment.text ?? '') !== '')
      )
      if (!hasText) continue
      textWidth = Math.max(textWidth, ...lines.map((line) => line.width))
      // 渲染层实测覆盖：只在显示层把卡片宽对齐到真实字形宽度。
      if (Number.isFinite(widthFix) && widthFix > 0) textWidth = widthFix
      content.push({ type: 'text', lines })
    }

    let maxRunFont = base.fontSize
    for (const block of content) {
      if (block.type !== 'text') continue
      for (const line of block.lines) {
        for (const segment of line.segments) {
          if (segment.fontSize > maxRunFont) maxRunFont = segment.fontSize
        }
      }
    }
    lineHeight = Math.round(maxRunFont * base.lineSpacing)
    // 行盒高度以 DOM 实测为准（与卡片 line-height 同一引擎、同一字体），差 0.5px 以上才采用。
    const measuredLineHeight = measureDomLineHeight(maxRunFont, 500, lineHeight)
    if (measuredLineHeight && Math.abs(measuredLineHeight - lineHeight) > 0.5) {
      lineHeight = Math.max(1, Math.round(measuredLineHeight))
    }

    const blockGap = 8
    const contentHeight = content.reduce((total, block, index) => {
      const blockHeight =
        block.type === 'text'
          ? block.lines.length * lineHeight
          : block.kind === 'image'
            ? block.data.h
            : block.data.height
      return total + blockHeight + (index ? blockGap : 0)
    }, 0)
    // 卡片宽度紧贴最长一行：内容区宽 = 最长行宽，左右各 14px 内边距。
    // 卡片描边改成内阴影（不占内容区），所以这里不再为边框预留像素，
    // 也不用 ceil 向上取整，避免右侧多出 0.1~1px 的视觉空白。
    const width = Math.max(
      textWidth > 0
        ? textWidth + PAD_X * 2
        : isRoot
          ? ROOT_MIN_W
          : MIN_W,
      mediaWidth ? mediaWidth + PAD_X * 2 : 0
    )
    // 高度同样按“内容 + 上下内边距”计算，只做 1px 级取整防止半像素裁切；
    // 文字块始终居中，上下留白相等。
    const height = Math.max(
      isRoot ? ROOT_H : NODE_MIN_H,
      Math.ceil(contentHeight + PAD_Y * 2)
    )

    const imageRects = []
    let tableRect = null
    const hasMedia = content.some((block) => block.type === 'media')
    if (hasMedia) {
      const top = -height / 2 + PAD_Y
      let cursor = top
      for (const block of content) {
        if (block.type === 'text') {
          const blockHeight = block.lines.length * lineHeight
          block.textOffsetY = cursor + blockHeight / 2
          cursor += blockHeight + blockGap
        } else if (block.kind === 'image') {
          const rect = {
            ...block.data,
            x: -block.data.w / 2,
            y: cursor,
            index: imageRects.length,
          }
          block.rect = rect
          imageRects.push(rect)
          cursor += block.data.h + blockGap
        } else if (block.kind === 'image-row') {
          // 水平排列：行内每张图各自落在自己的矩形里，页面按原始图片顺序编号，
          // 单独选中某张时仍对应 node.images 的下标。
          const left = -block.data.width / 2
          block.rects = []
          for (const item of block.data.items) {
            const rect = {
              src: item.src,
              w: item.w,
              h: item.h,
              x: left + item.x,
              y: cursor + item.y,
              index: imageRects.length,
            }
            block.rects.push(rect)
            imageRects.push(rect)
          }
          cursor += block.data.height + blockGap
        } else {
          const rect = { ...block.data, x: -block.data.width / 2, y: cursor }
          block.rect = rect
          if (!tableRect) tableRect = rect
          cursor += block.data.height + blockGap
        }
      }
    } else {
      // 没有图片/表格时，文字块按节点样式的垂直对齐贴在卡片上沿/居中/下沿。
      // 节点高度本就是文字撑出来的，所以按整块高度算可分配空间，
      // 否则上/下两档只剩 1px 位移，看起来像没生效。
      for (const block of content) {
        if (block.type !== 'text') continue
        const blockHeight = block.lines.length * lineHeight
        const room = Math.max(0, height - blockHeight)
        block.textOffsetY =
          base.vAlign === 'top' ? -room / 2 : base.vAlign === 'bottom' ? room / 2 : 0
      }
    }

    const textBlocks = []
    for (const block of content) {
      if (block.type !== 'text') continue
      textBlocks.push({
        lines: block.lines,
        textOffsetY: block.textOffsetY || 0,
        highlights: collectHighlights(block.lines),
      })
    }
    const mediaBlocks = []
    for (const block of content) {
      if (block.type !== 'media') continue
      if (block.kind === 'image-row') {
        for (const rect of block.rects || []) mediaBlocks.push({ kind: 'image', ...rect })
        continue
      }
      mediaBlocks.push({ kind: block.kind, ...block.rect })
    }

    const firstText = textBlocks[0] || { lines: [], highlights: [], textOffsetY: 0 }
    const result = {
      width,
      height,
      lines: firstText.lines,
      highlights: firstText.highlights,
      textBlocks,
      mediaBlocks,
      lineHeight,
      textWidth,
      base,
      images: imageRects,
      image: imageRects[0] || null,
      table: tableRect,
      textOffsetY: firstText.textOffsetY,
    }
    cache.set(key, result)
    return result
  }

  function placeNode(node, x, y, depth, side, branch, parentId, size) {
    const branchIndex = branch == null ? null : branch % branchCount
    const record = {
      id: node.id,
      text: node.text,
      x,
      y,
      w: size.width,
      h: size.height,
      depth,
      side,
      branch: branchIndex,
      color:
        branchIndex == null
          ? null
          : colorMode === 'solid'
            ? solidColor
            : branchColors[branchIndex],
      parentId,
      lines: size.lines,
      paragraphs: Array.isArray(node.paragraphs) ? node.paragraphs : [],
      textBlocks: size.textBlocks,
      mediaBlocks: size.mediaBlocks,
      lineHeight: size.lineHeight,
      textWidth: size.textWidth || 0,
      fontSize: size.base.fontSize,
      bold: size.base.bold,
      italic: size.base.italic,
      underline: size.base.underline,
      align: size.base.align,
      textColor: size.base.color,
      bg: size.base.bg,
      letterSpacing: size.base.letterSpacing,
      lineSpacing: size.base.lineSpacing,
      branchLine: size.base.branchLine,
      branchArrow: size.base.branchArrow,
      vAlign: size.base.vAlign,
      highlights: size.highlights,
      textOffsetY: size.textOffsetY,
      images: size.images || [],
      image: size.image,
      table: size.table,
      link: node.link || '',
      childCount: node.children.length,
      collapsed: isCollapsed(node),
      hiddenCount: isCollapsed(node) ? countDescendants(node) : 0,
    }
    nodes.push(record)
    byId.set(node.id, record)
    return record
  }

  function siblingGap(size) {
    const base = clamp(12 + size.height * 0.18 + Math.max(0, size.lines.length - 1) * 4, 16, 40)
    return Math.max(4, base + vGap)
  }

  function branchGap(parentSize, childSize) {
    const lines = Math.max(parentSize.lines.length, childSize.lines.length)
    const base = clamp(42 + (parentSize.height + childSize.height) * 0.08 + (lines - 1) * 4, 42, 80)
    return Math.max(16, base + hGap)
  }

  // 同一父节点下的所有子节点共用一个分支间距：卡片左边缘才能对齐，
  // 配合文字默认左对齐，同级节点的首字才真正落在同一条竖线上。
  function groupBranchGap(parentSize, children, depth) {
    let gap = 0
    for (const child of children) {
      gap = Math.max(gap, branchGap(parentSize, sizeOf(child, depth)))
    }
    return gap
  }

  function subtreeHeight(node, depth) {
    const size = sizeOf(node, depth)
    if (isCollapsed(node) || !node.children.length) return size.height + siblingGap(size)
    let total = 0
    for (const child of node.children) total += subtreeHeight(child, depth + 1)
    return Math.max(size.height + siblingGap(size), total)
  }

  function subtreeWidth(node, depth, gap = 28) {
    const size = sizeOf(node, depth)
    if (isCollapsed(node) || !node.children.length) return size.width
    let total = 0
    node.children.forEach((child, index) => {
      total += subtreeWidth(child, depth + 1, gap)
      if (index) total += gap
    })
    return Math.max(size.width, total)
  }

  function placeSubtree(node, x, y, side, depth, branch, parentId) {
    const size = sizeOf(node, depth)
    placeNode(node, x, y, depth, side, branch, parentId, size)
    if (isCollapsed(node) || !node.children.length) return

    let total = 0
    for (const child of node.children) total += subtreeHeight(child, depth + 1)
    const groupGap = groupBranchGap(size, node.children, depth + 1)
    let cursor = y - total / 2
    for (const child of node.children) {
      const childHeight = subtreeHeight(child, depth + 1)
      const childSize = sizeOf(child, depth + 1)
      const cy = cursor + childHeight / 2
      const nx = x + side * (size.width / 2 + groupGap + childSize.width / 2)
      placeSubtree(child, nx, cy, side, depth + 1, branch, node.id)
      cursor += childHeight
    }
  }

  const rootSize = sizeOf(root, 0)
  const rootRecord = placeNode(root, 0, 0, 0, 0, null, null, rootSize)

  let fishboneSpine = null

  if (!isCollapsed(root) && root.children.length) {
    if (mode === 'flowchart') {
      const gap = Math.max(14, 30 + hGap)
      const placeDown = (node, x, y, depth, branch) => {
        if (isCollapsed(node) || !node.children.length) return
        const parentSize = sizeOf(node, depth)
        const widths = node.children.map((child) => subtreeWidth(child, depth + 1, gap))
        const total = widths.reduce((sum, value) => sum + value, 0) + gap * (node.children.length - 1)
        let cursor = x - total / 2
        node.children.forEach((child, index) => {
          const childSize = sizeOf(child, depth + 1)
          const width = widths[index]
          const cx = cursor + width / 2
          const cy =
            y + parentSize.height / 2 + Math.max(34, siblingGap(parentSize) * 1.4) + childSize.height / 2
          const childBranch = depth === 0 ? index % branchCount : branch
          placeNode(child, cx, cy, depth + 1, 0, childBranch, node.id, childSize)
          placeDown(child, cx, cy, depth + 1, childBranch)
          cursor += width + gap
        })
      }
      placeDown(root, 0, 0, 0, null)
    } else if (mode === 'timeline-h') {
      const gap = Math.max(20, 48 + hGap)
      const innerGap = Math.max(12, 28 + hGap)
      let cursor = rootSize.width / 2 + 80 + hGap
      root.children.forEach((child, index) => {
        const width = subtreeWidth(child, 1, innerGap)
        const childSize = sizeOf(child, 1)
        const cx = cursor + width / 2
        const branch = index % branchCount
        placeNode(child, cx, 0, 1, 0, branch, root.id, childSize)
        const placeDown = (node, x, y, depth, branchIndex) => {
          if (isCollapsed(node) || !node.children.length) return
          const parentSize = sizeOf(node, depth)
          const widths = node.children.map((item) => subtreeWidth(item, depth + 1, innerGap))
          const total = widths.reduce((sum, value) => sum + value, 0) + innerGap * (node.children.length - 1)
          let inner = x - total / 2
          node.children.forEach((item, itemIndex) => {
            const itemSize = sizeOf(item, depth + 1)
            const itemWidth = widths[itemIndex]
            const ix = inner + itemWidth / 2
            const iy =
              y + parentSize.height / 2 + Math.max(32, siblingGap(parentSize) * 1.3) + itemSize.height / 2
            placeNode(item, ix, iy, depth + 1, 0, branchIndex, node.id, itemSize)
            placeDown(item, ix, iy, depth + 1, branchIndex)
            inner += itemWidth + innerGap
          })
        }
        placeDown(child, cx, 0, 1, branch)
        cursor += width + gap
      })
    } else if (mode === 'timeline-v') {
      let cursor = rootSize.height / 2 + 46
      root.children.forEach((child, index) => {
        const height = subtreeHeight(child, 1)
        const cy = cursor + height / 2
        const branch = index % branchCount
        placeSubtree(child, 0, cy, 1, 1, branch, root.id)
        cursor += height
      })
    } else if (mode === 'bubble') {
      const placeRadial = (node, depth, start, end, branch) => {
        if (isCollapsed(node) || !node.children.length) return
        const children = node.children
        const parentSize = sizeOf(node, depth)
        const pad = Math.min(0.12, (end - start) * 0.12)
        const span = (end - start - pad * 2) / children.length
        children.forEach((child, index) => {
          const angle = start + pad + span * (index + 0.5)
          const childSize = sizeOf(child, depth + 1)
          const baseRadius = 170 + depth * 132
          const safeRadius =
            radialExtent(parentSize, angle) +
            radialExtent(childSize, angle) +
            Math.max(20, 40 + hGap)
          const radius = Math.max(baseRadius, safeRadius)
          const cx = Math.cos(angle) * radius
          const cy = Math.sin(angle) * radius
          const childBranch = depth === 0 ? index % branchCount : branch
          placeNode(child, cx, cy, depth + 1, 0, childBranch, node.id, childSize)
          placeRadial(
            child,
            depth + 1,
            start + pad + span * index,
            start + pad + span * (index + 1),
            childBranch
          )
        })
      }
      placeRadial(root, 0, 0, Math.PI * 2, null)
    } else if (mode === 'logic') {
      const total = root.children.reduce((sum, child) => sum + subtreeHeight(child, 1), 0)
      let cursor = -total / 2
      root.children.forEach((child, index) => {
        const height = subtreeHeight(child, 1)
        const cy = cursor + height / 2
        const childSize = sizeOf(child, 1)
        const branch = index % branchCount
        const nx = rootSize.width / 2 + 80 + hGap + childSize.width / 2
        placeSubtree(child, nx, cy, 1, 1, branch, root.id)
        cursor += height
      })
    } else if (mode === 'fishbone') {
      const spineGap = Math.max(120, 250 + hGap)
      const startX = rootSize.width / 2 + 170
      const placeOutward = (node, x, y, depth, direction, branch) => {
        if (isCollapsed(node) || !node.children.length) return
        const nodeSize = sizeOf(node, depth)
        let cursor = y + direction * (nodeSize.height / 2 + Math.max(16, 34 + vGap))
        for (const child of node.children) {
          const childSize = sizeOf(child, depth + 1)
          const cy = cursor + (direction * childSize.height) / 2
          placeNode(child, x, cy, depth + 1, 0, branch, node.id, childSize)
          placeOutward(child, x, cy, depth + 1, direction, branch)
          cursor += direction * (childSize.height + Math.max(10, 26 + vGap))
        }
      }
      let lastX = 0
      root.children.forEach((child, index) => {
        const childSize = sizeOf(child, 1)
        const direction = index % 2 === 0 ? -1 : 1
        const x = startX + index * spineGap + childSize.width / 2
        const y = direction * (112 + childSize.height / 2)
        const branch = index % branchCount
        placeNode(child, x, y, 1, 0, branch, root.id, childSize)
        placeOutward(child, x, y, 1, direction, branch)
        lastX = Math.max(lastX, x)
      })
      fishboneSpine = `M ${(rootSize.width / 2).toFixed(1)} 0 L ${(lastX + 80).toFixed(1)} 0`
    } else if (mode === 'org') {
      const orgGap = Math.max(12, clamp(24 + rootSize.height * 0.05, 24, 40) + hGap)

      const subtreeWidth = (node, depth) => {
        const size = sizeOf(node, depth)
        if (isCollapsed(node) || !node.children.length) return size.width
        let total = 0
        node.children.forEach((child, index) => {
          total += subtreeWidth(child, depth + 1)
          if (index) total += orgGap
        })
        return Math.max(size.width, total)
      }

      const placeOrgChildren = (node, size, x, y, depth, branch) => {
        if (isCollapsed(node) || !node.children.length) return
        const widths = node.children.map((child) => subtreeWidth(child, depth + 1))
        const total = widths.reduce((sum, value) => sum + value, 0) + orgGap * (node.children.length - 1)
        let cursor = x - total / 2
        node.children.forEach((child, index) => {
          const childSize = sizeOf(child, depth + 1)
          const childWidth = widths[index]
          const cx = cursor + childWidth / 2
          const gap = Math.max(siblingGap(size), siblingGap(childSize))
          const cy = y + size.height / 2 + gap + childSize.height / 2
          const childBranch = depth === 0 ? index % branchCount : branch
          placeNode(child, cx, cy, depth + 1, 0, childBranch, node.id, childSize)
          placeOrgChildren(child, childSize, cx, cy, depth + 1, childBranch)
          cursor += childWidth + orgGap
        })
      }

      placeOrgChildren(root, rootSize, 0, 0, 0, null)
    } else {
      const entries = root.children.map((child, index) => ({
        child,
        index,
        height: subtreeHeight(child, 1),
      }))
      const right = []
      const left = []
      let rightHeight = 0
      let leftHeight = 0

      for (const entry of entries) {
        if (mode === 'right') {
          right.push(entry)
          rightHeight += entry.height
        } else if (mode === 'left') {
          left.push(entry)
          leftHeight += entry.height
        } else if (rightHeight <= leftHeight) {
          right.push(entry)
          rightHeight += entry.height
        } else {
          left.push(entry)
          leftHeight += entry.height
        }
      }

      const layoutGroup = (group, side) => {
        if (!group.length) return
        const total = group.reduce((sum, entry) => sum + entry.height, 0)
        const groupGap = groupBranchGap(
          rootSize,
          group.map((entry) => entry.child),
          1
        )
        let cursor = -total / 2
        for (const entry of group) {
          const childSize = sizeOf(entry.child, 1)
          const cy = cursor + entry.height / 2
          const nx = side * (rootSize.width / 2 + groupGap + childSize.width / 2)
          const branch = entry.index % branchCount
          placeSubtree(entry.child, nx, cy, side, 1, branch, rootRecord.id)
          cursor += entry.height
        }
      }

      layoutGroup(right, 1)
      layoutGroup(left, -1)
    }
  }

  // 左侧分支与右侧镜像：卡片右边缘贴着分支，文字默认右对齐；
  // 用户显式设置过对齐的段落仍按设置走，卡片位置与分支长度都不受影响。
  if (mode === 'left' || mode === 'both') {
    for (const record of nodes) {
      if (record.side !== -1) continue
      record.align = 'right'
      for (const block of record.textBlocks || []) {
        for (const line of block.lines || []) {
          if (!line.alignExplicit) line.align = 'right'
        }
      }
    }
  }

  const edges = []
  const edgeObstacles = nodes.map((node) => ({ id: node.id, rect: expandNodeRect(node, -2) }))
  const rectBoundary = (node, angle) => {
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const scale = 1 / Math.max(Math.abs(cos) / (node.w / 2), Math.abs(sin) / (node.h / 2))
    return { x: node.x + cos * scale, y: node.y + sin * scale }
  }
  for (const record of nodes) {
    if (!record.parentId) continue
    const parent = byId.get(record.parentId)
    if (!parent) continue
    const vertical =
      mode === 'org' ||
      mode === 'flowchart' ||
      (mode === 'timeline-h' && record.depth > 1) ||
      (mode === 'timeline-v' && record.depth === 1)
    const diagonal = mode === 'bubble' || mode === 'fishbone'
    let path
    if (edgeStyle === 'polyline') {
      const horizontalGap = Math.abs(record.x - parent.x)
      const verticalGap = Math.abs(record.y - parent.y)
      const axis = diagonal
        ? horizontalGap >= verticalGap
          ? 'h'
          : 'v'
        : vertical
          ? 'v'
          : 'h'
      path = orthogonalRoute(parent, record, axis, edgeObstacles).path
    } else if (diagonal) {
      const angle = Math.atan2(record.y - parent.y, record.x - parent.x)
      const start = rectBoundary(parent, angle)
      const end = rectBoundary(record, angle + Math.PI)
      const sx = start.x
      const sy = start.y
      const ex = end.x
      const ey = end.y
      if (edgeStyle === 'straight') {
        path = `M ${sx.toFixed(1)} ${sy.toFixed(1)} L ${ex.toFixed(1)} ${ey.toFixed(1)}`
      } else {
        const mx = (sx + ex) / 2 + (ey - sy) * 0.18
        const my = (sy + ey) / 2 - (ex - sx) * 0.18
        path = `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(
          1
        )} ${ey.toFixed(1)}`
      }
    } else if (vertical) {
      const sx = parent.x
      const sy = parent.y + parent.h / 2
      const ex = record.x
      const ey = record.y - record.h / 2
      if (edgeStyle === 'straight') {
        path = `M ${sx.toFixed(1)} ${sy.toFixed(1)} L ${ex.toFixed(1)} ${ey.toFixed(1)}`
      } else {
        const bend = Math.max(Math.abs(ey - sy) * 0.5, 18)
        path = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${sx.toFixed(1)} ${(sy + bend).toFixed(
          1
        )}, ${ex.toFixed(1)} ${(ey - bend).toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`
      }
    } else {
      path = horizontalEdgePath(parent, record, edgeStyle, record.side || 1)
    }

    edges.push({
      id: `${record.parentId}->${record.id}`,
      color: record.color,
      branch: record.branch,
      depth: record.depth,
      line: record.branchLine || 'solid',
      arrow: record.branchArrow || 'none',
      path,
      samples: sampleSvgPath(path, 6),
    })
  }

  let minX = 0
  let minY = 0
  let maxX = 0
  let maxY = 0
  for (const record of nodes) {
    minX = Math.min(minX, record.x - record.w / 2)
    maxX = Math.max(maxX, record.x + record.w / 2)
    minY = Math.min(minY, record.y - record.h / 2)
    maxY = Math.max(maxY, record.y + record.h / 2)
  }

  return {
    nodes,
    edges,
    byId,
    spine: fishboneSpine,
    bounds: { minX, minY, maxX, maxY },
  }
}


