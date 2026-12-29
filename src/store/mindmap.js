import { reactive, watch } from 'vue'
import { editorActions, editorState } from '../editor/bridge'
import {
  applyParagraphsToNode,
  cloneNode,
  countNodes,
  createDocument as makeDocument,
  createFolder as makeFolder,
  createNode,
  createSampleDoc,
  DEFAULT_DOC_SETTINGS,
  isValidAlign,
  normalizeBranchArrow,
  normalizeBranchLine,
  normalizeDocument,
  normalizeFolder,
  normalizeHighlightRanges,
  normalizeParagraphs,
  normalizeTable,
  paragraphsToRich,
  paragraphsToText,
  uid,
} from '../model/mindmap'
import {
  htmlHasFormatting,
  removeRichMedia,
  richToPlain,
  sanitizeRich,
  splitRichLines,
} from '../model/rich'
import {
  deleteDocument as dbDeleteDocument,
  deleteFolder as dbDeleteFolder,
  deleteVersion,
  deleteVersions,
  getSettings,
  getVersion,
  listDocuments,
  listFolders,
  listVersions,
  putDocument,
  putFolder,
  putSettings,
  putVersion,
} from './db'

export const THEMES = [
  {
    name: '靛蓝',
    primary: '#4C6FFF',
    primary2: '#6D8BFF',
    palette: ['#4C6FFF', '#6D8BFF', '#0E9681', '#E3A33C', '#5C9B83', '#D9694C'],
    nodeFill: '#FFFFFF',
    text: '#171A2B',
    border: 'rgba(23, 26, 43, 0.12)',
    canvas: '#F3F5FA',
  },
  {
    name: '青碧',
    primary: '#0EA5A4',
    primary2: '#22C55E',
    palette: ['#0EA5A4', '#22C55E', '#14B8A6', '#38BDF8', '#84CC16', '#06B6D4'],
    nodeFill: '#F5FCFB',
    text: '#2C4A46',
    border: '#DCEDEA',
    canvas: '#F4FAF9',
  },
  {
    name: '珊瑚',
    primary: '#FF6B6B',
    primary2: '#FF9F43',
    palette: ['#FF6B6B', '#FF9F43', '#F472B6', '#FB7185', '#FBBF24', '#F97316'],
    nodeFill: '#FFF9F6',
    text: '#5A3A34',
    border: '#F6E3DD',
    canvas: '#FFF8F5',
  },
  {
    name: '紫罗兰',
    primary: '#8B5CF6',
    primary2: '#6366F1',
    palette: ['#8B5CF6', '#6366F1', '#A855F7', '#EC4899', '#7C3AED', '#818CF8'],
    nodeFill: '#FAF7FF',
    text: '#41355C',
    border: '#E9E2F7',
    canvas: '#F8F6FF',
  },
  {
    name: '森林',
    primary: '#16A34A',
    primary2: '#0D9488',
    palette: ['#16A34A', '#0D9488', '#65A30D', '#059669', '#84CC16', '#14B8A6'],
    nodeFill: '#F6FCF7',
    text: '#2D4436',
    border: '#DFEEE4',
    canvas: '#F5FAF6',
  },
  {
    name: '石墨',
    primary: '#475569',
    primary2: '#1E293B',
    palette: ['#475569', '#64748B', '#0EA5E9', '#94A3B8', '#334155', '#38BDF8'],
    nodeFill: '#F8FAFC',
    text: '#334155',
    border: '#E2E8F0',
    canvas: '#F6F8FB',
  },
]

export const DEFAULT_SETTINGS = {
  appearance: 'system',
  theme: '靛蓝',
  homeView: 'grid',
  language: 'system',
  // 导图长行按画布宽度自动换行；文件列表默认按最近编辑倒序。
  wrapLines: true,
  sortBy: 'updated',
  sortDir: 'desc',
}

export const state = reactive({
  view: 'home',
  docs: [],
  folders: [],
  folderId: null,
  doc: null,
  editorMode: 'map',
  readOnly: false,
  selectedId: null,
  editingId: null,
  // 单据图片选中态：{ nodeId, index }，index 为该节点 images 里的下标，-1 表示未选中
  imageFocus: { nodeId: null, index: -1 },
  history: [],
  future: [],
  savedAt: null,
  ready: false,
})

export const settings = reactive({ ...DEFAULT_SETTINGS })

export const clipboard = reactive({ node: null })

/* 编辑态最近一次的文字选区（字符偏移），供工具栏高亮使用 */
export const editorSelection = reactive({ id: null, start: 0, end: 0 })
// 撤销/重做后需要重新聚焦的节点（供画布居中显示）。
export const historyFocus = reactive({ id: null, tick: 0 })
// 大纲/画布共用的单元格编辑态：对齐等操作需要按当前单元格生效。
export const cellSelection = reactive({ id: null, row: -1, col: -1 })
// 最近一次落定的表格单元格：提交编辑后仍保留，供工具面板定位“当前行/当前列”。
export const tableFocus = reactive({ id: null, row: 0, col: 0 })

export const docClipboard = reactive({ doc: null })

const LEGACY_DOC_KEY = 'aeromindmap.doc.v1'
const LEGACY_SETTINGS_KEY = 'aeromindmap.settings.v1'

let initialized = false
let storageReady = true
let saveTimer = null
let settingsTimer = null

