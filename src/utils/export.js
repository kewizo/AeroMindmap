import { Capacitor } from '@capacitor/core'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import { computeLayout, NODE_PAD_X, relationRoutes } from '../model/layout'
import { richToMarkdown } from '../model/rich'
import { settings, state, THEMES } from '../store/mindmap'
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

export function buildMarkdown(doc = state.doc) {
  const lines = [
    `# ${doc?.title || '思维导图'}`,
    '',
    `> 由 AeroMindmap 导出 · ${new Date().toLocaleString('zh-CN')}`,
    '',
  ]
  const walk = (node, depth) => {
    const indent = '  '.repeat(depth)
    const content = richToMarkdown(node.rich, node.text)
    const text = depth === 0 && !node.rich ? `**${content}**` : content
    lines.push(`${indent}- ${text}`)
    for (const child of node.children || []) walk(child, depth + 1)
  }
  walk(doc.root, 0)
  return `${lines.join('\n')}\n`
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

function textAnchor(node) {
  return node.align === 'left' ? 'start' : node.align === 'right' ? 'end' : 'middle'
}

function textX(node) {
  if (node.align === 'left') return -node.w / 2 + NODE_PAD_X
  if (node.align === 'right') return node.w / 2 - NODE_PAD_X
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

function tableCellLabel(node, row, col) {
  const text = String(node.table.cells?.[row]?.[col] ?? '')
  const max = Math.max(3, Math.floor((node.table.colWidths[col] - 8) / 7))
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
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
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
  )
  parts.push(
    `<defs><marker id="relationArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="#F59E0B"/></marker></defs>`
  )
  parts.push(`<rect width="${width}" height="${height}" fill="${background}"/>`)
  parts.push(
    `<g font-family="${FONT_STACK_SVG}" transform="translate(${offsetX.toFixed(1)} ${offsetY.toFixed(
      1
    )})">`
  )

  for (const edge of layout.edges) {
    parts.push(
      `<path d="${edge.path}" fill="none" stroke="${edge.color}" stroke-width="${
        edge.depth === 1 ? 2.6 : 1.7
      }" stroke-linecap="round" opacity="0.85"/>`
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
    const stroke = isRoot ? theme.primary : isBranch ? node.bg || branchColor : branchColor || NODE_BORDER
    const strokeWidth = isRoot ? 2 : isBranch ? 1.5 : 1.3
    const baseColor = nodeTextColor(node, theme)

    parts.push(`<g transform="translate(${node.x.toFixed(1)} ${node.y.toFixed(1)})">`)
    parts.push(
      `<rect x="${(-node.w / 2).toFixed(1)}" y="${(-node.h / 2).toFixed(
        1
      )}" width="${node.w.toFixed(1)}" height="${node.h.toFixed(1)}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`
    )

    if (node.image) {
      parts.push(
        `<image href="${escapeXml(node.image.src)}" x="${node.image.x.toFixed(1)}" y="${node.image.y.toFixed(
          1
        )}" width="${node.image.w.toFixed(1)}" height="${node.image.h.toFixed(
          1
        )}" preserveAspectRatio="xMidYMid meet"/>`
      )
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
        const lineLeft =
          textX(node) -
          (node.align === 'center' ? line.width / 2 : node.align === 'right' ? line.width : 0)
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
          `<text x="${textX(node).toFixed(1)}" y="${y.toFixed(
            1
          )}" text-anchor="${textAnchor(node)}" dominant-baseline="central" font-size="${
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
          parts.push(
            `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${node.table.colWidths[col].toFixed(
              1
            )}" height="${node.table.rowHeights[row].toFixed(1)}" fill="none" stroke="${
              theme.border
            }" stroke-width="1"/>`
          )
          parts.push(
            `<text x="${(x + node.table.colWidths[col] / 2).toFixed(1)}" y="${(
              y +
              node.table.rowHeights[row] / 2
            ).toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="11" fill="${
              theme.text
            }">${escapeXml(tableCellLabel(node, row, col))}</text>`
          )
        }
      }
    }

    parts.push('</g>')
  }

  parts.push('</g></svg>')
  return { markup: parts.join(''), width, height }
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('导出图片渲染失败'))
    image.src = src
  })
}

async function renderToCanvas(scale = 2, doc = state.doc) {
  const { markup, width, height } = buildSvgMarkup(doc)
  const blob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  try {
    const image = await loadImage(url)
    const ratio = Math.max(0.5, Math.min(scale, 4096 / width, 4096 / height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    const context = canvas.getContext('2d')
    context.fillStyle = currentTheme().canvas
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return { canvas, width, height }
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function buildPngDataUrl(scale = 2, doc = state.doc) {
  const { canvas } = await renderToCanvas(scale, doc)
  return canvas.toDataURL('image/png')
}

function buildPdfBase64(jpegBase64, imageWidth, imageHeight, pageWidth, pageHeight) {
  const jpeg = atob(jpegBase64)
  const content = `q\n${pageWidth} 0 0 ${pageHeight} 0 0 cm\n/Im0 Do\nQ`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    `<< /Type /XObject /Subtype /Image /Width ${imageWidth} /Height ${imageHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n${jpeg}\nendstream`,
  ]

  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((body, index) => {
    offsets.push(pdf.length)
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`
  })

  const xrefStart = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let index = 1; index <= objects.length; index += 1) {
    pdf += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`
  return btoa(pdf)
}

export async function buildPdfBase64String(doc = state.doc) {
  const { canvas, width, height } = await renderToCanvas(3, doc)
  const jpegBase64 = canvas.toDataURL('image/jpeg', 0.95).split(',')[1]
  const limit = 14400
  const ratio = Math.min(1, limit / width, limit / height)
  const pageWidth = Math.max(1, Math.round(width * ratio))
  const pageHeight = Math.max(1, Math.round(height * ratio))
  return buildPdfBase64(jpegBase64, canvas.width, canvas.height, pageWidth, pageHeight)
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
    reader.onerror = () => reject(new Error('压缩包读取失败'))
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
      dialogTitle: '导出导图',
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
      dialogTitle: '分享导图',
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

export async function sharePng() {
  const dataUrl = await buildPngDataUrl()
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

export async function exportPng() {
  const dataUrl = await buildPngDataUrl()
  const base64 = dataUrl.split(',')[1]
  await saveFile({ filename: safeFilename('png'), data: base64, mime: 'image/png', base64: true })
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
  if (!docs || !docs.length) throw new Error('文件夹内没有可导出的文档')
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
      const dataUrl = await buildPngDataUrl(2, doc)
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
