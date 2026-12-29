import { splitRichLines } from './rich'

let counter = 0

export function uid(prefix = 'n') {
  counter += 1
  return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export function normalizeBranchLine(value) {
  return value === 'dashed' || value === 'dotted' ? value : 'solid'
}

export function normalizeBranchArrow(value) {
  return value === 'end' || value === 'start' || value === 'both' ? value : 'none'
}

export function createStyle() {
  return {
    fontSize: 0,
    color: '',
    bold: null,
    italic: false,
    underline: false,
    // 节点文字默认水平左对齐，同级节点首字才落在同一条竖线上。
    align: 'left',
    bg: '',
    letterSpacing: 0,
    lineSpacing: 0,
    // 该节点与父级之间的分支线样式：实线/虚线/点线，以及箭头（无/指向子节点/指向父节点/双向）。
    branchLine: 'solid',
    branchArrow: 'none',
    // 节点文字的垂直对齐：文字在卡片内的上/中/下。
    vAlign: 'middle',
    highlightRanges: [],
  }
}

export function countTextLines(text) {
  return Math.max(1, String(text ?? '').split('\n').length)
}

/* ------------------------------ 段落模型 ------------------------------ */
// 对齐是段落属性，不再是「行下标数组」。段落形如 { text, align, html? }，
// html 仅用于保存该段的富文本；没有富文本时只有 { text, align }。

export function isValidAlign(value) {
  return value === 'left' || value === 'center' || value === 'right'
}

export function isValidVAlign(value) {
  return value === 'top' || value === 'middle' || value === 'bottom'
}

function escapeParagraphText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** 节点表格数据归一化：cells 保存纯文本，cellHtml 保存单元格富文本（无则回退纯文本）。 */
export function normalizeTable(table) {
  if (!table || typeof table !== 'object') return null
  const rows = Math.max(1, Math.min(20, Math.round(Number(table.rows) || 0)))
  const cols = Math.max(1, Math.min(20, Math.round(Number(table.cols) || 0)))
  const cells = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => String(table.cells?.[r]?.[c] ?? ''))
  )
  const cellHtml = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) =>
      typeof table.cellHtml?.[r]?.[c] === 'string' ? table.cellHtml[r][c] : ''
    )
  )
  const colWidths = Array.from({ length: cols }, (_, c) =>
    Math.max(36, Math.min(320, Math.round(Number(table.colWidths?.[c]) || 84)))
  )
  const rowHeights = Array.from({ length: rows }, (_, r) =>
    Math.max(24, Math.min(160, Math.round(Number(table.rowHeights?.[r]) || 30)))
  )
  const aligns = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => {
      const value = table.aligns?.[r]?.[c]
      return value === 'left' || value === 'right' ? value : 'center'
    })
  )
  // 单元格垂直对齐（上/中/下），缺省居中，与历史数据的渲染行为一致。
  const valigns = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => {
      const value = table.valigns?.[r]?.[c]
      return isValidVAlign(value) ? value : 'middle'
    })
  )
  return { rows, cols, cells, cellHtml, colWidths, rowHeights, aligns, valigns }
}

export function normalizeParagraphs(list, fallbackAlign = 'left') {
  const source = Array.isArray(list) ? list : []
  const fallback = isValidAlign(fallbackAlign) ? fallbackAlign : 'left'
  const result = source.map((item) => ({
    text: String(item?.text ?? ''),
    align: isValidAlign(item?.align) ? item.align : fallback,
    // 是否被用户显式设置过对齐：大纲默认左对齐，只有显式设置才沿用 center/right。
    alignExplicit: item?.alignExplicit === true,
    html: typeof item?.html === 'string' ? item.html : '',
  }))
  if (!result.length) result.push({ text: '', align: fallback, alignExplicit: false, html: '' })
  return result
}

