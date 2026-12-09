<script setup>
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import DocThumb from './DocThumb.vue'
import ConfirmDialog from './ConfirmDialog.vue'
import FolderExportSheet from './FolderExportSheet.vue'
import LayoutPreview from './LayoutPreview.vue'
import ItemDetailSheet from './ItemDetailSheet.vue'
import StoragePanel from './StoragePanel.vue'
import { LAYOUT_OPTIONS } from '../model/layoutPresets'
import { parseMarkdown } from '../utils/markdownImport'
import { parseXmindFile } from '../utils/xmind'
import {
  createNewDocument,
  createNewFolder,
  documentNodeCount,
  duplicateDocument,
  duplicateFolder,
  folderItems,
  folderPath,
  moveDocument,
  moveFolder,
  moveItems,
  openDocument,
  openFolder,
  removeDocument,
  removeFolder,
  renameDocument,
  renameFolder,
  settings,
  state,
  THEMES,
} from '../store/mindmap'

const emit = defineEmits(['open-export', 'open-share'])

const query = ref('')
const renamingKey = ref('')
const renameDraft = ref('')
const showNewMenu = ref(false)
const newStep = ref('menu')
const tab = ref('files')
const moveItem = ref(null)
const pendingDelete = ref(null)
const deleting = ref(false)
const deleteError = ref('')
const importInput = ref(null)
const xmindInput = ref(null)
const importError = ref('')
const importing = ref(false)
const folderExportItem = ref(null)
const collapsedFolders = reactive(new Set())
const morePage = ref('menu')
const appearanceOpen = ref(false)
const themeOpen = ref(false)
const selectMode = ref(false)
const selectedItems = ref([])
const moveBatch = ref(null)
const detailItem = ref(null)
const moveError = ref('')

let pressTimer = null
let pressPoint = null
let pressItem = null
let suppressClickUntil = 0

const appearanceOptions = [
  { value: 'light', label: '浅色', hint: '始终使用浅色界面', icon: 'M12 4.5v2M12 17.5v2M4.5 12h2M17.5 12h2M6.7 6.7l1.4 1.4M15.9 15.9l1.4 1.4M17.3 6.7l-1.4 1.4M8.1 15.9l-1.4 1.4M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Z' },
  { value: 'dark', label: '深色', hint: '始终使用深色界面', icon: 'M20 14.4A8 8 0 0 1 9.6 4 8 8 0 1 0 20 14.4Z' },
  { value: 'system', label: '跟随系统', hint: '随设备外观自动切换', icon: 'M8 3.5h8a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2ZM10.8 18.2h2.4' },
]

const menu = reactive({ visible: false, x: 0, y: 0, item: null })

watch(tab, (value) => {
  exitSelection()
  if (value === 'more') {
    morePage.value = 'menu'
    appearanceOpen.value = false
    themeOpen.value = false
  }
})

watch(
  () => state.folderId,
  () => exitSelection()
)

watch(query, () => exitSelection())

const path = computed(() => folderPath(state.folderId))

const filteredFolders = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  const { folders } = folderItems()
  if (!keyword) return folders
  return folders.filter((folder) => (folder.title || '').toLowerCase().includes(keyword))
})

function docText(doc) {
  const parts = []
  const walk = (node) => {
    parts.push(node.text || '')
    for (const child of node.children || []) walk(child)
  }
  walk(doc.root)
  return parts.join(' ').toLowerCase()
}

const filteredDocs = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  const { docs } = folderItems()
  if (!keyword) return docs
  return docs.filter(
    (doc) => (doc.title || '').toLowerCase().includes(keyword) || docText(doc).includes(keyword)
  )
})

const items = computed(() => [
  ...filteredFolders.value.map((folder) => ({ kind: 'folder', id: folder.id, data: folder })),
  ...filteredDocs.value.map((doc) => ({ kind: 'doc', id: doc.id, data: doc })),
])

const totalFolders = computed(() => filteredFolders.value.length)
const totalDocs = computed(() => filteredDocs.value.length)

const movingItems = computed(() => {
  if (moveBatch.value) return moveBatch.value
  return moveItem.value ? [moveItem.value] : []
})

const movingFolderIds = computed(() => {
  const blocked = new Set()
  for (const item of movingItems.value) {
    if (item.kind !== 'folder') continue
    const stack = [item.id]
    while (stack.length) {
      const id = stack.pop()
      if (!id || blocked.has(id)) continue
      blocked.add(id)
      for (const folder of state.folders) {
        if (folder.parentId === id) stack.push(folder.id)
      }
    }
  }
  return blocked
})

