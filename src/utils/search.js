// 只读模式的节点搜索：纯函数，遍历整棵树做不区分大小写的包含匹配。

/** 节点显示文字：优先标题，其次段落正文。 */
export function nodeDisplayText(node) {
  const title = String(node?.text ?? '').trim()
  if (title) return title
  const paragraphs = (node?.paragraphs || [])
    .map((item) => String(item?.text ?? '').trim())
    .filter(Boolean)
  return paragraphs.join(' ')
}

/** 参与搜索的正文：标题 + 所有段落 + 表格单元格。 */
export function nodeSearchText(node) {
  const parts = [String(node?.text ?? '')]
  for (const item of node?.paragraphs || []) parts.push(String(item?.text ?? ''))
  const table = node?.table
  if (table?.cells) {
    for (const row of table.cells) {
      for (const cell of row || []) parts.push(String(cell ?? ''))
    }
  }
  return parts.join('\n').toLowerCase()
}

/**
 * 匹配结果：{ id, text, path }。
 * path 是从根节点到父节点的层级路径，方便同名节点区分。
 */
export function collectNodeMatches(root, keyword, limit = 200) {
  const needle = String(keyword || '').trim().toLowerCase()
  if (!root || !needle) return []
  const results = []
  const walk = (node, trail) => {
    if (!node || results.length >= limit) return
    const text = nodeDisplayText(node)
    if (nodeSearchText(node).includes(needle)) {
      results.push({ id: node.id, text, path: trail.join(' › ') })
    }
    const next = text ? [...trail, text] : trail
    for (const child of node.children || []) walk(child, next)
  }
  walk(root, [])
  return results
}
