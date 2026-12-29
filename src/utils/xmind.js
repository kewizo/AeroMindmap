import JSZip from 'jszip'
import { createNode } from '../model/mindmap.js'
import { t } from '../i18n'

const CONTENT_NS = 'urn:xmind:xmap:xmlns:content:2.0'
const XID_CHARS = '0123456789abcdefghijklmnopqrstuvwxyz'

function xid() {
  let value = ''
  for (let index = 0; index < 26; index += 1) {
    value += XID_CHARS[Math.floor(Math.random() * XID_CHARS.length)]
  }
  return value
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function safeLink(value) {
  const link = String(value || '').trim()
  if (!link) return ''
  try {
    const parsed = new URL(link)
    return ['http:', 'https:', 'mailto:', 'file:'].includes(parsed.protocol) ? link : ''
  } catch {
    return ''
  }
}

function htmlToText(html) {
  const source = String(html || '')
  if (!source) return ''
  try {
    const doc = new DOMParser().parseFromString(source, 'text/html')
    return doc.body?.textContent || ''
  } catch {
    return source.replace(/<[^>]*>/g, '')
  }
}

function topicToJson(node) {
  const topic = {
    id: xid(),
    class: 'topic',
    title: String(node.text ?? ''),
  }
  if (node.note) {
    topic.notes = { plain: { content: String(node.note) } }
  }
  if (node.link) {
    topic.href = node.link
  }
  const children = (node.children || []).map(topicToJson)
  if (children.length) topic.children = { attached: children }
  return topic
}

function topicToXml(node, isRoot = false) {
  const parts = [
    `<topic id="${xid()}"${isRoot ? ' structure-class="org.xmind.ui.map.unbalanced"' : ''}>`,
    `<title>${escapeXml(node.text)}</title>`,
  ]
  if (node.note) {
    parts.push(`<notes><plain>${escapeXml(node.note)}</plain></notes>`)
  }
  if (node.link) {
    parts.push(
      `<link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="${escapeXml(node.link)}"/>`
    )
  }
  const children = (node.children || []).map(topicToXml)
  if (children.length) {
    parts.push(`<children><topics type="attached">${children.join('')}</topics></children>`)
  }
  parts.push('</topic>')
  return parts.join('')
}

function buildContentXml(sheet, root) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<xmap-content xmlns="${CONTENT_NS}" version="2.0">
<sheet id="${escapeXml(sheet.id)}" timestamp="${Date.now()}">
${topicToXml(root, true)}
<title>${escapeXml(sheet.title)}</title>
</sheet>
</xmap-content>`
}

/** 生成 XMind Zen/2020+ 的 content.json，同时附带 XMind 8 的 content.xml 作为兼容层。 */
export async function buildXmindBlob(doc) {
  const sheetId = xid()
  const rootTopic = topicToJson(doc?.root || createNode('中心主题'))
  rootTopic.structureClass = 'org.xmind.ui.map.unbalanced'
  const sheet = {
    id: sheetId,
    class: 'sheet',
    title: doc?.title || '画布 1',
    rootTopic,
    topicPositioning: 'fixed',
  }
  const metadata = {
    creator: { name: 'AeroMindmap', version: '0.1.0' },
    activeSheetId: sheetId,
    dataStructureVersion: '2',
  }
  const manifest = {
    'file-entries': {
      'content.json': {},
      'metadata.json': {},
      'content.xml': {},
      'meta.xml': {},
      'styles.xml': {},
      'META-INF/manifest.xml': {},
    },
  }
  const metaXml = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<meta xmlns="urn:xmind:xmap:xmlns:meta:2.0" version="2.0">
<Author><Name>AeroMindmap</Name></Author>
</meta>`
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<xmap-styles xmlns="urn:xmind:xmap:xmlns:styles:2.0" version="2.0"/>`
  const legacyManifest = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<manifest xmlns="urn:xmind:xmap:xmlns:manifest:1.0">
<file-entry full-path="content.xml" media-type="text/xml"/>
<file-entry full-path="meta.xml" media-type="text/xml"/>
<file-entry full-path="styles.xml" media-type="text/xml"/>
<file-entry full-path="META-INF/manifest.xml" media-type="text/xml"/>
</manifest>`

  const zip = new JSZip()
  zip.file('content.json', JSON.stringify([sheet]))
  zip.file('metadata.json', JSON.stringify(metadata))
  zip.file('manifest.json', JSON.stringify(manifest))
  zip.file('content.xml', buildContentXml(sheet, doc?.root || createNode('中心主题')))
  zip.file('meta.xml', metaXml)
  zip.file('styles.xml', stylesXml)
  zip.file('META-INF/manifest.xml', legacyManifest)
  return zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  })
}