// 文件夹不能移动到自身或自身的子目录，选择器中直接禁用这些目标。
const blockedMoveFolderIds = movingFolderIds

const moveSheetOpen = computed(() => !!moveItem.value || !!moveBatch.value)
const moveSheetTitle = computed(() =>
  moveBatch.value ? `移动 ${moveBatch.value.length} 项` : '移动到'
)

const moreTitle = computed(() => {
  if (morePage.value === 'storage') return '存储管理'
  if (morePage.value === 'about') return '关于'
  return ''
})

function itemKey(item) {
  return `${item.kind}-${item.id}`
}

function isSelected(item) {
  const key = itemKey(item)
  return selectedItems.value.some((entry) => itemKey(entry) === key)
}

const selectedCount = computed(() => selectedItems.value.length)

const allSelected = computed(
  () => items.value.length > 0 && items.value.every((item) => isSelected(item))
)

const folderChoices = computed(() => {
  const result = []
  const walk = (parentId, depth) => {
    state.folders
      .filter((folder) => (folder.parentId || null) === (parentId || null))
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
      .forEach((folder) => {
        const hasChildren = state.folders.some((item) => item.parentId === folder.id)
        result.push({
          id: folder.id,
          title: folder.title,
          depth,
          hasChildren,
          disabled: blockedMoveFolderIds.value.has(folder.id),
        })
        if (!collapsedFolders.has(folder.id)) walk(folder.id, depth + 1)
      })
  }
  walk(null, 0)
  return result
})

const parentFolderId = computed(() => {
  if (!state.folderId) return null
  return state.folders.find((folder) => folder.id === state.folderId)?.parentId || null
})

function toggleFolder(id) {
  if (collapsedFolders.has(id)) collapsedFolders.delete(id)
  else collapsedFolders.add(id)
}

function folderDocs(folderId) {
  const ids = new Set([folderId])
  let changed = true
  while (changed) {
    changed = false
    for (const folder of state.folders) {
      if (folder.parentId && ids.has(folder.parentId) && !ids.has(folder.id)) {
        ids.add(folder.id)
        changed = true
      }
    }
  }
  return state.docs.filter((doc) => ids.has(doc.folderId))
}

function folderStats(folderId) {
  let docs = 0
  let folders = 0
  const stack = [folderId]
  const seen = new Set()
  while (stack.length) {
    const id = stack.pop()
    if (seen.has(id)) continue
    seen.add(id)
    for (const folder of state.folders) {
      if ((folder.parentId || null) === id) {
        folders += 1
        stack.push(folder.id)
      }
    }
    docs += state.docs.filter((doc) => (doc.folderId || null) === id).length
  }
  return { docs, folders }
}

function relativeTime(timestamp) {
  if (!timestamp) return '刚刚'
  const diff = Date.now() - timestamp
  const minute = 60 * 1000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return '刚刚'
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`
  if (diff < day * 2) return '昨天'
  const date = new Date(timestamp)
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`
}

function itemMeta(item) {
  if (item.kind === 'folder') {
    const stats = folderStats(item.id)
    return `${stats.docs} 个文件 · ${stats.folders} 个子文件夹`
  }
  return `${relativeTime(item.data.updatedAt)} · ${documentNodeCount(item.data)} 个节点`
}

function openItem(item) {
  if (renamingKey.value) return
  if (item.kind === 'folder') {
    query.value = ''
    openFolder(item.id)
  } else {
    openDocument(item.id)
  }
}

/* ------------------------------ 多选 ------------------------------ */

function exitSelection() {
  selectMode.value = false
  selectedItems.value = []
  moveBatch.value = null
  moveError.value = ''
}

function toggleSelect(item) {
  const key = itemKey(item)
  const index = selectedItems.value.findIndex((entry) => itemKey(entry) === key)
  if (index >= 0) selectedItems.value.splice(index, 1)
  else selectedItems.value.push(item)
  if (!selectedItems.value.length) selectMode.value = false
}

function selectAllVisible() {
  if (allSelected.value) {
    // 只清空勾选，仍保留多选状态，方便继续点选其它项目。
    selectedItems.value = []
    return
  }
  selectedItems.value = [...items.value]
  selectMode.value = true
}

function clearLongPress() {
  if (pressTimer) clearTimeout(pressTimer)
  pressTimer = null
  pressPoint = null
  pressItem = null
}