function readLegacy(key) {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    localStorage.removeItem(key)
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function snapshotDoc(doc) {
  return JSON.parse(JSON.stringify(doc))
}

function migrateLegacyDoc() {
  const data = readLegacy(LEGACY_DOC_KEY)
  if (!data || !data.root || !Array.isArray(data.root.children)) return null
  return {
    id: data.id || uid('doc'),
    title: data.title || '我的导图',
    updatedAt: data.updatedAt || Date.now(),
    root: data.root,
  }
}

export async function initStore() {
  if (initialized) return
  initialized = true

  const legacySettings = readLegacy(LEGACY_SETTINGS_KEY) || {}
  let storedSettings = {}
  try {
    storedSettings = await getSettings()
  } catch {
    storedSettings = {}
  }
  const saved = { ...legacySettings, ...storedSettings }
  Object.assign(settings, DEFAULT_SETTINGS, {
    appearance: saved.appearance || DEFAULT_SETTINGS.appearance,
    theme: saved.theme || DEFAULT_SETTINGS.theme,
    homeView: saved.homeView || DEFAULT_SETTINGS.homeView,
    language: saved.language || DEFAULT_SETTINGS.language,
    wrapLines: saved.wrapLines !== false,
    sortBy: saved.sortBy === 'name' ? 'name' : 'updated',
    sortDir: saved.sortDir === 'asc' ? 'asc' : 'desc',
  })

  const legacyDocSettings = {}
  for (const key of Object.keys(DEFAULT_DOC_SETTINGS)) {
    if (saved[key] !== undefined) legacyDocSettings[key] = saved[key]
  }

  const prepareDoc = (doc) => {
    const needsLegacy = !doc.settings
    const normalized = normalizeDocument(doc)
    if (needsLegacy) Object.assign(normalized.settings, legacyDocSettings)
    return normalized
  }

  try {
    const [docs, folders] = await Promise.all([listDocuments(), listFolders()])
    let docList = docs
    if (!docList.length) {
      docList = [prepareDoc(migrateLegacyDoc() || createSampleDoc())]
      await putDocument(snapshotDoc(docList[0]))
    } else {
      const pending = []
      docList = docList.map((doc) => {
        const needsWrite =
          !doc.settings ||
          Object.keys(DEFAULT_DOC_SETTINGS).some((key) => doc.settings[key] === undefined)
        const normalized = prepareDoc(doc)
        if (needsWrite) pending.push(normalized)
        return normalized
      })
      if (pending.length) {
        await Promise.all(pending.map((doc) => putDocument(snapshotDoc(doc))))
      }
    }
    state.docs = docList
    state.folders = folders.map((folder) => normalizeFolder(folder))
    try {
      await putSettings({ ...settings })
    } catch {
      /* ignore */
    }
  } catch (error) {
    console.warn('本地数据库不可用，使用内存数据', error)
    storageReady = false
    state.docs = [prepareDoc(migrateLegacyDoc() || createSampleDoc())]
    state.folders = []
  }
  state.ready = true
}

export function findNode(id, node = state.doc?.root, parent = null) {
  if (!node || !id) return null
  if (node.id === id) return { node, parent }
  for (const child of node.children || []) {
    const hit = findNode(id, child, node)
    if (hit) return hit
  }
  return null
}

export function getSelected() {
  return findNode(state.selectedId)?.node || null
}

export function select(id) {
  state.selectedId = id
  state.editingId = null
  clearImageSelection()
}

// 退出编辑同样清掉单张图片的选中态（同步清理，避免多渲染一帧残留高亮）。
watch(
  () => state.editingId,
  (value) => {
    if (!value) clearImageSelection()
  },
  { flush: 'sync' }
)

function snapshot() {
  return JSON.stringify(state.doc)
}

// 历史记录统一为 { snapshot, focusId }：focusId 是这次改动所在的节点，
// 撤销/重做后据此选中并居中，避免操作发生在屏幕外或跨节点时定位到错误节点。
function pushHistorySnapshot(base, focusId = state.selectedId) {
  if (!base) return
  state.history.push({ snapshot: base, focusId: focusId || null })
  if (state.history.length > 80) state.history.shift()
  state.future.length = 0
}

function touch() {
  if (state.doc) state.doc.updatedAt = Date.now()
}

function commit(mutate, focusId = state.selectedId) {
  // 只读模式（打开已有文档的默认状态）下禁止一切结构性/内容修改。
  if (!state.doc || state.readOnly) return
  // 步进会话（长按 +/-）期间不逐次落历史，结束时由 endStepBatch 补一条。
  if (!stepBatchBase) pushHistorySnapshot(snapshot(), focusId)
  mutate()
  touch()
}

export function pushHistory(focusId = state.selectedId) {
  if (!state.doc || state.readOnly) return
  pushHistorySnapshot(snapshot(), focusId)
}

/** 拖拽等“先实时写入、结束时才落历史”的场景：用拖拽前快照补一条撤销记录。 */
export function recordHistory(baseSnapshot, focusId = state.selectedId) {
  if (!state.doc || state.readOnly) return
  pushHistorySnapshot(baseSnapshot || snapshot(), focusId)
}

// 长按步进会话：按住期间的所有修改共用一份起始快照，松手时只补一条撤销记录。
let stepBatchBase = null
let stepBatchFocus = null

export function beginStepBatch() {
  if (stepBatchBase || !state.doc) return
  stepBatchBase = snapshot()
  stepBatchFocus = state.selectedId
}

export function endStepBatch() {
  const base = stepBatchBase
  const focus = stepBatchFocus
  stepBatchBase = null
  stepBatchFocus = null
  if (!base || !state.doc) return
  // 一路按到边界、内容没变时不产生空记录。
  if (snapshot() === base) return
  pushHistorySnapshot(base, focus)
}

function ensureSelection() {
  if (!findNode(state.selectedId)) {
    state.selectedId = state.doc?.root?.id || null
  }
}

function replaceDoc(next) {
  if (!next) return
  const index = state.docs.findIndex((item) => item.id === next.id)
  if (index >= 0) state.docs[index] = next
  state.doc = next
}

function scheduleSave() {
  if (!state.doc) return
  clearTimeout(saveTimer)
  saveTimer = setTimeout(persistNow, 400)
}

async function persistNow() {
  clearTimeout(saveTimer)
  const doc = state.doc
  if (!doc) return
  doc.updatedAt = Date.now()
  const index = state.docs.findIndex((item) => item.id === doc.id)
  if (index >= 0) state.docs[index] = doc
  try {
    await putDocument(snapshotDoc(doc))
    state.savedAt = Date.now()
  } catch {
    /* 保存失败时保持内存数据 */
  }
}

watch(
  () =>
    state.doc
      ? `${state.doc.title}|${state.doc.mode}|${state.doc.folderId}|${JSON.stringify(
          state.doc.settings
        )}|${JSON.stringify(state.doc.relations || [])}|${JSON.stringify(state.doc.root)}`
      : '',
  () => scheduleSave(),
  { flush: 'post' }
)

watch(
  settings,
  () => {
    clearTimeout(settingsTimer)
    settingsTimer = setTimeout(() => {
      putSettings({ ...settings }).catch(() => {})
    }, 300)
  },
  { deep: true }
)

/* ------------------------------ 文件夹 ------------------------------ */

export function folderPath(id = state.folderId) {
  const chain = []
  let current = state.folders.find((item) => item.id === id)
  const guard = new Set()
  while (current && !guard.has(current.id)) {
    guard.add(current.id)
    chain.unshift(current)
    current = state.folders.find((item) => item.id === current.parentId)
  }
  return chain
}

export function openFolder(id) {
  state.folderId = id || null
}

export async function createNewFolder(title = '新建文件夹', parentId = state.folderId) {
  const folder = normalizeFolder(makeFolder(String(title || '').trim() || '新建文件夹', parentId || null))
  state.folders.push(folder)
  try {
    await putFolder(snapshotDoc(folder))
  } catch {
    /* ignore */
  }
  return folder
}

export async function renameFolder(id, title) {
  const folder = state.folders.find((item) => item.id === id)
  if (!folder) return
  folder.title = String(title || '').trim().slice(0, 40) || '新建文件夹'
  folder.updatedAt = Date.now()
  try {
    await putFolder(snapshotDoc(folder))
  } catch {
    /* ignore */
  }
}

export async function removeFolder(id) {
  const folder = state.folders.find((item) => item.id === id)
  if (!folder) return
  const ids = new Set([id])
  let changed = true
  while (changed) {
    changed = false
    for (const item of state.folders) {
      if (item.parentId && ids.has(item.parentId) && !ids.has(item.id)) {
        ids.add(item.id)
        changed = true
      }
    }
  }

  const docIds = state.docs.filter((doc) => ids.has(doc.folderId)).map((doc) => doc.id)
  if (storageReady) {
    await Promise.all([
      ...[...ids].map((folderId) => dbDeleteFolder(folderId)),
      ...docIds.map((docId) => dbDeleteDocument(docId)),
      ...docIds.map((docId) => deleteVersions(docId)),
    ])
  }

  state.folders = state.folders.filter((item) => !ids.has(item.id))
  state.docs = state.docs.filter((doc) => !ids.has(doc.folderId))

  if (folder.parentId && ids.has(state.folderId)) state.folderId = folder.parentId
  else if (ids.has(state.folderId)) state.folderId = null

  if (state.doc && docIds.includes(state.doc.id)) {
    state.doc = null
    state.selectedId = null
    state.editingId = null
    state.history.length = 0
    state.future.length = 0
    state.view = 'home'
  }
}

export function folderItems(folderId = state.folderId) {
  const folders = state.folders
    .filter((item) => (item.parentId || null) === (folderId || null))
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
  const docs = state.docs
    .filter((doc) => (doc.folderId || null) === (folderId || null))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  return { folders, docs }
}

/* ------------------------------ 文档 ------------------------------ */

function versionSignature(doc) {
  const copy = snapshotDoc(doc)
  delete copy.updatedAt
  delete copy.savedAt
  return JSON.stringify(copy)
}

async function cacheVersionSnapshot(snapshot) {
  try {
    const versions = await listVersions(snapshot.id)
    const signature = versionSignature(snapshot)
    if (versions[0]?.snapshot && versionSignature(versions[0].snapshot) === signature) return
    await putVersion({
      id: uid('ver'),
      docId: snapshot.id,
      createdAt: Date.now(),
      title: snapshot.title || '未命名导图',
      nodeCount: countNodes(snapshot.root),
      snapshot,
    })
    const next = await listVersions(snapshot.id)
    await Promise.all(next.slice(3).map((version) => deleteVersion(version.id)))
  } catch {
    /* 历史版本属于缓存，写入失败不影响文档打开 */
  }
}

let versionQueue = Promise.resolve()

function scheduleVersionCache(doc) {
  const snapshot = snapshotDoc(doc)
  versionQueue = versionQueue.then(() => cacheVersionSnapshot(snapshot)).catch(() => {})
}

export async function getDocumentVersions(docId = state.doc?.id) {
  if (!docId) return []
  const versions = await listVersions(docId)
  return versions.map(({ snapshot, ...meta }) => meta)
}

export async function restoreDocumentVersion(versionId) {
  const version = await getVersion(versionId)
  if (!version?.snapshot || !state.doc || version.docId !== state.doc.id) return null
  const current = state.doc
  const restored = normalizeDocument(snapshotDoc(version.snapshot))
  restored.id = current.id
  restored.folderId = current.folderId
  restored.updatedAt = Date.now()
  replaceDoc(restored)
  state.editorMode = restored.mode === 'outline' ? 'outline' : 'map'
  state.selectedId = restored.root.id
  state.editingId = null
  state.history.length = 0
  state.future.length = 0
  try {
    await putDocument(snapshotDoc(restored))
  } catch {
    /* 内存已恢复，写入失败时等待下一次自动保存 */
  }
  return restored
}

export function openDocument(id, options = {}) {
  const doc = state.docs.find((item) => item.id === id)
  if (!doc) return
  // 打开前把当前内容留作历史版本；最多保留最近 3 个。
  scheduleVersionCache(doc)
  state.doc = doc
  // 打开已有文档默认只读；新建文档由 createNewDocument 显式传入可编辑。
  state.readOnly = options.readOnly !== undefined ? !!options.readOnly : true
  state.editorMode = doc.mode === 'outline' ? 'outline' : 'map'
  state.selectedId = doc.root.id
  state.editingId = null
  state.history.length = 0
  state.future.length = 0
  state.view = 'editor'
}

/**
 * 只把文档装载进编辑数据、不切换视图：文件列表里直接导出时使用，
 * 避免为了导出而先打开导图页。真正的打开仍走 openDocument。
 */
export function loadDocumentForExport(id) {
  const doc = state.docs.find((item) => item.id === id)
  if (!doc) return false
  state.doc = doc
  return true
}

export function goHome() {
  persistNow()
  state.view = 'home'
  state.editingId = null
}

export function setEditorMode(mode) {
  if (!state.doc) return
  const next = mode === 'outline' ? 'outline' : 'map'
  state.editorMode = next
  state.doc.mode = next
  state.editingId = null
  touch()
}

export async function createNewDocument(title = '未命名导图', options = {}) {
  const mode = options.mode === 'outline' ? 'outline' : 'map'
  const folderId = options.folderId !== undefined ? options.folderId : state.folderId
  const root = options.root || createNode('中心主题')
  const doc = normalizeDocument(makeDocument(title, root, mode, folderId || null))
  if (options.settings) Object.assign(doc.settings, options.settings)
  state.docs.unshift(doc)
  try {
    await putDocument(snapshotDoc(doc))
  } catch {
    /* ignore */
  }
  // 新建文档默认直接进入编辑；批量导入可显式保持留在文件列表。
  if (options.open !== false) openDocument(doc.id, { readOnly: false })
  return doc
}

export async function renameDocument(id, title) {
  const doc = state.docs.find((item) => item.id === id)
  if (!doc) return
  doc.title = String(title || '').trim().slice(0, 40) || '未命名导图'
  doc.updatedAt = Date.now()
  try {
    await putDocument(snapshotDoc(doc))
  } catch {
    /* ignore */
  }
}

/** 深拷贝文档内容：重建节点 id，并同步重映射关联线，图片/表格随节点一起复制。 */
function cloneDocContent(source) {
  const root = cloneNode(source.root)
  const idMap = new Map()
  const walk = (from, to) => {
    idMap.set(from.id, to.id)
    ;(from.children || []).forEach((child, index) => {
      if (to.children?.[index]) walk(child, to.children[index])
    })
  }
  walk(source.root, root)
  const relations = (source.relations || [])
    .map((relation) => ({
      id: uid('rel'),
      from: idMap.get(relation.from),
      to: idMap.get(relation.to),
    }))
    .filter((relation) => relation.from && relation.to)
  return { root, relations }
}

export async function duplicateDocument(id) {
  const source = state.docs.find((item) => item.id === id)
  if (!source) return null
  const { root, relations } = cloneDocContent(source)
  const copy = normalizeDocument({
    id: uid('doc'),
    title: `${source.title || '未命名导图'} 副本`,
    mode: source.mode,
    folderId: source.folderId || null,
    updatedAt: Date.now(),
    settings: { ...source.settings },
    relations,
    root,
  })
  state.docs.unshift(copy)
  try {
    await putDocument(snapshotDoc(copy))
  } catch {
    /* ignore */
  }
  return copy
}

/** 文件夹自身及其全部子文件夹 id，用于移动成环校验与选择器禁用。 */
export function folderDescendantIds(id) {
  const ids = new Set()
  if (!id) return ids
  const stack = [id]
  while (stack.length) {
    const current = stack.pop()
    if (!current || ids.has(current)) continue
    ids.add(current)
    for (const folder of state.folders) {
      if (folder.parentId === current) stack.push(folder.id)
    }
  }
  return ids
}

export async function moveFolder(id, parentId) {
  const folder = state.folders.find((item) => item.id === id)
  if (!folder) return false
  const target = parentId || null
  if (target) {
    if (!state.folders.some((item) => item.id === target)) return false
    // 不能移动到自身或自身的子目录，否则目录树成环。
    if (folderDescendantIds(id).has(target)) return false
  }
  if ((folder.parentId || null) === target) return true
  folder.parentId = target
  folder.updatedAt = Date.now()
  try {
    await putFolder(snapshotDoc(folder))
  } catch {
    /* ignore */
  }
  return true
}

/** 批量移动（文件可混合文件夹）；先整体校验，任一目标非法则不执行。 */
export async function moveItems(items, folderId) {
  const list = (Array.isArray(items) ? items : []).filter(Boolean)
  if (!list.length) return { moved: 0, failed: 0 }
  const target = folderId || null
  if (target && !state.folders.some((folder) => folder.id === target)) {
    return { moved: 0, failed: list.length }
  }
  for (const item of list) {
    if (item.kind !== 'folder') continue
    if (!state.folders.some((folder) => folder.id === item.id)) {
      return { moved: 0, failed: list.length }
    }
    if (target && folderDescendantIds(item.id).has(target)) {
      return { moved: 0, failed: list.length }
    }
  }
  let moved = 0
  for (const item of list) {
    if (item.kind === 'folder') {
      if (await moveFolder(item.id, target)) moved += 1
    } else {
      const doc = state.docs.find((entry) => entry.id === item.id)
      if (!doc) continue
      doc.folderId = target
      doc.updatedAt = Date.now()
      try {
        await putDocument(snapshotDoc(doc))
      } catch {
        /* ignore */
      }
      moved += 1
    }
  }
  return { moved, failed: list.length - moved }
}

/** 复制文件夹及其子目录、内部文档（图片等附件随 JSON 一起深拷贝）。 */
export async function duplicateFolder(id) {
  const source = state.folders.find((item) => item.id === id)
  if (!source) return null
  const foldersToAdd = []
  const docsToAdd = []

  const copyFolder = (folder, parentId, isRoot) => {
    const copy = normalizeFolder({
      id: uid('fld'),
      title: isRoot ? `${folder.title || '新建文件夹'} 副本` : folder.title,
      parentId: parentId || null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
    foldersToAdd.push(copy)
    for (const child of state.folders.filter((item) => item.parentId === folder.id)) {
      copyFolder(child, copy.id, false)
    }
    for (const doc of state.docs.filter((item) => item.folderId === folder.id)) {
      const { root, relations } = cloneDocContent(doc)
      docsToAdd.push(
        normalizeDocument({
          id: uid('doc'),
          title: doc.title || '未命名导图',
          mode: doc.mode,
          folderId: copy.id,
          updatedAt: Date.now(),
          settings: { ...doc.settings },
          relations,
          root,
        })
      )
    }
  }

  copyFolder(source, source.parentId || null, true)
  state.folders.push(...foldersToAdd)
  state.docs.unshift(...docsToAdd)
  try {
    await Promise.all([
      ...foldersToAdd.map((folder) => putFolder(snapshotDoc(folder))),
      ...docsToAdd.map((doc) => putDocument(snapshotDoc(doc))),
    ])
  } catch {
    /* ignore */
  }
  return foldersToAdd[0] || null
}

export function copyDocumentClipboard(id) {
  const doc = state.docs.find((item) => item.id === id)
  if (!doc) return false
  docClipboard.doc = JSON.parse(JSON.stringify(doc))
  return true
}

export async function pasteDocument(folderId = state.folderId) {
  if (!docClipboard.doc) return null
  const source = docClipboard.doc
  const copy = normalizeDocument({
    id: uid('doc'),
    title: `${source.title || '未命名导图'} 副本`,
    mode: source.mode === 'outline' ? 'outline' : 'map',
    folderId: folderId || null,
    updatedAt: Date.now(),
    settings: { ...source.settings },
    root: cloneNode(source.root),
  })
  state.docs.unshift(copy)
  try {
    await putDocument(snapshotDoc(copy))
  } catch {
    /* ignore */
  }
  return copy
}

export async function moveDocument(id, folderId) {
  const doc = state.docs.find((item) => item.id === id)
  if (!doc) return
  doc.folderId = folderId || null
  doc.updatedAt = Date.now()
  try {
    await putDocument(snapshotDoc(doc))
  } catch {
    /* ignore */
  }
}

export async function removeDocument(id) {
  if (storageReady) await dbDeleteDocument(id)
  try {
    await deleteVersions(id)
  } catch {
    /* 历史版本清理失败不影响删除文档 */
  }
  state.docs = state.docs.filter((item) => item.id !== id)
  if (state.doc?.id === id) {
    state.doc = null
    state.selectedId = null
    state.editingId = null
    state.history.length = 0
    state.future.length = 0
    state.view = 'home'
  }
}

export function documentNodeCount(doc) {
  return countNodes(doc?.root)
}

/* ------------------------------ 节点操作 ------------------------------ */

// 新建节点首次进入编辑时的一次性标记：只用于清空“新主题”占位，不影响已有内容。
let freshEditId = null

export function markFreshEdit(id) {
  freshEditId = id || null
}

export function consumeFreshEdit(id) {
  if (!id || freshEditId !== id) return false
  freshEditId = null
  return true
}

export function addChild(parentId = state.selectedId, startEditing = true) {
  const hit = findNode(parentId)
  const parent = hit?.node || state.doc?.root
  if (!parent) return null
  const node = createNode('')
  commit(() => {
    parent.children.push(node)
    parent.collapsed = false
  }, node.id)
  state.selectedId = node.id
  state.editingId = startEditing ? node.id : null
  if (startEditing) markFreshEdit(node.id)
  return node.id
}

export function addSibling(id = state.selectedId, startEditing = true) {
  const hit = findNode(id)
  if (!hit || !hit.parent) return null
  const node = createNode('')
  const siblings = hit.parent.children
  const index = siblings.indexOf(hit.node)
  commit(() => {
    siblings.splice(index + 1, 0, node)
  }, node.id)
  state.selectedId = node.id
  state.editingId = startEditing ? node.id : null
  if (startEditing) markFreshEdit(node.id)
  return node.id
}

function subtreeContains(node, id) {
  if (!node) return false
  if (node.id === id) return true
  return (node.children || []).some((child) => subtreeContains(child, id))
}

export function moveNode(id, targetId) {
  const hit = findNode(id)
  const targetHit = findNode(targetId)
  if (!hit || !hit.parent || !targetHit) return false
  if (id === targetId || subtreeContains(hit.node, targetId)) return false
  const parent = hit.parent
  const index = parent.children.indexOf(hit.node)
  commit(() => {
    if (index >= 0) parent.children.splice(index, 1)
    targetHit.node.children.push(hit.node)
    targetHit.node.collapsed = false
  }, id)
  state.selectedId = id
  state.editingId = null
  return true
}

/** 拖动提交：把 id 移到 parentId 的第 index 个位置，改父级与排序一次完成。 */
export function moveNodeTo(id, parentId, index, options = {}) {
  const hit = findNode(id)
  const targetHit = findNode(parentId)
  if (!hit || !hit.parent || !targetHit) return false
  if (id === parentId || subtreeContains(hit.node, parentId)) return false
  const oldParent = hit.parent
  const oldIndex = oldParent.children.indexOf(hit.node)
  let insertIndex = Math.max(0, Math.min(targetHit.node.children.length, Number(index) || 0))
  if (oldParent === targetHit.node) {
    if (oldIndex < insertIndex) insertIndex -= 1
    if (insertIndex === oldIndex) return false
  }
  // 编辑期间拖动节点：只改结构，不结束编辑、不单独记历史（并入这次编辑的记录）。
  if (options.keepEditing === true && state.editingId) {
    if (oldIndex >= 0) oldParent.children.splice(oldIndex, 1)
    targetHit.node.children.splice(insertIndex, 0, hit.node)
    targetHit.node.collapsed = false
    touch()
    return true
  }
  commit(() => {
    if (oldIndex >= 0) oldParent.children.splice(oldIndex, 1)
    targetHit.node.children.splice(insertIndex, 0, hit.node)
    targetHit.node.collapsed = false
  }, id)
  state.selectedId = id
  state.editingId = null
  return true
}

export function reorderSibling(id, targetId) {
  const hit = findNode(id)
  const targetHit = findNode(targetId)
  if (!hit || !hit.parent || !targetHit) return false
  if (hit.parent !== targetHit.parent || id === targetId) return false
  const parent = hit.parent
  const from = parent.children.indexOf(hit.node)
  const to = parent.children.indexOf(targetHit.node)
  if (from < 0 || to < 0 || from === to) return false
  commit(() => {
    parent.children.splice(from, 1)
    parent.children.splice(to, 0, hit.node)
  }, id)
  state.selectedId = id
  state.editingId = null
  return true
}

export function removeNode(id = state.selectedId) {
  const hit = findNode(id)
  if (!hit || !hit.parent) return
  const parent = hit.parent
  const index = parent.children.indexOf(hit.node)
  const removed = new Set()
  const collect = (node) => {
    removed.add(node.id)
    for (const child of node.children || []) collect(child)
  }
  collect(hit.node)
  commit(() => {
    parent.children.splice(index, 1)
    if (state.doc?.relations) {
      state.doc.relations = state.doc.relations.filter(
        (relation) => !removed.has(relation.from) && !removed.has(relation.to)
      )
    }
  }, parent.id)
  state.selectedId = parent.id
  state.editingId = null
}

function paragraphFallback(node) {
  // 默认左对齐：没有显式对齐标记的段落都以左对齐排版。
  return isValidAlign(node?.style?.align) ? node.style.align : 'left'
}

/** 用段落文本/HTML 重建段落数组，按下标保留原有段落对齐。 */
function buildParagraphList(node, plainLines, htmlLines = []) {
  const old = Array.isArray(node.paragraphs) ? node.paragraphs : []
  const fallback = paragraphFallback(node)
  return plainLines.map((text, index) => ({
    text: String(text ?? ''),
    align: isValidAlign(old[index]?.align) ? old[index].align : fallback,
    alignExplicit: old[index]?.alignExplicit === true,
    html: htmlLines[index] || '',
  }))
}

function writeParagraphs(node, list) {
  applyParagraphsToNode(node, list, paragraphFallback(node))
}

/** 编辑器 payload 不带显式对齐标记，按下标继承已有标记，避免改文字后大纲对齐被重置。 */
function keepParagraphFlags(node, list) {
  const old = Array.isArray(node?.paragraphs) ? node.paragraphs : []
  return list.map((item, index) => ({
    ...item,
    alignExplicit: item.alignExplicit === true || old[index]?.alignExplicit === true,
  }))
}

/** 段落逐项比较：对齐也是段落数据的一部分，不能只看 text / rich。 */
function paragraphsEqual(a, b) {
  const left = Array.isArray(a) ? a : []
  const right = Array.isArray(b) ? b : []
  if (left.length !== right.length) return false
  return left.every((item, index) => {
    const other = right[index] || {}
    return (
      String(item?.text ?? '') === String(other?.text ?? '') &&
      String(item?.align ?? '') === String(other?.align ?? '') &&
      (item?.alignExplicit === true) === (other?.alignExplicit === true) &&
      String(item?.html ?? '') === String(other?.html ?? '')
    )
  })
}

export function setText(id, text) {
  const hit = findNode(id)
  if (!hit) {
    state.editingId = null
    return
  }
  const raw = String(text ?? '')
  const empty = !raw.trim()
  // 只有完全空字符串才回退占位；纯空格是用户输入，原样保存。
  const value = raw === '' ? '未命名主题' : raw
  const dropMedia = empty && !!(hit.node.image || hit.node.table)
  const list = buildParagraphList(hit.node, value.split('\n'))
  const nextText = paragraphsToText(list)
  const nextRich = paragraphsToRich(list)
  if (hit.node.text !== nextText || hit.node.rich !== nextRich || dropMedia) {
    commit(() => {
      writeParagraphs(hit.node, list)
      if (dropMedia) {
        hit.node.image = null
        hit.node.table = null
      }
    }, id)
  }
  state.editingId = null
}

export function setRich(id, html) {
  const hit = findNode(id)
  if (!hit) {
    state.editingId = null
    return
  }
  const clean = sanitizeRich(html)
  const htmlLines = clean ? splitRichLines(clean) : ['']
  let plainLines = htmlLines.map((line) => richToPlain(line))
  let plain = plainLines.join('\n').replace(/[\r\n]+$/, '')
  const hasMedia = !!(hit.node.image || hit.node.table)
  // 有媒体时允许文字为空，清空文字不应顺带删除媒体；纯空格内容保持原样。
  if (!plain) {
    plain = hasMedia ? '' : '未命名主题'
    plainLines = [plain]
  }
  const richLines = htmlLines.map((line) => (htmlHasFormatting(line) ? line : ''))
  const list = buildParagraphList(hit.node, plainLines, richLines)
  const nextText = paragraphsToText(list)
  const nextRich = paragraphsToRich(list)
  if (hit.node.text !== nextText || hit.node.rich !== nextRich) {
    commit(() => writeParagraphs(hit.node, list), id)
  }
  state.editingId = null
}

/** 提交段落数组（编辑浮层使用），text/rich 会同步派生。 */
export function setNodeParagraphs(id, paragraphs) {
  const hit = findNode(id)
  if (!hit) return
  const list = keepParagraphFlags(hit.node, normalizeParagraphs(paragraphs, paragraphFallback(hit.node)))
  const nextText = paragraphsToText(list)
  const nextRich = paragraphsToRich(list)
  if (hit.node.text === nextText && hit.node.rich === nextRich) {
    state.editingId = null
    return
  }
  commit(() => writeParagraphs(hit.node, list), id)
  state.editingId = null
}

/** 编辑过程中的段落实时同步，不产生撤销记录。 */
export function setNodeParagraphsLive(id, paragraphs) {
  if (state.readOnly) return
  const hit = findNode(id)
  if (!hit) return
  const list = keepParagraphFlags(hit.node, normalizeParagraphs(paragraphs, paragraphFallback(hit.node)))
  if (paragraphsEqual(hit.node.paragraphs, list)) return
  writeParagraphs(hit.node, list)
  touch()
}

/** 编辑器实时同步：段落 + 荧光范围 + 表格一起写入，不产生历史记录。 */
export function setNodeEditorLive(id, paragraphs, highlightRanges, table) {
  if (state.readOnly) return
  const hit = findNode(id)
  if (!hit) return
  const list = keepParagraphFlags(hit.node, normalizeParagraphs(paragraphs, paragraphFallback(hit.node)))
  const nextText = paragraphsToText(list)
  const nextRanges = normalizeHighlightRanges(highlightRanges, nextText.length)
  const prevRanges = normalizeHighlightRanges(hit.node.style?.highlightRanges, nextText.length)
  const nextTable = table === undefined ? hit.node.table : normalizeTable(table)
  // 段落（含对齐与行内标记）、荧光范围、表格任一变化都要写回。
  const paragraphsChanged = !paragraphsEqual(hit.node.paragraphs, list)
  const rangesChanged = JSON.stringify(prevRanges) !== JSON.stringify(nextRanges)
  const tableChanged =
    JSON.stringify(nextTable || null) !== JSON.stringify(hit.node.table || null)
  if (!paragraphsChanged && !rangesChanged && !tableChanged) return
  if (paragraphsChanged) writeParagraphs(hit.node, list)
  if (rangesChanged) hit.node.style = { ...hit.node.style, highlightRanges: nextRanges }
  if (tableChanged) hit.node.table = nextTable || null
  touch()
}

/** 编辑期间的节点级样式实时预览，不产生历史记录。 */
export function setNodeStyleLive(id, patch) {
  if (state.readOnly) return
  const hit = findNode(id)
  if (!hit || !patch) return
  hit.node.style = { ...hit.node.style, ...patch }
  touch()
}

// 历史比较签名：忽略 updatedAt（每次写入都会刷新），只比较文档真实内容。
function historySignature(raw) {
  if (!raw) return ''
  try {
    const data = JSON.parse(raw)
    data.updatedAt = 0
    return JSON.stringify(data)
  } catch {
    return String(raw)
  }
}

/** 提交编辑器内容：一次提交同时写入段落、荧光范围、表格与待提交样式，只产生一条撤销记录。 */
export function commitNodeEditorContent(
  id,
  paragraphs,
  highlightRanges,
  table,
  stylePatch = null,
  baseSnapshot = ''
) {
  const hit = findNode(id)
  if (!hit) {
    if (state.editingId === id) state.editingId = null
    return
  }
  const list = keepParagraphFlags(hit.node, normalizeParagraphs(paragraphs, paragraphFallback(hit.node)))
  const nextText = paragraphsToText(list)
  const nextRanges = normalizeHighlightRanges(highlightRanges, nextText.length)
  const nextTable = table === undefined ? hit.node.table : normalizeTable(table)
  // 编辑期间内容已实时写入 state.doc；这里再按“提交的最终内容”兜底比较一次，
  // 确保对齐等只改段落属性、不改 text/rich 的修改也一定写回。
  const payloadChanged =
    !paragraphsEqual(hit.node.paragraphs, list) ||
    JSON.stringify(normalizeHighlightRanges(hit.node.style?.highlightRanges, nextText.length)) !==
      JSON.stringify(nextRanges) ||
    JSON.stringify(nextTable || null) !== JSON.stringify(hit.node.table || null)
  const baseChanged = baseSnapshot
    ? historySignature(baseSnapshot) !== historySignature(snapshot())
    : true
  if (!payloadChanged && !baseChanged) {
    if (state.editingId === id) state.editingId = null
    return
  }
  writeParagraphs(hit.node, list)
  hit.node.table = nextTable || null
  hit.node.style = {
    ...hit.node.style,
    highlightRanges: nextRanges,
    ...(stylePatch || {}),
  }
  // 文字、格式、表格单元格内容、行高改动全部合并进同一条文件级撤销记录。
  if (baseChanged && baseSnapshot) pushHistorySnapshot(baseSnapshot, id)
  touch()
  if (state.editingId === id) state.editingId = null
}

/** 取消编辑：整体回滚到进入编辑前的快照，不留历史记录。 */
export function cancelNodeEditorEdit(baseSnapshot) {
  if (!baseSnapshot) {
    state.editingId = null
    return
  }
  const next = JSON.parse(baseSnapshot)
  const index = state.docs.findIndex((item) => item.id === next.id)
  if (index >= 0) state.docs[index] = next
  state.doc = next
  state.editingId = null
  if (!findNode(state.selectedId)) state.selectedId = next.root?.id || null
  touch()
}

/** 丢弃刚创建、从未输入内容的空节点，不留下撤销噪音。 */
export function discardEmptyNode(id, options = {}) {
  const hit = findNode(id)
  if (!hit?.parent) return
  const index = hit.parent.children.findIndex((item) => item.id === id)
  if (index >= 0) hit.parent.children.splice(index, 1)
  if (Array.isArray(state.doc?.relations)) {
    state.doc.relations = state.doc.relations.filter(
      (relation) => relation.from !== id && relation.to !== id
    )
  }
  // 切换节点时静默丢弃：不抢占新节点的选中态与编辑态。
  if (!options.keepSelection) {
    state.editingId = null
    state.selectedId = hit.parent.id
  }
  state.history.pop()
  state.future.length = 0
  touch()
}

export function insertNodeLineBreak(id = state.selectedId) {
  const hit = findNode(id)
  if (!hit) return
  commit(() => {
    const fallback = paragraphFallback(hit.node)
    const list = normalizeParagraphs(hit.node.paragraphs, fallback)
    const align = isValidAlign(list[list.length - 1]?.align)
      ? list[list.length - 1].align
      : fallback
    list.push({ text: '', align, html: '' })
    writeParagraphs(hit.node, list)
  }, id)
}

export function setNodeTextLive(id, text) {
  if (state.readOnly) return
  const hit = findNode(id)
  if (!hit) return
  const value = String(text ?? '')
  const dropMedia = !value.trim() && !!(hit.node.image || hit.node.table)
  const list = buildParagraphList(hit.node, value.split('\n'))
  const nextText = paragraphsToText(list)
  if (hit.node.text === nextText && !hit.node.rich && !dropMedia) return
  writeParagraphs(hit.node, list)
  if (dropMedia) {
    hit.node.image = null
    hit.node.table = null
  }
  touch()
}

export function setNodeRichLive(id, html) {
  if (state.readOnly) return ''
  const hit = findNode(id)
  if (!hit) return ''
  const clean = sanitizeRich(html)
  const htmlLines = clean ? splitRichLines(clean) : ['']
  const plainLines = htmlLines.map((line) => richToPlain(line))
  const richLines = htmlLines.map((line) => (htmlHasFormatting(line) ? line : ''))
  const list = buildParagraphList(hit.node, plainLines, richLines)
  const nextText = paragraphsToText(list)
  const nextRich = paragraphsToRich(list)
  if (hit.node.text !== nextText || hit.node.rich !== nextRich) {
    writeParagraphs(hit.node, list)
    touch()
  }
  return clean
}

export function updateNodeStyle(patch, id = state.selectedId) {
  const hit = findNode(id)
  if (!hit) return
  commit(() => {
    hit.node.style = { ...hit.node.style, ...patch }
  }, id)
}

/** 分支线样式挂在子节点上（父级 → 本节点的连线），根节点没有分支线。 */
export function updateNodeBranchStyle(patch, id = state.selectedId) {
  const hit = findNode(id)
  if (!hit?.parent || !patch) return
  const current = hit.node.style || {}
  const line = patch.line === undefined ? undefined : normalizeBranchLine(patch.line)
  const arrow = patch.arrow === undefined ? undefined : normalizeBranchArrow(patch.arrow)
  if (line === (current.branchLine || 'solid') && arrow === (current.branchArrow || 'none')) return
  commit(() => {
    const style = { ...hit.node.style }
    if (line !== undefined) style.branchLine = line
    if (arrow !== undefined) style.branchArrow = arrow
    hit.node.style = style
  }, id)
}

/** 只修改光标所在段落的对齐，其它段落保持不变。 */
export function setParagraphAlign(index, align, id = state.selectedId) {
  const hit = findNode(id)
  if (!hit) return
  const value = align === 'center' || align === 'right' ? align : 'left'
  const fallback = paragraphFallback(hit.node)
  const list = normalizeParagraphs(hit.node.paragraphs, fallback)
  const target = Math.max(0, Math.min(list.length - 1, Math.round(Number(index) || 0)))
  // 即使值相同，也要记录“用户显式设置过”，大纲据此决定是否沿用默认左对齐。
  if (list[target].align === value && list[target].alignExplicit === true) return
  commit(() => {
    list[target] = { ...list[target], align: value, alignExplicit: true }
    writeParagraphs(hit.node, list)
  }, id)
}

// 兼容旧调用：lineIndex 现在表示段落下标。
export function setNodeLineAlign(align, lineIndex, id = state.selectedId) {
  setParagraphAlign(lineIndex, align, id)
}

/** 大纲保留入口：统一设置所有段落对齐（大纲界面本身不调用）。 */
export function setNodeAlignAll(align, id = state.selectedId) {
  const hit = findNode(id)
  if (!hit) return
  const value = align === 'center' || align === 'right' ? align : 'left'
  const fallback = paragraphFallback(hit.node)
  const list = normalizeParagraphs(hit.node.paragraphs, fallback).map((item) => ({
    ...item,
    align: value,
    alignExplicit: true,
  }))
  commit(() => writeParagraphs(hit.node, list), id)
}

function subtractHighlightRanges(ranges, start, end) {
  const result = []
  for (const [a, b] of ranges) {
    if (b <= start || a >= end) {
      result.push([a, b])
      continue
    }
    if (a < start) result.push([a, start])
    if (b > end) result.push([end, b])
  }
  return result
}

/**
 * 切换荧光高亮。传入 range 时只作用于该字符范围；否则作用于整个节点。
 * 若目标范围已被完全高亮则取消，否则补上。
 */
export function toggleHighlight(range = null, id = state.selectedId) {
  const hit = findNode(id)
  if (!hit) return false
  const node = hit.node
  const length = String(node.text || '').length
  const current = normalizeHighlightRanges(node.style?.highlightRanges, length)
  let next
  if (range && range.end > range.start) {
    const start = Math.max(0, Math.min(length, Math.round(range.start)))
    const end = Math.max(0, Math.min(length, Math.round(range.end)))
    if (end > start) {
      const covered = current.some(([a, b]) => a <= start && b >= end)
      next = covered
        ? subtractHighlightRanges(current, start, end)
        : normalizeHighlightRanges([...current, [start, end]], length)
    } else {
      next = current.length ? [] : length ? [[0, length]] : []
    }
  } else {
    next = current.length ? [] : length ? [[0, length]] : []
  }
  commit(() => {
    node.style = { ...node.style, highlightRanges: next }
  }, id)
  return next.length > 0
}

/** 节点图片列表：优先 images，兼容只有 image 的旧文档。 */
export function nodeImages(node) {
  if (Array.isArray(node?.images) && node.images.length) return node.images
  if (node?.image?.src) return [node.image]
  return []
}

// node.image 始终指向首图，供旧导出/大纲/图片查看等单图入口使用。
function syncImages(node) {
  if (!Array.isArray(node.images)) node.images = []
  node.image = node.images[0] || null
}

// 节点的层级决定图片最大显示宽度（与布局里的 imageMaxW 保持一致）。
function imageCapFor(id) {
  let depth = 0
  let cursor = findNode(id)?.parent || null
  while (cursor) {
    depth += 1
    cursor = findNode(cursor.id)?.parent || null
  }
  return depth === 0 ? 312 : 276
}

/**
 * 插入时的自适应尺寸：按原图自然像素宽落库，不上拉；
 * 只有超过当前层级上限的宽图才等比缩小，保证比例不失真。
 */
function fitImage(node, item) {
  const naturalW = Math.max(1, Number(item.w) || 1)
  const naturalH = Math.max(1, Number(item.h) || 1)
  const cap = imageCapFor(node.id)
  return {
    src: String(item.src),
    w: naturalW,
    h: naturalH,
    displayW: Math.max(24, Math.min(cap, Math.round(naturalW))),
  }
}

export function setNodeImage(id, image) {
  const hit = findNode(id)
  if (!hit) return
  commit(() => {
    const node = hit.node
    node.images = image && image.src ? [fitImage(node, image)] : []
    if (!(Number(node.imageSize) > 0) && node.images[0]) {
      node.imageSize = node.images[0].displayW
    }
    syncImages(node)
  }, id)
  clearImageSelection()
}

/** 追加图片：多选插入时一次写入，节点已有的图片保持原样、排在前面。 */
export function addNodeImages(id, list) {
  const items = (Array.isArray(list) ? list : [list]).filter((item) => item && item.src)
  if (!items.length) return
  const hit = findNode(id)
  if (!hit) return
  commit(() => {
    const node = hit.node
    if (!Array.isArray(node.images)) node.images = node.image ? [node.image] : []
    for (const item of items) node.images.push(fitImage(node, item))
    // 首次插入时用首图的自适应宽度作为整组统一尺寸，之后由用户统一调整。
    if (!(Number(node.imageSize) > 0) && node.images[0]) {
      node.imageSize = node.images[0].displayW
    }
    syncImages(node)
  }, id)
}

/** 多图统一尺寸：所有图片共用同一个值（垂直=宽度，水平=行高），整组等比缩放。 */
export function setNodeImageSize(id = state.selectedId, size) {
  const hit = findNode(id)
  if (!hit?.node) return
  const list = nodeImages(hit.node)
  if (!list.length) return
  const value = Math.max(24, Math.min(312, Math.round(Number(size) || 0)))
  if (!value) return
  if (Number(hit.node.imageSize) === value) return
  commit(() => {
    hit.node.imageSize = value
    syncImages(hit.node)
  }, id)
}

/** 多图排列方式：vertical 上下堆叠 / horizontal 左右并排，作为节点属性进撤销栈。 */
export function setNodeImageLayout(id = state.selectedId, layout = 'vertical') {
  const hit = findNode(id)
  if (!hit?.node) return
  const value = layout === 'horizontal' ? 'horizontal' : 'vertical'
  if (hit.node.imageLayout === value) return
  const node = hit.node
  const first = nodeImages(node)[0]
  const ratio = first
    ? Math.max(1, Number(first.w) || 1) / Math.max(1, Number(first.h) || 1)
    : 1
  // 统一值的语义随排列切换：垂直是宽度、水平是行高，按首图比例换算，视觉尺寸不跳。
  const current = Number(node.imageSize) > 0
    ? Number(node.imageSize)
    : Number(first?.displayW) > 0
      ? Number(first.displayW)
      : Math.max(1, Number(first?.w) || 1)
  const cap = imageCapFor(id)
  const next = Math.max(24, Math.min(cap, Math.round(value === 'horizontal' ? current / ratio : current * ratio)))
  commit(() => {
    node.imageLayout = value
    if (nodeImages(node).length) node.imageSize = next
  }, id)
}

/** index < 0 时删除节点内全部图片；删到空时图片区消失，节点回到纯文字布局。 */
export function removeNodeImage(id = state.selectedId, index = -1) {
  const hit = findNode(id)
  if (!hit?.node) return
  const node = hit.node
  const list = nodeImages(node)
  if (!list.length) return
  commit(() => {
    node.images = index >= 0 ? list.filter((_, itemIndex) => itemIndex !== index) : []
    syncImages(node)
    if (!node.images.length) {
      node.imageSize = 0
      node.rich = removeRichMedia(node.rich || '', 'image')
    }
  }, id)
  clearImageSelection()
}

/** 选中某张图片：位置选中态用于图片工具的作用范围。 */
export function selectImage(nodeId, index) {
  if (!nodeId || index < 0) {
    clearImageSelection()
    return
  }
  state.imageFocus = { nodeId, index }
}

export function clearImageSelection() {
  if (state.imageFocus.nodeId === null && state.imageFocus.index === -1) return
  state.imageFocus = { nodeId: null, index: -1 }
}


export function removeNodeTable(id = state.selectedId) {
  const hit = findNode(id)
  if (!hit?.node?.table) return
  commit(() => {
    hit.node.table = null
    hit.node.rich = removeRichMedia(hit.node.rich || '', 'table')
  }, id)
}

export function insertTable(rows, cols, id = state.selectedId) {
  const hit = findNode(id)
  if (!hit) return null
  const rowCount = Math.max(1, Math.min(20, Math.round(Number(rows) || 0)))
  const colCount = Math.max(1, Math.min(20, Math.round(Number(cols) || 0)))
  commit(() => {
    hit.node.table = {
      rows: rowCount,
      cols: colCount,
      cells: Array.from({ length: rowCount }, () => Array.from({ length: colCount }, () => '')),
      cellHtml: Array.from({ length: rowCount }, () => Array.from({ length: colCount }, () => '')),
      colWidths: Array.from({ length: colCount }, () => 84),
      rowHeights: Array.from({ length: rowCount }, () => 30),
      aligns: Array.from({ length: rowCount }, () =>
        Array.from({ length: colCount }, () => 'center')
      ),
    }
  }, id)
  return hit.node.table
}

export function updateNodeTable(patch, id = state.selectedId) {
  const hit = findNode(id)
  if (!hit?.node?.table) return
  commit(() => {
    hit.node.table = { ...hit.node.table, ...patch }
  }, id)
}

/** 表格尺寸拖拽中的实时写入：不产生历史记录，拖拽结束时再补一条。 */
export function updateNodeTableLive(patch, id = state.selectedId) {
  if (state.readOnly) return
  const hit = findNode(id)
  if (!hit?.node?.table || !patch) return
  hit.node.table = { ...hit.node.table, ...patch }
  touch()
}

export function resizeTable(rows, cols, id = state.selectedId) {
  const hit = findNode(id)
  const table = hit?.node?.table
  if (!table) return
  const rowCount = Math.max(1, Math.min(20, Math.round(Number(rows) || 0)))
  const colCount = Math.max(1, Math.min(20, Math.round(Number(cols) || 0)))
  commit(() => {
    hit.node.table = {
      rows: rowCount,
      cols: colCount,
      cells: Array.from({ length: rowCount }, (_, r) =>
        Array.from({ length: colCount }, (_, c) => String(table.cells?.[r]?.[c] ?? ''))
      ),
      cellHtml: Array.from({ length: rowCount }, (_, r) =>
        Array.from({ length: colCount }, (_, c) =>
          typeof table.cellHtml?.[r]?.[c] === 'string' ? table.cellHtml[r][c] : ''
        )
      ),
      colWidths: Array.from({ length: colCount }, (_, c) => table.colWidths?.[c] || 84),
      rowHeights: Array.from({ length: rowCount }, (_, r) => table.rowHeights?.[r] || 30),
      aligns: Array.from({ length: rowCount }, (_, r) =>
        Array.from({ length: colCount }, (_, c) => {
          const value = table.aligns?.[r]?.[c]
          return value === 'left' || value === 'right' ? value : 'center'
        })
      ),
      valigns: Array.from({ length: rowCount }, (_, r) =>
        Array.from({ length: colCount }, (_, c) => {
          const value = table.valigns?.[r]?.[c]
          return value === 'top' || value === 'bottom' ? value : 'middle'
        })
      ),
    }
  }, id)
}

export function setTableCellAlign(row, col, align, id = state.selectedId) {
  const hit = findNode(id)
  const table = hit?.node?.table
  if (!table) return
  const r = Math.max(0, Math.min(table.rows - 1, Math.round(Number(row) || 0)))
  const c = Math.max(0, Math.min(table.cols - 1, Math.round(Number(col) || 0)))
  const value = align === 'left' || align === 'right' ? align : 'center'
  commit(() => {
    const aligns = Array.from({ length: table.rows }, (_, rowIndex) =>
      Array.from({ length: table.cols }, (_, colIndex) => {
        const current = table.aligns?.[rowIndex]?.[colIndex]
        return current === 'left' || current === 'right' ? current : 'center'
      })
    )
    aligns[r][c] = value
    hit.node.table = { ...table, aligns }
  }, id)
}

export function setTableCellVAlign(row, col, valign, id = state.selectedId) {
  const hit = findNode(id)
  const table = hit?.node?.table
  if (!table) return
  const r = Math.max(0, Math.min(table.rows - 1, Math.round(Number(row) || 0)))
  const c = Math.max(0, Math.min(table.cols - 1, Math.round(Number(col) || 0)))
  const value = valign === 'top' || valign === 'bottom' ? valign : 'middle'
  commit(() => {
    const valigns = Array.from({ length: table.rows }, (_, rowIndex) =>
      Array.from({ length: table.cols }, (_, colIndex) => {
        const current = table.valigns?.[rowIndex]?.[colIndex]
        return current === 'top' || current === 'bottom' ? current : 'middle'
      })
    )
    valigns[r][c] = value
    hit.node.table = { ...table, valigns }
  }, id)
}

export function setTableCell(row, col, text, id = state.selectedId) {
  const hit = findNode(id)
  const table = hit?.node?.table
  if (!table) return
  const r = Math.max(0, Math.min(table.rows - 1, Math.round(Number(row) || 0)))
  const c = Math.max(0, Math.min(table.cols - 1, Math.round(Number(col) || 0)))
  commit(() => {
    if (!table.cells[r]) table.cells[r] = []
    table.cells[r][c] = String(text ?? '')
    if (Array.isArray(table.cellHtml?.[r])) table.cellHtml[r][c] = ''
  }, id)
}

export function addRelation(fromId, toId) {
  const doc = state.doc
  if (!doc || !fromId || !toId || fromId === toId) return null
  if (!findNode(fromId) || !findNode(toId)) return null
  if (!Array.isArray(doc.relations)) doc.relations = []
  const exists = doc.relations.some(
    (relation) =>
      (relation.from === fromId && relation.to === toId) ||
      (relation.from === toId && relation.to === fromId)
  )
  if (exists) return null
  const relation = { id: uid('rel'), from: fromId, to: toId }
  commit(() => {
    doc.relations.push(relation)
  }, fromId)
  return relation.id
}

export function updateRelationStyle(id, patch) {
  const relations = state.doc?.relations
  if (!Array.isArray(relations) || !id || !patch) return
  const relation = relations.find((item) => item.id === id)
  if (!relation) return
  commit(() => {
    relation.style = { ...(relation.style || {}), ...patch }
  }, relation.from)
}

export function removeRelation(id) {
  const doc = state.doc
  if (!doc?.relations?.length || !id) return
  const index = doc.relations.findIndex((relation) => relation.id === id)
  if (index < 0) return
  commit(() => {
    doc.relations.splice(index, 1)
  }, doc.relations[index].from)
}

export function setNodeLink(id, link) {
  const hit = findNode(id)
  if (!hit) return
  commit(() => {
    hit.node.link = String(link || '').trim()
  }, id)
}

export function setReadOnly(value) {
  state.readOnly = !!value
  if (state.readOnly) state.editingId = null
}

export function toggleReadOnly() {
  setReadOnly(!state.readOnly)
}

export function beginEdit(id = state.selectedId) {
  if (state.readOnly) return
  if (findNode(id)) {
    state.selectedId = id
    state.editingId = id
  }
}

export function cancelEdit() {
  state.editingId = null
}

export function toggleCollapse(id = state.selectedId) {
  const hit = findNode(id)
  if (!hit || !hit.node.children.length) return
  hit.node.collapsed = !hit.node.collapsed
  touch()
}

/**
 * 展开某个节点的所有祖先：折叠分支里的节点不会进入布局，
 * 搜索定位前必须先展开，否则拿不到坐标、也无法居中。
 */
export function revealNode(id) {
  const hit = findNode(id)
  if (!hit) return false
  let changed = false
  let cursor = hit.parent
  while (cursor) {
    if (cursor.collapsed) {
      cursor.collapsed = false
      changed = true
    }
    cursor = findNode(cursor.id)?.parent || null
  }
  if (changed) touch()
  return changed
}

/* ------------------------------ 大纲结构 ------------------------------ */

export function indentNode(id) {
  const hit = findNode(id)
  if (!hit || !hit.parent) return false
  const siblings = hit.parent.children
  const index = siblings.indexOf(hit.node)
  if (index <= 0) return false
  const previous = siblings[index - 1]
  commit(() => {
    siblings.splice(index, 1)
    previous.children.push(hit.node)
    previous.collapsed = false
  }, id)
  return true
}

export function outdentNode(id) {
  const hit = findNode(id)
  if (!hit || !hit.parent) return false
  const parentHit = findNode(hit.parent.id)
  if (!parentHit || !parentHit.parent) return false
  const parent = hit.parent
  const grand = parentHit.parent
  const index = parent.children.indexOf(hit.node)
  const parentIndex = grand.children.indexOf(parent)
  if (index < 0 || parentIndex < 0) return false
  commit(() => {
    parent.children.splice(index, 1)
    grand.children.splice(parentIndex + 1, 0, hit.node)
  }, id)
  return true
}

/* ------------------------------ 应用内剪贴板 ------------------------------ */

export function copySubtree(id = state.selectedId) {
  const hit = findNode(id)
  if (!hit) return false
  clipboard.node = JSON.parse(JSON.stringify(hit.node))
  return true
}

export function cutSubtree(id = state.selectedId) {
  const hit = findNode(id)
  if (!hit || !hit.parent) return false
  clipboard.node = JSON.parse(JSON.stringify(hit.node))
  removeNode(id)
  return true
}

export function pasteSubtree(targetId = state.selectedId) {
  if (!clipboard.node) return false
  const hit = findNode(targetId)
  const target = hit?.node || state.doc?.root
  if (!target) return false
  const copy = cloneNode(clipboard.node)
  commit(() => {
    target.children.push(copy)
    target.collapsed = false
  }, copy.id)
  state.selectedId = copy.id
  state.editingId = null
  return true
}

export function hasClipboard() {
  return !!clipboard.node
}

/* ------------------------------ 撤销 / 重做 ------------------------------ */

// 撤销/重做后定位并居中“这次改动所影响的节点”。
function applyHistoryFocus(focusId) {
  const target = focusId && findNode(focusId) ? focusId : state.selectedId
  if (target && findNode(target)) state.selectedId = target
  historyFocus.id = target || null
  historyFocus.tick += 1
}

// 记录整棵树的节点 id 与父节点关系，用于比较撤销/重做前后的结构差异。
function collectTree(root, ids = new Set(), parents = new Map(), parentId = null) {
  if (!root) return { ids, parents }
  ids.add(root.id)
  parents.set(root.id, parentId)
  for (const child of root.children || []) collectTree(child, ids, parents, root.id)
  return { ids, parents }
}

/**
 * 结构变化（删除/恢复节点）时，撤销/重做应居中到受影响节点的上一级：
 * 恢复出新节点就取它的父节点，节点被移除就取被移除节点的父节点。
 */
function structuralParentFocus(beforeDoc, nextDoc) {
  if (!beforeDoc || !nextDoc) return null
  const next = collectTree(nextDoc.root)
  const before = collectTree(beforeDoc.root)
  for (const id of next.ids) {
    if (!before.ids.has(id)) return next.parents.get(id) || null
  }
  for (const id of before.ids) {
    if (!next.ids.has(id)) return before.parents.get(id) || null
  }
  return null
}

export function undo() {
  // 编辑进行中的字符级撤销优先交给编辑器自己处理。
  if (state.editingId) {
    if (editorState.active && editorActions.undo?.()) return
    // 编辑器已无可撤销内容时，先把当前编辑会话合并成一条全局记录，再走文件级撤销。
    editorActions.commitEditing?.()
  }
  if (!state.history.length) return
  const entry = state.history.pop()
  const base = entry?.snapshot || entry
  if (!base) return
  const focusId = entry?.focusId || state.selectedId
  const beforeDoc = JSON.parse(snapshot())
  const nextDoc = JSON.parse(base)
  state.future.push({ snapshot: snapshot(), focusId: focusId || null })
  replaceDoc(nextDoc)
  state.editingId = null
  ensureSelection()
  applyHistoryFocus(structuralParentFocus(beforeDoc, nextDoc) || focusId)
}

export function redo() {
  if (state.editingId) {
    if (editorState.active && editorActions.redo?.()) return
    editorActions.commitEditing?.()
  }
  if (!state.future.length) return
  const entry = state.future.pop()
  const base = entry?.snapshot || entry
  if (!base) return
  const focusId = entry?.focusId || state.selectedId
  const beforeDoc = JSON.parse(snapshot())
  const nextDoc = JSON.parse(base)
  state.history.push({ snapshot: snapshot(), focusId: focusId || null })
  replaceDoc(nextDoc)
  state.editingId = null
  ensureSelection()
  applyHistoryFocus(structuralParentFocus(beforeDoc, nextDoc) || focusId)
}

export function resetDocument() {
  if (!state.doc) return
  const sample = createSampleDoc()
  commit(() => {
    state.doc.title = sample.title
    state.doc.root = sample.root
  })
  state.history.length = 0
  state.future.length = 0
  state.selectedId = state.doc.root.id
  state.editingId = null
}

export function withAlpha(hex, alpha) {
  const value = String(hex).replace('#', '')
  const num = parseInt(value.length === 3 ? value.replace(/(.)/g, '$1$1') : value, 16)
  const r = (num >> 16) & 255
  const g = (num >> 8) & 255
  const b = num & 255
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}