function readJsonTopic(topic, depth = 0) {
  const title = String(topic?.title ?? '').trim()
  const node = createNode(title || (depth === 0 ? '中心主题' : '新主题'))
  node.link = safeLink(topic?.href)
  const note = topic?.notes?.plain?.content ?? htmlToText(topic?.notes?.html?.content)
  if (note) node.note = String(note)
  if (depth >= 120) return node
  const children = Array.isArray(topic?.children?.attached) ? topic.children.attached : []
  node.children = children.slice(0, 2000).map((child) => readJsonTopic(child, depth + 1))
  return node
}

function directChild(element, name) {
  return Array.from(element?.children || []).find((child) => child.localName === name) || null
}

function readXmlTopic(element, depth = 0) {
  const titleEl = directChild(element, 'title')
  const title = String(titleEl?.textContent || '').trim()
  const node = createNode(title || (depth === 0 ? '中心主题' : '新主题'))
  const href =
    element.getAttribute('xlink:href') ||
    element.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ||
    element.getAttribute('href')
  node.link = safeLink(href)
  const notes = directChild(element, 'notes')
  const note = notes ? String(notes.textContent || '').trim() : ''
  if (note) node.note = note
  if (depth >= 120) return node
  const childrenEl = directChild(element, 'children')
  const topicsEl = directChild(childrenEl, 'topics')
  if (topicsEl && (!topicsEl.getAttribute('type') || topicsEl.getAttribute('type') === 'attached')) {
    node.children = Array.from(topicsEl.children)
      .filter((child) => child.localName === 'topic')
      .slice(0, 2000)
      .map((child) => readXmlTopic(child, depth + 1))
  }
  return node
}

function parseXmlContent(xml, fallbackTitle) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const sheet =
    Array.from(doc.getElementsByTagName('*')).find((element) => element.localName === 'sheet') ||
    doc.documentElement
  const topic =
    Array.from(sheet?.children || []).find((child) => child.localName === 'topic') ||
    Array.from(doc.getElementsByTagName('*')).find((element) => element.localName === 'topic')
  if (!topic) return null
  const titleEl = directChild(sheet, 'title')
  return {
    title: String(titleEl?.textContent || '').trim() || fallbackTitle,
    root: readXmlTopic(topic),
    sheetCount: 1,
  }
}

/** 读取 .xmind：优先 Zen/2020+ 的 content.json，缺失时回退 XMind 8 的 content.xml。 */
export async function parseXmindFile(file) {
  const name = String(file?.name || '导入的导图').replace(/\.xmind$/i, '').trim() || '导入的导图'
  const buffer = await file.arrayBuffer()
  const zip = await JSZip.loadAsync(buffer)
  const jsonEntry = zip.file('content.json')
  if (jsonEntry) {
    try {
      const raw = JSON.parse(await jsonEntry.async('string'))
      const sheets = Array.isArray(raw) ? raw : Array.isArray(raw?.sheets) ? raw.sheets : []
      const sheet = sheets.find((item) => item?.rootTopic)
      if (sheet) {
        return {
          title: String(sheet.title || name).trim() || name,
          root: readJsonTopic(sheet.rootTopic),
          sheetCount: sheets.length,
        }
      }
    } catch {
      /* 继续尝试 content.xml */
    }
  }
  const xmlEntry = zip.file('content.xml')
  if (xmlEntry) {
    const parsed = parseXmlContent(await xmlEntry.async('string'), name)
    if (parsed) return parsed
  }
  throw new Error(t('未找到可识别的 XMind 内容（content.json / content.xml）'))
}