function startLongPress(event, item) {
  if (selectMode.value || renamingKey.value) return
  if (event.button !== undefined && event.button !== 0) return
  if (event.target?.closest?.('.card-actions')) return
  clearLongPress()
  pressPoint = { x: event.clientX, y: event.clientY }
  pressItem = item
  pressTimer = setTimeout(() => {
    pressTimer = null
    const target = pressItem
    pressItem = null
    if (!target) return
    selectMode.value = true
    if (!isSelected(target)) toggleSelect(target)
    suppressClickUntil = Date.now() + 700
    try {
      navigator.vibrate?.(12)
    } catch {
      /* ignore */
    }
  }, 480)
}

function handlePressMove(event) {
  if (!pressTimer || !pressPoint) return
  if (
    Math.abs(event.clientX - pressPoint.x) > 10 ||
    Math.abs(event.clientY - pressPoint.y) > 10
  ) {
    clearLongPress()
  }
}

function onItemClick(item, event) {
  if (Date.now() < suppressClickUntil) {
    event?.preventDefault?.()
    return
  }
  if (selectMode.value) {
    toggleSelect(item)
    return
  }
  openItem(item)
}

onBeforeUnmount(clearLongPress)


function navigate(folderId) {
  query.value = ''
  openFolder(folderId)
}

function createDoc(mode, layout) {
  showNewMenu.value = false
  newStep.value = 'menu'
  createNewDocument(mode === 'outline' ? '新建大纲' : '未命名导图', {
    mode,
    folderId: state.folderId,
    settings: layout ? { layout } : undefined,
  })
}

async function createFolder() {
  showNewMenu.value = false
  const folder = await createNewFolder('新建文件夹', state.folderId)
  if (folder) startRename({ kind: 'folder', id: folder.id, data: folder })
}

function startRename(item) {
  renamingKey.value = `${item.kind}-${item.id}`
  renameDraft.value = item.data.title
  nextTick(() => {
    const input = document.querySelector('.rename-input')
    input?.focus()
    input?.select()
  })
}

async function commitRename(item) {
  if (renamingKey.value !== `${item.kind}-${item.id}`) return
  const value = renameDraft.value
  renamingKey.value = ''
  if (!value.trim() || value.trim() === item.data.title) return
  if (item.kind === 'folder') await renameFolder(item.id, value)
  else await renameDocument(item.id, value)
}

function cancelRename() {
  renamingKey.value = ''
}

function deleteFromMenu(item) {
  closeMenu()
  deleteError.value = ''
  pendingDelete.value = item || null
}

const deleteTitle = computed(() =>
  pendingDelete.value?.kind === 'folder' ? '删除这个文件夹？' : '删除这个文件？'
)

const deleteMessage = computed(() => {
  const item = pendingDelete.value
  if (!item) return ''
  if (item.kind === 'folder') {
    const stats = folderStats(item.id)
    return `「${item.data.title}」及其中 ${stats.docs} 个文件、${stats.folders} 个子文件夹将被永久删除，无法恢复。`
  }
  return `「${item.data.title || '未命名导图'}」将被永久删除，无法恢复。`
})

async function confirmDelete() {
  const item = pendingDelete.value
  if (!item || deleting.value) return
  deleting.value = true
  deleteError.value = ''
  try {
    if (item.kind === 'folder') await removeFolder(item.id)
    else await removeDocument(item.id)
    pendingDelete.value = null
  } catch (error) {
    deleteError.value = error?.message || '删除失败，请重试'
  } finally {
    deleting.value = false
  }
}

function cancelDelete() {
  if (deleting.value) return
  pendingDelete.value = null
  deleteError.value = ''
}

function openItemMenu(event, item) {
  event.stopPropagation()
  const rect = event.currentTarget.getBoundingClientRect()
  const width = 168
  const height = item.kind === 'doc' ? 300 : 270
  menu.item = item
  menu.x = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
  menu.y = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - height - 8))
  menu.visible = true
}

function closeMenu() {
  menu.visible = false
  menu.item = null
}

function exportItem(item) {
  closeMenu()
  if (!item || item.kind !== 'doc') return
  openDocument(item.id)
  emit('open-export')
}

function shareItem(item) {
  closeMenu()
  if (!item || item.kind !== 'doc') return
  openDocument(item.id)
  emit('open-share')
}

function openNewSheet() {
  importError.value = ''
  newStep.value = 'menu'
  showNewMenu.value = true
}