/** 老文档迁移：按换行拆段，对齐沿用 lineAligns，缺省用节点默认对齐。 */
export function paragraphsFromLegacy(node) {
  const fallback = isValidAlign(node?.style?.align) ? node.style.align : 'left'
  const lines = String(node?.text ?? '').split('\n')
  const aligns = Array.isArray(node?.lineAligns) ? node.lineAligns : []
  const richLines = node?.rich ? splitRichLines(node.rich) : []
  const paragraphs = lines.map((text, index) => ({
    text,
    align: isValidAlign(aligns[index]) ? aligns[index] : fallback,
    // 老文档的 lineAligns 视为用户显式设置，大纲继续沿用。
    alignExplicit: isValidAlign(aligns[index]),
    html: richLines[index] || '',
  }))
  // 旧渲染会丢弃末尾占位换行产生的空行，迁移时保持同样视觉；纯空格行是用户内容，保留。
  while (
    paragraphs.length > 1 &&
    !paragraphs[paragraphs.length - 1].text &&
    !paragraphs[paragraphs.length - 1].html
  ) {
    paragraphs.pop()
  }
  return paragraphs
}

export function paragraphsToText(paragraphs) {
  return (Array.isArray(paragraphs) ? paragraphs : []).map((item) => item.text ?? '').join('\n')
}

export function paragraphsToRich(paragraphs) {
  const list = Array.isArray(paragraphs) ? paragraphs : []
  if (!list.some((item) => item.html)) return ''
  return list
    .map((item) => item.html || escapeParagraphText(item.text).replace(/\n/g, '<br>'))
    .join('<br>')
}

/** 把段落写回节点，并同步旧的 text / rich 字段，供导出与搜索继续使用。 */
export function applyParagraphsToNode(node, list, fallbackAlign) {
  if (!node) return []
  const defaultAlign = isValidAlign(fallbackAlign)
    ? fallbackAlign
    : isValidAlign(node.style?.align)
      ? node.style.align
      : 'left'
  node.paragraphs = normalizeParagraphs(list, defaultAlign)
  node.text = paragraphsToText(node.paragraphs)
  node.rich = paragraphsToRich(node.paragraphs)
  delete node.lineAligns
  return node.paragraphs
}

export function normalizeHighlightRanges(ranges, length) {
  if (!Array.isArray(ranges)) return []
  const limit = Math.max(0, Number(length) || 0)
  const items = []
  for (const range of ranges) {
    const start = Number(Array.isArray(range) ? range[0] : range?.start)
    const end = Number(Array.isArray(range) ? range[1] : range?.end)
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue
    const a = Math.max(0, Math.min(limit, Math.round(Math.min(start, end))))
    const b = Math.max(0, Math.min(limit, Math.round(Math.max(start, end))))
    if (b > a) items.push([a, b])
  }
  items.sort((left, right) => left[0] - right[0])
  const merged = []
  for (const [a, b] of items) {
    const last = merged[merged.length - 1]
    if (last && a <= last[1]) last[1] = Math.max(last[1], b)
    else merged.push([a, b])
  }
  return merged
}

export function createNode(text = '新主题', children = []) {
  const paragraphs = String(text ?? '')
    .split('\n')
    .map((line) => ({ text: line, align: 'left', html: '' }))
  return {
    id: uid(),
    text: paragraphsToText(paragraphs),
    paragraphs,
    // 段落对齐已是唯一来源，lineAligns 仅用于读取老文档。
    collapsed: false,
    style: createStyle(),
    rich: '',
    image: null,
    images: [],
    // 多图排列：vertical 上下堆叠（默认），horizontal 左右并排。
    imageLayout: 'vertical',
    // 多图统一尺寸：垂直排列为统一宽度、水平排列为统一行高，0 表示按首图自适应推导。
    imageSize: 0,
    table: null,
    link: '',
    note: '',
    // 记录节点来源：'ul'/'ol' 由 Markdown 列表导入，导出时还原成列表。
    listKind: null,
    children,
  }
}

export function createDocument(title = '未命名导图', root = createNode('中心主题'), mode = 'map', folderId = null) {
  return {
    id: uid('doc'),
    kind: 'doc',
    title,
    mode,
    folderId,
    updatedAt: Date.now(),
    relations: [],
    root,
  }
}

