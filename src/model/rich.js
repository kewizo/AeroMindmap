const ALLOWED_TAGS = new Set([
  'B',
  'STRONG',
  'I',
  'EM',
  'U',
  'S',
  'DEL',
  'STRIKE',
  'CODE',
  'A',
  'SPAN',
  'BR',
  'DIV',
  'P',
])
const COLOR_PATTERN = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|[a-z]{3,20})$/i
const SAFE_HREF = /^(https?:|mailto:|tel:|#)/i
const MEDIA_ATTR = 'data-inline-media'

function escapeText(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeAttr(value) {
  return escapeText(value).replace(/"/g, '&quot;')
}

function cleanStyle(styleText) {
  const output = []
  for (const declaration of String(styleText || '').split(';')) {
    const index = declaration.indexOf(':')
    if (index < 0) continue
    const prop = declaration.slice(0, index).trim().toLowerCase()
    const value = declaration.slice(index + 1).trim()
    if (!value) continue
    if (prop === 'color' && COLOR_PATTERN.test(value)) output.push(`color:${value}`)
    else if (prop === 'font-size' && /^\d+(?:\.\d+)?px$/i.test(value))
      output.push(`font-size:${value}`)
    else if (prop === 'font-weight' && /^(bold|normal|[1-9]00)$/i.test(value)) output.push(`font-weight:${value}`)
    else if (prop === 'font-style' && /^(italic|normal)$/i.test(value)) output.push(`font-style:${value}`)
    else if (prop === 'text-decoration' && /^(underline|none)$/i.test(value)) output.push(`text-decoration:${value}`)
  }
  return output.join(';')
}

function parseFragment(html) {
  const source = String(html ?? '').replace(/<br\s*\/?>/gi, '<br>')
  if (!source) return null
  try {
    const doc = new DOMParser().parseFromString(`<div id="__root__">${source}</div>`, 'text/html')
    return doc.getElementById('__root__')
  } catch {
    return null
  }
}

function trimTrailingBreaks(html) {
  let result = String(html ?? '')
  let previous = ''
  // 浏览器 contenteditable 常在末尾留下占位 <br>/空块，删除换行后会变成多余空行。
  // 注意只清理真正的空块：块内只有空格时是用户内容，必须保留。
  while (result !== previous) {
    previous = result
    result = result
      .replace(/[\r\n]+$/, '')
      .replace(/<br\s*\/?>((?:\s*<\/(?:b|strong|i|em|u|span|div|p)>)*)$/i, '$1')
      .replace(/(?:<(?:div|p)>(?:<br\s*\/?>)?<\/(?:div|p)>)+$/gi, '')
  }
  return result
}

/**
 * 白名单清洗：只保留加粗/斜体/下划线/颜色/换行等安全的行内格式，
 * 移除脚本、事件属性、外链等潜在 XSS 载体。
 */
export function sanitizeRich(html) {
  const root = parseFragment(html)
  if (!root) return escapeText(String(html ?? '').replace(/<[^>]*>/g, ''))

  const walk = (node) => {
    if (node.nodeType === 3) return escapeText(node.nodeValue || '')
    if (node.nodeType !== 1) return ''
    const tag = node.tagName.toUpperCase()
    if (!ALLOWED_TAGS.has(tag)) return [...node.childNodes].map(walk).join('')
    if (tag === 'BR') return '<br>'
    if (tag === 'SPAN') {
      const media = node.getAttribute(MEDIA_ATTR)
      // 图片/表格在富文本里以占位标记形式存在，只保留类型，避免带入任意属性。
      if (media === 'image' || media === 'table') {
        return `<span ${MEDIA_ATTR}="${media}" contenteditable="false"></span>`
      }
    }
    const inner = [...node.childNodes].map(walk).join('')
    if (tag === 'SPAN') {
      const style = cleanStyle(node.getAttribute('style'))
      return style ? `<span style="${escapeAttr(style)}">${inner}</span>` : inner
    }
    if (tag === 'A') {
      const href = String(node.getAttribute('href') || '').trim()
      // 只保留安全协议，避免导入时带入 javascript: 之类的链接。
      return SAFE_HREF.test(href) ? `<a href="${escapeAttr(href)}">${inner}</a>` : inner
    }
    const name =
      tag === 'STRONG' ? 'b' : tag === 'EM' ? 'i' : tag === 'DEL' || tag === 'STRIKE' ? 's' : tag.toLowerCase()
    return `<${name}>${inner}</${name}>`
  }

  return trimTrailingBreaks([...root.childNodes].map(walk).join(''))
}

function serializeNodes(nodes) {
  return nodes
    .map((node) => (node.nodeType === 3 ? escapeText(node.nodeValue || '') : node.outerHTML))
    .join('')
}

/**
 * 按富文本中的媒体标记拆分内容，得到有序的文本段与媒体段。
 */
export function splitRichMedia(html) {
  const root = parseFragment(html)
  if (!root) {
    const text = String(html ?? '')
    return text ? [{ type: 'text', html: escapeText(text) }] : []
  }
  const blocks = []
  let group = []
  const flush = () => {
    if (!group.length) return
    blocks.push({ type: 'text', html: serializeNodes(group) })
    group = []
  }
  for (const child of [...root.childNodes]) {
    if (child.nodeType === 1) {
      const media = child.tagName.toUpperCase() === 'SPAN' ? child.getAttribute(MEDIA_ATTR) : null
      if (media === 'image' || media === 'table') {
        flush()
        blocks.push({ type: 'media', media })
        continue
      }
    }
    group.push(child)
  }
  flush()
  return blocks
}

/**
 * 删除富文本中的媒体标记；media 为空时删除全部媒体标记。
 */
export function removeRichMedia(html, media) {
  const root = parseFragment(html)
  if (!root) return html
  root.querySelectorAll(`span[${MEDIA_ATTR}]`).forEach((item) => {
    if (!media || item.getAttribute(MEDIA_ATTR) === media) item.remove()
  })
  return root.innerHTML
}

export function richToPlain(html) {
  if (!html) return ''
  const root = parseFragment(html)
  if (!root) return String(html).replace(/<[^>]*>/g, '')
  return (root.textContent || '').replace(/\u00a0/g, ' ')
}

/**
 * 把富文本按换行拆成段落级 HTML：顶层及嵌套的 <br>、<div>、<p> 都视为段落分隔。
 * 行内格式会被重新包好，图片/表格占位标记保持在原段落内。
 */
export function splitRichLines(html) {
  const root = parseFragment(html)
  if (!root) return []
  const split = (parent) => {
    const parts = ['']
    const pushText = (value) => {
      parts[parts.length - 1] += value
    }
    const br = () => parts.push('')
    for (const child of [...parent.childNodes]) {
      if (child.nodeType === 3) {
        pushText(escapeText(child.nodeValue || ''))
        continue
      }
      if (child.nodeType !== 1) continue
      const tag = child.tagName.toUpperCase()
      if (tag === 'BR') {
        br()
        continue
      }
      if (tag === 'DIV' || tag === 'P') {
        if (parts[parts.length - 1]) br()
        split(child).forEach((value, index) => {
          if (index) br()
          pushText(value)
        })
        continue
      }
      const attrs = [...child.attributes]
        .map((attr) => ` ${attr.name}="${escapeAttr(attr.value)}"`)
        .join('')
      const open = `<${child.tagName.toLowerCase()}${attrs}>`
      const close = `</${child.tagName.toLowerCase()}>`
      split(child).forEach((value, index) => {
        if (index) br()
        if (value) pushText(`${open}${value}${close}`)
      })
    }
    return parts
  }
  return split(root)
}

export function htmlHasFormatting(html) {
  return /<(b|strong|i|em|u|s|del|strike|code|a|span|br|div|p)\b/i.test(String(html || ''))
}

/**
 * 将安全 HTML 解析为带样式的文本片段，供 SVG 布局与导出使用。
 */
export function parseRich(html) {
  const root = parseFragment(html)
  if (!root) {
    const plain = String(html ?? '').replace(/<[^>]*>/g, '')
    return plain
      ? [
          {
            text: plain,
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            code: false,
            href: '',
            color: '',
            fontSize: '',
            highlight: false,
          },
        ]
      : []
  }

  const runs = []
  const push = (text, style) => {
    if (!text) return
    const last = runs[runs.length - 1]
    if (
      last &&
      last.bold === style.bold &&
      last.italic === style.italic &&
      last.underline === style.underline &&
      !!last.strike === !!style.strike &&
      !!last.code === !!style.code &&
      (last.href || '') === (style.href || '') &&
      last.color === style.color &&
      last.fontSize === style.fontSize &&
      last.highlight === style.highlight
    ) {
      last.text += text
    } else {
      runs.push({ text, ...style })
    }
  }

  const walk = (node, style) => {
    if (node.nodeType === 3) {
      push(node.nodeValue || '', style)
      return
    }
    if (node.nodeType !== 1) return
    const tag = node.tagName.toUpperCase()
    if (tag === 'BR') {
      push('\n', style)
      return
    }
    if (tag === 'DIV' || tag === 'P') {
      if (runs.length) push('\n', style)
      for (const child of node.childNodes) walk(child, style)
      return
    }

    let next = style
    if (tag === 'B' || tag === 'STRONG') next = { ...style, bold: true }
    else if (tag === 'I' || tag === 'EM') next = { ...style, italic: true }
    else if (tag === 'U') next = { ...style, underline: true }
    else if (tag === 'S' || tag === 'DEL' || tag === 'STRIKE') next = { ...style, strike: true }
    else if (tag === 'CODE') next = { ...style, code: true }
    else if (tag === 'A') {
      const href = String(node.getAttribute('href') || '').trim()
      next = { ...style, href, underline: true }
    } else if (tag === 'MARK') next = { ...style, highlight: true }
    else if (tag === 'SPAN') {
      const raw = (node.getAttribute('style') || '').toLowerCase()
      const computed = node.style
      next = { ...style }
      if (computed?.color) next.color = computed.color
      if (computed?.fontSize) next.fontSize = computed.fontSize
      if (computed?.fontWeight === 'bold' || Number(computed?.fontWeight) >= 600 || raw.includes('font-weight:bold')) {
        next.bold = true
      }
      if (computed?.fontStyle === 'italic' || raw.includes('font-style:italic')) next.italic = true
      if (raw.includes('underline')) next.underline = true
    }
    for (const child of node.childNodes) walk(child, next)
  }

  for (const child of root.childNodes) {
    walk(child, {
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      code: false,
      href: '',
      color: '',
      fontSize: '',
      highlight: false,
    })
  }
  return runs
}

/**
 * 转成 Markdown 时只保留可表达的强调标记。
 */
export function richToMarkdown(html, fallbackText = '') {
  const runs = html ? parseRich(html) : []
  if (!runs.length) return String(fallbackText || '')
  return runs
    .map((run) => {
      let text = run.text
      if (run.code) text = `\`${text}\``
      if (run.bold) text = `**${text}**`
      if (run.italic) text = `*${text}*`
      if (run.strike) text = `~~${text}~~`
      if (run.href) text = `[${text}](${run.href})`
      return text
    })
    .join('')
}