function triggerImport() {
  importError.value = ''
  importInput.value?.click()
}

function triggerXmindImport() {
  importError.value = ''
  xmindInput.value?.click()
}

async function onXmindFile(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file || importing.value) return
  importing.value = true
  importError.value = ''
  try {
    const result = await parseXmindFile(file)
    showNewMenu.value = false
    await createNewDocument(result.title, { root: result.root, folderId: state.folderId })
  } catch (error) {
    importError.value = error?.message || '导入 XMind 失败，请检查文件'
  } finally {
    importing.value = false
  }
}

async function onImportFile(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file || importing.value) return
  importing.value = true
  importError.value = ''
  try {
    const text = await file.text()
    const fallback = file.name.replace(/\.md$/i, '').trim() || '导入的导图'
    const { title, root } = parseMarkdown(text, fallback)
    showNewMenu.value = false
    await createNewDocument(title, { root, folderId: state.folderId })
  } catch (error) {
    importError.value = error?.message || '导入失败，请检查 Markdown 文件'
  } finally {
    importing.value = false
  }
}

function prepareMoveSheet() {
  closeMenu()
  moveError.value = ''
  collapsedFolders.clear()
  state.folders.forEach((folder) => {
    if (state.folders.some((child) => child.parentId === folder.id)) collapsedFolders.add(folder.id)
  })
}

function closeMoveSheet() {
  moveItem.value = null
  moveBatch.value = null
  moveError.value = ''
}

function moveTarget(item) {
  prepareMoveSheet()
  moveBatch.value = null
  moveItem.value = item
}

function openBatchMove() {
  if (!selectedItems.value.length) return
  prepareMoveSheet()
  moveItem.value = null
  moveBatch.value = [...selectedItems.value]
}

function exportFolder(item) {
  closeMenu()
  if (!item || item.kind !== 'folder') return
  folderExportItem.value = item
}

const folderExportDocs = computed(() =>
  folderExportItem.value ? folderDocs(folderExportItem.value.id) : []
)

async function confirmMove(folderId) {
  if (moveBatch.value) {
    const result = await moveItems(moveBatch.value, folderId)
    if (result.failed) {
      moveError.value = '部分项目无法移动到该目录，请重试'
      return
    }
    moveBatch.value = null
    exitSelection()
    return
  }
  const item = moveItem.value
  if (!item) return
  if (item.kind === 'folder') {
    const ok = await moveFolder(item.id, folderId)
    if (!ok) {
      moveError.value = '不能把文件夹移动到自身或子目录'
      return
    }
  } else {
    await moveDocument(item.id, folderId)
  }
  moveItem.value = null
}

async function duplicateItem(item) {
  closeMenu()
  if (!item) return
  if (item.kind === 'folder') await duplicateFolder(item.id)
  else await duplicateDocument(item.id)
}

function openDetail(item) {
  closeMenu()
  if (item) detailItem.value = item
}

function renameFromMenu(item) {
  closeMenu()
  if (item) startRename(item)
}
</script>