export function createFolder(title = '新建文件夹', parentId = null) {
  return {
    id: uid('fld'),
    kind: 'folder',
    title,
    parentId,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
}

export function createSampleDoc() {
  const doc = createDocument(
    '产品规划',
    createNode('产品规划', [
      createNode('市场调研', [createNode('竞品分析'), createNode('用户访谈')]),
      createNode('功能设计', [createNode('核心流程'), createNode('交互原型')]),
      createNode('技术架构', [createNode('前端框架'), createNode('数据模型')]),
      createNode('上线计划', [createNode('测试验收'), createNode('版本发布')]),
    ])
  )
  const root = doc.root
  root.style.bold = true
  root.children[0].rich = '市场<b>调研</b>'
  root.children[0].text = '市场调研'
  root.children[1].style.bg = '#EEF4FF'
  root.children[1].style.color = '#2F4FBF'
  root.children[1].style.bold = true
  root.children[2].children[0].rich = '前端<i>框架</i>'
  root.children[2].children[0].text = '前端框架'
  root.children[2].children[0].style.color = '#B45309'
  return doc
}

export function cloneNode(node) {
  const style = { ...createStyle(), ...(node.style || {}) }
  style.highlightRanges = (node.style?.highlightRanges || []).map((range) => [...range])
  const paragraphs = (Array.isArray(node.paragraphs) && node.paragraphs.length
    ? node.paragraphs
    : paragraphsFromLegacy(node)
  ).map((item) => ({
    text: String(item.text ?? ''),
    align: isValidAlign(item.align) ? item.align : 'left',
    alignExplicit: item?.alignExplicit === true,
    html: typeof item.html === 'string' ? item.html : '',
  }))
  return {
    id: uid(),
    text: paragraphsToText(paragraphs),
    paragraphs,
    collapsed: !!node.collapsed,
    style,
    rich: paragraphsToRich(paragraphs),
    image: node.image && node.image.src ? { ...node.image } : null,
    images: (Array.isArray(node.images) ? node.images : node.image ? [node.image] : [])
      .filter((item) => item && item.src)
      .map((item) => ({ ...item })),
    imageLayout: node.imageLayout === 'horizontal' ? 'horizontal' : 'vertical',
    imageSize: Number(node.imageSize) > 0 ? Math.round(Number(node.imageSize)) : 0,
    table: normalizeTable(node.table),
    link: node.link || '',
    note: typeof node.note === 'string' ? node.note : '',
    listKind: node.listKind === 'ol' ? 'ol' : node.listKind === 'ul' ? 'ul' : null,
    children: (node.children || []).map(cloneNode),
  }
}

export function normalizeNode(node) {
  if (!node || typeof node !== 'object') return
  node.collapsed = !!node.collapsed
  node.style = { ...createStyle(), ...(node.style || {}) }
  if (typeof node.style.bold === 'string') node.style.bold = node.style.bold === 'true'
  // 默认水平对齐改为左对齐：历史上 style.align 会被自动写成 center，
  // 不能再当作“用户显式设置”。显式对齐只认段落上的 alignExplicit 标记。
  node.style.align = 'left'
  node.style.letterSpacing = Number(node.style.letterSpacing) || 0
  node.style.lineSpacing = Number(node.style.lineSpacing) || 0
  node.style.branchLine = normalizeBranchLine(node.style.branchLine)
  node.style.branchArrow = normalizeBranchArrow(node.style.branchArrow)
  if (!isValidVAlign(node.style.vAlign)) node.style.vAlign = 'middle'
  if (typeof node.rich !== 'string') node.rich = ''

  const fallbackAlign = isValidAlign(node.style.align) ? node.style.align : 'left'
  const hadParagraphs = Array.isArray(node.paragraphs) && node.paragraphs.length > 0
  if (!hadParagraphs) {
    if (typeof node.text !== 'string') node.text = '中心主题'
    node.paragraphs = paragraphsFromLegacy(node)
  } else {
    node.paragraphs = normalizeParagraphs(node.paragraphs, fallbackAlign)
    // 单段老富文本在已有 paragraphs 结构时补挂到第一段。
    if (node.rich && node.paragraphs.length === 1 && !node.paragraphs[0].html) {
      node.paragraphs[0].html = node.rich
    }
  }
  // 没有显式对齐标记的段落统一回到默认左对齐（含老文档里被自动写成 center 的段落）。
  node.paragraphs = node.paragraphs.map((item) =>
    item.alignExplicit === true ? item : { ...item, align: 'left' }
  )
  node.text = paragraphsToText(node.paragraphs)
  node.rich = paragraphsToRich(node.paragraphs)
  delete node.lineAligns

  if (node.style.highlight && !Array.isArray(node.style.highlightRanges)) {
    node.style.highlightRanges = node.text ? [[0, node.text.length]] : []
  }
  delete node.style.highlight
  node.style.highlightRanges = normalizeHighlightRanges(node.style.highlightRanges, node.text.length)
  if (typeof node.link !== 'string') node.link = ''
  if (typeof node.note !== 'string') node.note = ''
  node.listKind = node.listKind === 'ol' ? 'ol' : node.listKind === 'ul' ? 'ul' : null
  // 节点支持多图：统一归一化成 images 列表，首图同时写回 node.image 兼容旧逻辑与旧导出。
  const rawImages = Array.isArray(node.images) ? node.images : node.image ? [node.image] : []
  node.images = rawImages
    .filter((item) => item && typeof item === 'object' && item.src)
    .map((item) => {
      const naturalW = Math.max(1, Number(item.w) || 1)
      const naturalH = Math.max(1, Number(item.h) || 1)
      // 自适应尺寸：没存过显示宽度时按原图自然像素宽（只有超上限才等比缩小），
      // 不再默认按最大尺寸落库；276 与子节点布局上限一致，用户显式设置的值仍可到 312。
      const stored = Number(item.displayW)
      const displayW =
        item.displayW !== undefined && Number.isFinite(stored) && stored > 0
          ? Math.max(24, Math.min(312, Math.round(stored)))
          : Math.max(24, Math.min(276, Math.round(naturalW)))
      return { src: String(item.src), w: naturalW, h: naturalH, displayW }
    })
  node.image = node.images[0] || null
  node.imageLayout = node.imageLayout === 'horizontal' ? 'horizontal' : 'vertical'
  // 多图统一尺寸：未存过（老文档/新插入）保持 0，由布局按首图显示宽度推导。
  const storedSize = Number(node.imageSize)
  node.imageSize =
    Number.isFinite(storedSize) && storedSize > 0
      ? Math.max(24, Math.min(312, Math.round(storedSize)))
      : 0
  if (node.table && typeof node.table === 'object') {
    node.table = normalizeTable(node.table)
  } else {
    node.table = null
  }
  if (!Array.isArray(node.children)) node.children = []
  node.children.forEach(normalizeNode)
}

export const DEFAULT_DOC_SETTINGS = {
  layout: 'both',
  edge: 'curve',
  background: 'dots',
  colorMode: 'color',
  // 节点间距增量（px）。默认 0 时与旧版布局完全一致。
  hGap: 0,
  vGap: 0,
}

export function normalizeDocument(doc) {
  if (!doc || !doc.root) return doc
  if (!doc.id) doc.id = uid('doc')
  doc.kind = 'doc'
  if (!doc.title) doc.title = '未命名导图'
  if (!doc.updatedAt) doc.updatedAt = Date.now()
  if (!['map', 'outline'].includes(doc.mode)) doc.mode = 'map'
  if (doc.folderId === undefined) doc.folderId = null
  doc.settings = { ...DEFAULT_DOC_SETTINGS, ...(doc.settings || {}) }
  if (!['color', 'solid'].includes(doc.settings.colorMode)) doc.settings.colorMode = 'color'
  const normalizeGap = (value) => {
    const number = Number(value)
    if (!Number.isFinite(number)) return 0
    return Math.max(-12, Math.min(48, Math.round(number / 4) * 4))
  }
  doc.settings.hGap = normalizeGap(doc.settings.hGap)
  doc.settings.vGap = normalizeGap(doc.settings.vGap)
  delete doc.settings.hideGuides
  doc.relations = Array.isArray(doc.relations)
    ? doc.relations
        .filter((relation) => relation && relation.from && relation.to && relation.from !== relation.to)
        .map((relation, index) => ({
          id: relation.id || `rel_${index}`,
          from: relation.from,
          to: relation.to,
        }))
    : []
  normalizeNode(doc.root)
  return doc
}

export function normalizeFolder(folder) {
  if (!folder) return folder
  if (!folder.id) folder.id = uid('fld')
  folder.kind = 'folder'
  if (!folder.title) folder.title = '新建文件夹'
  if (folder.parentId === undefined) folder.parentId = null
  if (!folder.createdAt) folder.createdAt = Date.now()
  if (!folder.updatedAt) folder.updatedAt = folder.createdAt
  return folder
}

export function countNodes(node) {
  if (!node) return 0
  return 1 + (node.children || []).reduce((total, child) => total + countNodes(child), 0)
}
