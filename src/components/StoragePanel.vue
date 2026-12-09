<script setup>
import { computed, onMounted, ref } from 'vue'
import { settings, state } from '../store/mindmap'
import { clearAppCache, formatBytes, scanStorage } from '../utils/storage'

const scanning = ref(true)
const percent = ref(0)
const progressLabel = ref('准备扫描…')
const result = ref(null)
const clearing = ref(false)
const notice = ref('')
const error = ref('')

const totalText = computed(() => formatBytes(result.value?.totalBytes || 0))

const categories = computed(() => {
  const data = result.value
  if (!data) return []
  const total = data.totalBytes || 1
  return [
    {
      key: 'app',
      label: '应用本身',
      bytes: data.appBytes,
      hint: data.appNote,
      ratio: data.appBytes ? Math.min(100, (data.appBytes / total) * 100) : 0,
    },
    { key: 'docs', label: '文档', bytes: data.docsBytes, hint: `${data.docCount} 个导图` },
    { key: 'thumbs', label: '缩略图', bytes: data.thumbBytes, hint: '首页实时渲染，无落盘缓存' },
    { key: 'cache', label: '缓存', bytes: data.cacheBytes, hint: `${data.cacheFiles} 个缓存文件/历史版本` },
    { key: 'other', label: '其他', bytes: data.otherBytes, hint: '设置、文件夹、旧版遗留与临时文件' },
  ].map((item) => ({ ...item, ratio: Math.min(100, (item.bytes / total) * 100) }))
})

const cacheCleanable = computed(
  () => !!result.value && (result.value.cacheBytes > 0 || result.value.legacyKeys > 0)
)

async function scan() {
  scanning.value = true
  error.value = ''
  percent.value = 0
  progressLabel.value = '准备扫描…'
  try {
    result.value = await scanStorage({
      docs: state.docs,
      folders: state.folders,
      settings,
      onProgress: ({ percent: value, label }) => {
        percent.value = value
        progressLabel.value = label
      },
    })
  } catch (scanError) {
    error.value = scanError?.message || '扫描失败，请重试'
  } finally {
    scanning.value = false
  }
}

async function clearCache() {
  if (clearing.value || scanning.value) return
  clearing.value = true
  notice.value = ''
  error.value = ''
  try {
    const removed = await clearAppCache()
    await scan()
    const parts = []
    if (removed.removedFiles) parts.push(`${removed.removedFiles} 个缓存文件`)
    if (removed.removedVersions) parts.push(`${removed.removedVersions} 个历史版本`)
    if (removed.removedKeys) parts.push(`${removed.removedKeys} 项旧版遗留`)
    notice.value = parts.length
      ? `已清理 ${parts.join('、')}，释放 ${formatBytes(removed.removedBytes)}`
      : '当前没有可清理的缓存'
  } catch (clearError) {
    error.value = clearError?.message || '清理失败，请重试'
  } finally {
    clearing.value = false
  }
}

onMounted(scan)
</script>

<template>
  <div class="storage-panel">
    <div v-if="scanning" class="storage-scan-card">
      <div class="storage-scan-title">
        <span>{{ progressLabel }}</span>
        <strong>{{ percent }}%</strong>
      </div>
      <div class="storage-progress" role="progressbar" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100">
        <i :style="{ width: `${percent}%` }"></i>
      </div>
      <p>正在扫描应用私有存储，请稍候…</p>
    </div>

    <template v-else-if="result">
      <div class="storage-total-card">
        <span>本地私有存储总占用</span>
        <strong>{{ totalText }}</strong>
        <small>文档与图片附件均保存在应用内部，不写入公共目录</small>
      </div>

      <div class="settings-group storage-list">
        <div v-for="item in categories" :key="item.key" class="storage-row">
          <div class="storage-row-head">
            <span class="storage-row-label">{{ item.label }}</span>
            <span class="storage-row-bytes">
              {{ item.bytes == null ? '—' : formatBytes(item.bytes) }}
            </span>
          </div>
          <div v-if="item.bytes != null" class="storage-bar"><i :class="item.key" :style="{ width: `${item.ratio}%` }"></i></div>
          <small class="storage-row-hint">{{ item.hint }}</small>
        </div>

        <div class="storage-cache-action">
          <div class="storage-cache-text">
            <span>清理缓存与旧版遗留</span>
            <small>清理导出临时文件与旧版本遗留数据，不会删除任何导图文档</small>
          </div>
          <button class="ghost-btn danger-ghost" :disabled="clearing || !cacheCleanable" @click="clearCache">
            {{ clearing ? '清理中…' : '清理' }}
          </button>
        </div>
      </div>

      <p v-if="notice" class="storage-notice">{{ notice }}</p>
    </template>

    <p v-if="error" class="storage-notice error">{{ error }}</p>
    <button v-if="error && !scanning" class="ghost-btn storage-retry" @click="scan">重新扫描</button>
  </div>
</template>