<template>
  <div class="home">
    <template v-if="tab === 'files'">
      <header v-if="!selectMode" class="home-head">
        <div class="home-brand">
          <span class="home-logo" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
              <circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" />
              <circle cx="4.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
              <circle cx="18.5" cy="6" r="1.6" fill="currentColor" stroke="none" />
              <circle cx="18.5" cy="18" r="1.6" fill="currentColor" stroke="none" />
              <path d="M6.1 12h3.3M14.6 11.2l2.5-3.4M14.6 12.8l2.5 3.4" />
            </svg>
          </span>
          <h1>AeroMindmap</h1>
        </div>

        <div class="new-wrap">
          <button class="new-doc-btn" @click="openNewSheet">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <path d="M12 5v14M5 12h14" />
            </svg>
            新建
          </button>
          <input
            ref="importInput"
            type="file"
            accept=".md,text/markdown"
            style="display: none"
            @change="onImportFile"
          />
          <input
            ref="xmindInput"
            type="file"
            accept=".xmind,application/vnd.xmind.workbook,application/zip"
            style="display: none"
            @change="onXmindFile"
          />
        </div>
      </header>

      <header v-else class="home-head select-head">
        <button class="text-btn" @click="exitSelection">取消</button>
        <strong class="select-title">已选择 {{ selectedCount }} 项</strong>
        <button class="text-btn" @click="selectAllVisible">
          {{ allSelected ? '取消全选' : '全选' }}
        </button>
      </header>

      <div v-if="showNewMenu" class="sheet-mask" @click.self="showNewMenu = false">
        <section class="settings-sheet" role="dialog" aria-label="新建">
          <div class="sheet-grabber"></div>
          <header class="sheet-head">
            <h2>{{ newStep === 'menu' ? '新建' : '选择导图样式' }}</h2>
            <button class="icon-btn" aria-label="关闭新建" @click="showNewMenu = false">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </header>
          <div class="sheet-body">
            <template v-if="newStep === 'menu'">
              <div class="settings-group">
                <div class="settings-label">新建</div>
                <button class="export-item" :disabled="importing" @click="newStep = 'layout'">
                <span class="export-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                    <circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none" />
                    <circle cx="5" cy="7" r="1.6" fill="currentColor" stroke="none" />
                    <circle cx="5" cy="17" r="1.6" fill="currentColor" stroke="none" />
                    <path d="M7 8.2l3 2.6M7 15.8l3-2.6" />
                  </svg>
                </span>
                <span class="export-text"><strong>新建导图</strong></span>
              </button>
              <button class="export-item" :disabled="importing" @click="createDoc('outline')">
                <span class="export-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                    <path d="M4 6h16M4 12h11M4 18h13" />
                  </svg>
                </span>
                <span class="export-text"><strong>新建大纲</strong></span>
              </button>
              <button class="export-item" :disabled="importing" @click="createFolder">
                <span class="export-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" />
                  </svg>
                </span>
                <span class="export-text"><strong>新建文件夹</strong></span>
              </button>
              </div>
              <div class="settings-group">
                <div class="settings-label">导入</div>
                <button class="export-item" :disabled="importing" @click="triggerImport">
                <span class="export-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M12 16V4M7 9l5-5 5 5M5 20h14" />
                  </svg>
                </span>
                <span class="export-text">
                  <strong>导入 Markdown{{ importing ? ' · 导入中…' : '' }}</strong>
                </span>
              </button>
              <button class="export-item" :disabled="importing" @click="triggerXmindImport">
                <span class="export-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M5 4h9l5 5v11H5Z" />
                    <path d="M14 4v5h5M12 11v6M9.5 14.5 12 17l2.5-2.5" />
                  </svg>
                </span>
                <span class="export-text">
                  <strong>导入 XMind{{ importing ? ' · 导入中…' : '' }}</strong>
                </span>
              </button>
              </div>
            </template>
            <template v-else>
              <div class="settings-group">
                <div class="layout-card-grid">
                  <button
                    v-for="option in LAYOUT_OPTIONS"
                    :key="option.value"
                    class="layout-card"
                    @click="createDoc('map', option.value)"
                  >
                    <span class="layout-preview" aria-hidden="true">
                      <LayoutPreview :value="option.value" />
                    </span>
                    <span class="layout-card-label">{{ option.label }}</span>
                  </button>
                </div>
              </div>
              <button class="ghost-btn new-back-btn" @click="newStep = 'menu'">返回</button>
            </template>
            <div v-if="importError" class="export-status error">{{ importError }}</div>
          </div>
        </section>
      </div>

      <nav v-if="path.length" class="breadcrumbs" aria-label="文件夹路径">
        <button class="crumb home-crumb" title="根目录" aria-label="根目录" @click="navigate(null)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4.5 10.5L12 4l7.5 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-3.5v-5h-5v5H6A1.5 1.5 0 0 1 4.5 19Z" />
          </svg>
        </button>
        <template v-for="crumb in path" :key="crumb.id">
          <span class="crumb-sep">/</span>
          <button class="crumb" :class="{ current: crumb.id === state.folderId }" @click="navigate(crumb.id)">
            {{ crumb.title }}
          </button>
        </template>
        <button v-if="state.folderId" class="crumb-back" aria-label="返回上一级" @click="navigate(parentFolderId)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14.5 6L8.5 12l6 6" />
          </svg>
          返回
        </button>
      </nav>

      <div class="home-tools">
        <label class="search-field">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <circle cx="10.5" cy="10.5" r="6.5" />
            <path d="M15.5 15.5L21 21" />
          </svg>
          <input v-model="query" type="search" placeholder="搜索当前目录" spellcheck="false" />
        </label>
        <span class="doc-count">{{ totalFolders }} 文件夹 · {{ totalDocs }} 文件</span>
        <div class="view-switch" role="group" aria-label="视图切换">
          <button :class="{ active: settings.homeView === 'grid' }" title="图标视图" aria-label="图标视图" @click="settings.homeView = 'grid'">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
              <rect x="4" y="4" width="6.5" height="6.5" rx="1.6" />
              <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6" />
              <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6" />
              <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6" />
            </svg>
          </button>
          <button :class="{ active: settings.homeView === 'list' }" title="列表视图" aria-label="列表视图" @click="settings.homeView = 'list'">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
        </div>
      </div>

      <div v-if="items.length" :class="settings.homeView === 'grid' ? 'doc-grid' : 'doc-list'">
        <article
          v-for="item in items"
          :key="`${item.kind}-${item.id}`"
          class="doc-card"
          :class="[
            item.kind,
            settings.homeView,
            { selected: isSelected(item), selecting: selectMode },
          ]"
          @pointerdown="startLongPress($event, item)"
          @pointermove="handlePressMove"
          @pointerup="clearLongPress"
          @pointercancel="clearLongPress"
          @pointerleave="clearLongPress"
          @contextmenu.prevent
        >
          <span
            v-if="selectMode"
            class="select-check"
            :class="{ checked: isSelected(item) }"
            :aria-label="isSelected(item) ? '已选择' : '未选择'"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
              <path d="M5 12.5l4.2 4.2L19 7" />
            </svg>
          </span>
          <div
            class="doc-open"
            role="button"
            tabindex="0"
            @click="onItemClick(item, $event)"
            @keydown.enter.prevent="onItemClick(item, $event)"
          >
            <template v-if="settings.homeView === 'grid'">
              <div v-if="item.kind === 'folder'" class="doc-thumb folder-thumb">
                <svg class="folder-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round">
                  <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H10l2 2h6.5A2.5 2.5 0 0 1 21 9.5v8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5Z" />
                </svg>
                <span class="folder-count">{{ folderStats(item.id).docs }} 个文件</span>
              </div>
              <div v-else class="doc-thumb">
                <DocThumb :doc="item.data" />
              </div>
            </template>
            <div v-else class="row-icon" :class="item.kind">
              <svg v-if="item.kind === 'folder'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">
                <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H10l2 2h6.5A2.5 2.5 0 0 1 21 9.5v8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5Z" />
              </svg>
              <svg v-else-if="item.data.mode === 'outline'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
                <path d="M4 6h16M6.5 12h13M9 18h10" />
              </svg>
              <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
                <circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none" />
                <circle cx="5" cy="7" r="1.5" fill="currentColor" stroke="none" />
                <circle cx="5" cy="17" r="1.5" fill="currentColor" stroke="none" />
                <path d="M7 8.2l3 2.6M7 15.8l3-2.6" />
              </svg>
            </div>

            <div class="doc-info">
              <input
                v-if="renamingKey === `${item.kind}-${item.id}`"
                v-model="renameDraft"
                class="rename-input"
                maxlength="40"
                spellcheck="false"
                @click.stop
                @keydown.enter.stop.prevent="commitRename(item)"
                @keydown.esc.stop.prevent="cancelRename"
                @blur="commitRename(item)"
              />
              <template v-else>
                <h3>{{ item.data.title || (item.kind === 'folder' ? '新建文件夹' : '未命名导图') }}</h3>
                <p>{{ itemMeta(item) }}</p>
              </template>
            </div>
          </div>

          <div v-if="!selectMode" class="card-actions" @click.stop @pointerdown.stop>
            <button class="icon-btn menu-trigger" title="更多操作" aria-label="更多操作" @click.stop="openItemMenu($event, item)">
              <svg viewBox="0 0 24 24" fill="currentColor">
                <circle cx="5" cy="12" r="1.7" />
                <circle cx="12" cy="12" r="1.7" />
                <circle cx="19" cy="12" r="1.7" />
              </svg>
            </button>
          </div>
        </article>
      </div>

      <div v-else class="empty-state">
        <svg viewBox="0 0 24 24" width="46" height="46" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="4" width="7" height="7" rx="2" />
          <rect x="14" y="13" width="7" height="7" rx="2" />
          <path d="M10 7.5h3.5a1.5 1.5 0 0 1 1.5 1.5v4M14 13H10.5A1.5 1.5 0 0 1 9 11.5v-4" opacity="0.5" />
        </svg>
        <strong>{{ query ? '没有找到匹配内容' : '这里还是空的' }}</strong>
        <button v-if="!query" class="new-doc-btn" @click="showNewMenu = true">新建</button>
      </div>
    </template>

    <template v-else>
      <header class="home-head more-head">
        <template v-if="morePage === 'menu'">
          <div class="home-brand">
            <span class="home-logo" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                <circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" />
                <circle cx="4.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
                <circle cx="18.5" cy="6" r="1.6" fill="currentColor" stroke="none" />
                <circle cx="18.5" cy="18" r="1.6" fill="currentColor" stroke="none" />
                <path d="M6.1 12h3.3M14.6 11.2l2.5-3.4M14.6 12.8l2.5 3.4" />
              </svg>
            </span>
            <h1>AeroMindmap</h1>
          </div>
        </template>
        <template v-else>
          <div class="home-brand">
            <button class="icon-btn back-btn" title="返回" aria-label="返回" @click="morePage = 'menu'">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <path d="M15 5l-7 7 7 7" />
              </svg>
            </button>
            <h1>{{ moreTitle }}</h1>
          </div>
        </template>
      </header>

      <div v-if="morePage === 'menu'" class="more-settings">
        <div class="settings-group">
          <button
            class="setting-row entry-row"
            :aria-expanded="themeOpen"
            aria-label="主题色"
            @click="themeOpen = !themeOpen"
          >
            <div class="row-text">
              <span>主题色</span>
            </div>
            <svg
              class="entry-chevron"
              :class="{ open: themeOpen }"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.9"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M9 5l7 7-7 7" />
            </svg>
          </button>
          <div v-if="themeOpen" class="more-appearance">
            <div class="theme-list">
              <button
                v-for="item in THEMES"
                :key="item.name"
                class="theme-item"
                :class="{ active: settings.theme === item.name }"
                :aria-label="item.name"
                @click="settings.theme = item.name"
              >
                <span
                  class="theme-dot"
                  :style="{ background: `linear-gradient(135deg, ${item.primary}, ${item.primary2})` }"
                ></span>
                <span>{{ item.name }}</span>
              </button>
            </div>
          </div>
        </div>

        <div class="settings-group">
          <button
            class="setting-row entry-row"
            :aria-expanded="appearanceOpen"
            aria-label="外观"
            @click="appearanceOpen = !appearanceOpen"
          >
            <div class="row-text">
              <span>外观</span>
            </div>
            <svg
              class="entry-chevron"
              :class="{ open: appearanceOpen }"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.9"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M9 5l7 7-7 7" />
            </svg>
          </button>
          <div v-if="appearanceOpen" class="appearance-list more-appearance">
            <button
              v-for="option in appearanceOptions"
              :key="option.value"
              class="appearance-option"
              :class="{ active: settings.appearance === option.value }"
              @click="settings.appearance = option.value"
            >
              <span class="appearance-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                  <path :d="option.icon" />
                </svg>
              </span>
              <span class="appearance-copy">
                <strong>{{ option.label }}</strong>
              </span>
              <span class="appearance-check">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M5 12.5l4.2 4.2L19 7" />
                </svg>
              </span>
            </button>
          </div>
        </div>

        <div class="settings-group">
          <button class="setting-row entry-row" @click="morePage = 'storage'">
            <div class="row-text">
              <span>存储管理</span>
            </div>
            <svg class="entry-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <path d="M9 5l7 7-7 7" />
            </svg>
          </button>
        </div>

        <div class="settings-group">
          <button class="setting-row entry-row" @click="morePage = 'about'">
            <div class="row-text">
              <span>关于</span>
            </div>
            <svg class="entry-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <path d="M9 5l7 7-7 7" />
            </svg>
          </button>
        </div>
      </div>

      <div v-else-if="morePage === 'storage'" class="more-settings">
        <StoragePanel />
      </div>

      <div v-else class="more-settings">
        <div class="settings-group">
          <div class="setting-row">
            <div class="row-text">
              <span>应用名称</span>
              <small>AeroMindmap</small>
            </div>
          </div>
          <div class="setting-row">
            <div class="row-text">
              <span>版本</span>
              <small>0.1.0</small>
            </div>
          </div>
          <div class="setting-row">
            <div class="row-text">
              <span>数据存储</span>
              <small>本地保存</small>
            </div>
          </div>
          <div class="setting-row">
            <div class="row-text">
              <span>渲染方式</span>
              <small>自研 SVG</small>
            </div>
          </div>
        </div>

        <div class="settings-group about-notes">
          <p>已核查：导出文件只写入应用私有缓存目录用于系统分享，不会写入相册或公共下载目录；临时文件可在「存储管理」中清理。</p>
        </div>
      </div>
    </template>
  </div>

  <div v-if="selectMode" class="select-actions" role="toolbar" aria-label="批量操作">
    <span class="select-actions-count">已选 {{ selectedCount }} 项</span>
    <button class="new-doc-btn" @click="openBatchMove">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" />
        <path d="M12 10v6M9 13l3 3 3-3" />
      </svg>
      移动到…
    </button>
  </div>

  <nav class="home-tabbar" aria-label="主导航">
    <button :class="{ active: tab === 'files' }" @click="tab = 'files'">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
        <path d="M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" />
      </svg>
      <span>文件</span>
    </button>
    <button :class="{ active: tab === 'more' }" @click="tab = 'more'">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
        <circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none" />
      </svg>
      <span>更多</span>
    </button>
  </nav>

  <div v-if="menu.visible" class="popover-mask" @click="closeMenu"></div>
  <div v-if="menu.visible && menu.item" class="item-menu" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }" @click.stop>
    <template v-if="menu.item.kind === 'doc'">
      <button class="item-menu-btn" @click="exportItem(menu.item)">导出</button>
      <button class="item-menu-btn" @click="moveTarget(menu.item)">移动</button>
      <button class="item-menu-btn" @click="duplicateItem(menu.item)">创建副本</button>
      <button class="item-menu-btn" @click="openDetail(menu.item)">详情</button>
      <button class="item-menu-btn" @click="shareItem(menu.item)">分享</button>
      <div class="item-menu-sep"></div>
      <button class="item-menu-btn" @click="renameFromMenu(menu.item)">重命名</button>
      <button class="item-menu-btn danger" @click="deleteFromMenu(menu.item)">删除</button>
    </template>
    <template v-else>
      <button class="item-menu-btn" @click="exportFolder(menu.item)">导出</button>
      <button class="item-menu-btn" @click="moveTarget(menu.item)">移动</button>
      <button class="item-menu-btn" @click="duplicateItem(menu.item)">创建副本</button>
      <button class="item-menu-btn" @click="openDetail(menu.item)">详情</button>
      <div class="item-menu-sep"></div>
      <button class="item-menu-btn" @click="renameFromMenu(menu.item)">重命名</button>
      <button class="item-menu-btn danger" @click="deleteFromMenu(menu.item)">删除</button>
    </template>
  </div>

  <div v-if="moveSheetOpen" class="sheet-mask" @click.self="closeMoveSheet">
    <section class="settings-sheet move-sheet" role="dialog" :aria-label="moveSheetTitle">
      <div class="sheet-grabber"></div>
      <header class="sheet-head">
        <h2>{{ moveSheetTitle }}</h2>
        <button class="icon-btn" aria-label="关闭" @click="closeMoveSheet">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </header>
      <div class="sheet-body move-body">
        <button class="move-choice" @click="confirmMove(null)">根目录</button>
        <div
          v-for="folder in folderChoices"
          :key="folder.id"
          class="move-row"
          :style="{ paddingLeft: `${folder.depth * 16}px` }"
        >
          <button
            class="move-choice"
            :disabled="folder.disabled"
            :title="folder.disabled ? '不能移动到自身或子目录' : folder.title"
            @click="confirmMove(folder.id)"
          >
            {{ folder.title }}
            <small v-if="folder.disabled" class="move-choice-hint">不可选</small>
          </button>
          <button
            v-if="folder.hasChildren"
            class="move-toggle"
            :class="{ collapsed: collapsedFolders.has(folder.id) }"
            :aria-label="collapsedFolders.has(folder.id) ? '展开子目录' : '收起子目录'"
            :aria-expanded="!collapsedFolders.has(folder.id)"
            @click.stop="toggleFolder(folder.id)"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M6 15l6-6 6 6" />
            </svg>
          </button>
        </div>
        <p v-if="moveError" class="move-error">{{ moveError }}</p>
      </div>
    </section>
  </div>

  <ConfirmDialog
    v-if="pendingDelete"
    :title="deleteTitle"
    :message="deleteMessage"
    :busy="deleting"
    :error="deleteError"
    @cancel="cancelDelete"
    @confirm="confirmDelete"
  />

  <FolderExportSheet
    v-if="folderExportItem"
    :folder="folderExportItem.data"
    :docs="folderExportDocs"
    @close="folderExportItem = null"
  />

  <ItemDetailSheet v-if="detailItem" :item="detailItem" @close="detailItem = null" />
</template>
