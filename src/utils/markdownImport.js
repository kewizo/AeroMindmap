import { createNode } from '../model/mindmap'
import { t } from '../i18n'

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/
const LIST_RE = /^(\s*)(?:[-*+]|\d+[.)])\s+(.+)$/
const FENCE_RE = /^\s*(```|~~~)/

function deepestHeading(stack, root) {
  let found = null
  let level = -1
  for (const [key, node] of stack) {
    if (key > level) {
      level = key
      found = node
    }
  }
  return found || root
}

export function parseMarkdown(text, fallbackTitle = '导入的导图') {
  if (!text || !text.trim()) throw new Error(t('文件内容为空'))

  let root = null
  let title = ''
  let meaningful = 0
  let inCode = false
  const headingStack = new Map()
  let listStack = []

  const lines = text.split(/\r?\n/)
  for (const line of lines) {
    if (FENCE_RE.test(line)) {
      inCode = !inCode
      continue
    }
    if (inCode) continue

    const heading = line.match(HEADING_RE)
    if (heading) {
      const level = heading[1].length
      const value = heading[2].trim()
      if (!value) continue
      if (level === 1 && !title) title = value
      const node = createNode(value)

      if (!root) {
        if (level === 1) {
          root = node
          headingStack.set(1, node)
          meaningful += 1
          continue
        }
        root = createNode(fallbackTitle)
        headingStack.set(0, root)
      }

      let parent = root
      if (node !== root) {
        for (let current = level - 1; current >= 1; current -= 1) {
          if (headingStack.has(current)) {
            parent = headingStack.get(current)
            break
          }
        }
        parent.children.push(node)
      }

      for (const key of [...headingStack.keys()]) {
        if (key >= level) headingStack.delete(key)
      }
      headingStack.set(level, node)
      listStack = []
      meaningful += 1
      continue
    }

    const list = line.match(LIST_RE)
    if (list) {
      if (!root) {
        root = createNode(fallbackTitle)
        headingStack.set(0, root)
      }
      const indent = Math.floor(list[1].replace(/\t/g, '  ').length / 2)
      while (listStack.length && listStack[listStack.length - 1].indent >= indent) {
        listStack.pop()
      }
      const parent = listStack.length
        ? listStack[listStack.length - 1].node
        : deepestHeading(headingStack, root)
      const node = createNode(list[2].trim())
      parent.children.push(node)
      listStack.push({ indent, node })
      meaningful += 1
    }
  }

  if (!root || !meaningful) throw new Error(t('未识别到标题或列表内容'))
  return { title: (title || fallbackTitle).trim(), root }
}
