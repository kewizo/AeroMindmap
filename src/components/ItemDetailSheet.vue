<script setup>
import { computed, onMounted, ref } from 'vue'
import { t } from '../i18n'
import { folderPath, state } from '../store/mindmap'
import { formatBytes, jsonBytes } from '../utils/storage'

const props = defineProps({
  item: { type: Object, required: true },
})
const emit = defineEmits(['close'])

const sizeText = ref(t('计算中…'))
const sizeDetail = ref('')
const failed = ref(false)

const title = computed(
  () => props.item.data.title || (props.item.kind === 'folder' ? t('新建文件夹') : t('未命名导图'))
)

const folderId = computed(() =>
  props.item.kind === 'folder' ? props.item.data.parentId || null : props.item.data.folderId || null
)

const location = computed(() => {
  const chain = folderPath(folderId.value).map((folder) => folder.title)
  return [...chain, title.value].join(' / ')
})

const typeText = computed(() => {
  if (props.item.kind === 'folder') return t('文件夹')
  return props.item.data.mode === 'outline' ? t('大纲文档') : t('思维导图')
})

const recordPath = computed(
  () =>
    `${t('应用私有数据库（WebView IndexedDB）')} › aeromindmap › ${
      props.item.kind === 'folder' ? 'folders' : 'documents'
    } › ${props.item.id}`
)

const modifiedText = computed(() => {
  const stamp =
    props.item.data.updatedAt ||
    props.item.data.createdAt ||
    Date.now()
  const date = new Date(stamp)
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`
})

function descendantFolderIds(id) {
  const ids = new Set([id])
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
  return ids
}

onMounted(async () => {
  // 先让弹层完成绘制，再开始统计，避免打开瞬间卡顿。
  await new Promise((resolve) => setTimeout(resolve, 30))
  try {
    if (props.item.kind === 'doc') {
      sizeText.value = formatBytes(jsonBytes(props.item.data))
      sizeDetail.value = t('含文字、图片与表格附件')
      return
    }
    const ids = descendantFolderIds(props.item.id)
    const docs = state.docs.filter((doc) => ids.has(doc.folderId))
    if (!docs.length) {
      sizeText.value = formatBytes(0)
      sizeDetail.value = t('文件夹内暂无文件')
      return
    }
    let bytes = 0
    for (let index = 0; index < docs.length; index += 1) {
      bytes += jsonBytes(docs[index])
      if (index % 4 === 0 || index === docs.length - 1) {
        sizeText.value = t('计算中… {done}/{total}', { done: index + 1, total: docs.length })
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
    }
    sizeText.value = formatBytes(bytes)
    sizeDetail.value = t('递归统计 {n} 个文件', { n: docs.length })
  } catch {
    failed.value = true
    sizeText.value = t('统计失败')
  }
})
</script>

<template>
  <div class="sheet-mask" @click.self="emit('close')">
    <section class="settings-sheet detail-sheet" role="dialog" :aria-label="t('详情')">
      <div class="sheet-grabber"></div>
      <header class="sheet-head">
        <h2>{{ t('详情') }}</h2>
        <button class="icon-btn" :aria-label="t('关闭详情')" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </header>
      <div class="sheet-body">
        <div class="settings-group">
          <div class="detail-row">
            <span>{{ t('名称') }}</span>
            <strong>{{ title }}</strong>
          </div>
          <div class="detail-row">
            <span>{{ t('类型') }}</span>
            <strong>{{ typeText }}</strong>
          </div>
          <div class="detail-row">
            <span>{{ t('大小') }}</span>
            <strong :class="{ 'detail-error': failed }">{{ sizeText }}</strong>
          </div>
          <div v-if="sizeDetail" class="detail-row detail-note">
            <span></span>
            <small>{{ sizeDetail }}</small>
          </div>
          <div class="detail-row">
            <span>{{ t('位置') }}</span>
            <strong class="detail-path">{{ location }}</strong>
          </div>
          <div class="detail-row">
            <span>{{ t('修改时间') }}</span>
            <strong>{{ modifiedText }}</strong>
          </div>
        </div>
        <div class="settings-group detail-storage">
          <div class="detail-row detail-storage-row">
            <span>{{ t('存储位置') }}</span>
            <strong class="detail-path">{{ recordPath }}</strong>
          </div>
          <p class="detail-hint">{{ t('数据保存在应用私有存储中，卸载 APP 会一并清除。') }}</p>
        </div>
      </div>
    </section>
  </div>
</template>
