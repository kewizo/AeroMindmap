<script setup>
import { computed, onMounted, ref } from 'vue'
import { Capacitor } from '@capacitor/core'
import { i18n, t } from '../i18n'
import { settings, state } from '../store/mindmap'
import { clearAppCache, formatBytes, scanStorage } from '../utils/storage'

const scanning = ref(true)
const percent = ref(0)
const progressLabel = ref(t('准备扫描…'))
const result = ref(null)
const clearing = ref(false)
const notice = ref('')
const error = ref('')
const isWeb = computed(() => !Capacitor.isNativePlatform())

const totalText = computed(() => formatBytes(result.value?.totalBytes || 0))

const categories = computed(() => {
  const data = result.value
  if (!data) return []
  const total = data.totalBytes || 1
  return [
    {
      key: 'app',
      label: t('应用本身'),
      bytes: data.appBytes,
      hint: t(data.appNote),
      ratio: data.appBytes ? Math.min(100, (data.appBytes / total) * 100) : 0,
    },
    {
      key: 'docs',
      label: t('文档'),
      bytes: data.docsBytes,
      hint: t('{n} 个导图', { n: data.docCount }),
    },
    {
      key: 'cache',
      label: t('缓存'),
      bytes: data.cacheBytes,
      hint: t('{n} 个缓存文件/历史版本', { n: data.cacheFiles }),
    },
    { key: 'other', label: t('其他'), bytes: data.otherBytes, hint: t('设置、文件夹、旧版遗留与临时文件') },
  ].map((item) => ({ ...item, ratio: Math.min(100, (item.bytes / total) * 100) }))
})

const cacheCleanable = computed(
  () => !!result.value && (result.value.cacheBytes > 0 || result.value.legacyKeys > 0)
)

function localizeProgress(label) {
  const match = /^正在统计文档 (\d+)\/(\d+)$/.exec(label || '')
  if (match) return t('正在统计文档 {done}/{total}', { done: match[1], total: match[2] })
  return t(label)
}

async function scan() {
  scanning.value = true
  error.value = ''
  percent.value = 0
  progressLabel.value = t('准备扫描…')
  try {
    result.value = await scanStorage({
      docs: state.docs,
      folders: state.folders,
      settings,
      onProgress: ({ percent: value, label }) => {
        percent.value = value
        progressLabel.value = localizeProgress(label)
      },
    })
  } catch (scanError) {
    error.value = t(scanError?.message || '扫描失败，请重试')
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
    if (removed.removedFiles) parts.push(t('{n} 个缓存文件', { n: removed.removedFiles }))
    if (removed.removedVersions) parts.push(t('{n} 个历史版本', { n: removed.removedVersions }))
    if (removed.removedKeys) parts.push(t('{n} 项旧版遗留', { n: removed.removedKeys }))
    const joined = parts.join(i18n.lang === 'en' ? ', ' : '、')
    notice.value = parts.length
      ? t('已清理 {parts}，释放 {size}', { parts: joined, size: formatBytes(removed.removedBytes) })
      : t('当前没有可清理的缓存')
  } catch (clearError) {
    error.value = t(clearError?.message || '清理失败，请重试')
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
      <p>{{ t('正在扫描应用私有存储，请稍候…') }}</p>
    </div>

    <template v-else-if="result">
      <div v-if="isWeb" class="storage-web-notice">
        <strong>{{ t('数据保存在此浏览器本地') }}</strong>
        <small>{{ t('清理浏览器站点数据、换用其他域名或卸载 PWA 都会丢失文档；建议定期在文档菜单导出备份。') }}</small>
      </div>

      <div class="storage-total-card">
        <span>{{ t('本地私有存储总占用') }}</span>
        <strong>{{ totalText }}</strong>
        <small>{{ t('文档与图片附件均保存在应用内部，不写入公共目录') }}</small>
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
            <span>{{ t('清理缓存与旧版遗留') }}</span>
            <small>{{ t('清理导出临时文件与旧版本遗留数据，不会删除任何导图文档') }}</small>
          </div>
          <button class="ghost-btn danger-ghost" :disabled="clearing || !cacheCleanable" @click="clearCache">
            {{ clearing ? t('清理中…') : t('清理') }}
          </button>
        </div>
      </div>

      <p v-if="notice" class="storage-notice">{{ notice }}</p>
    </template>

    <p v-if="error" class="storage-notice error">{{ error }}</p>
    <button v-if="error && !scanning" class="ghost-btn storage-retry" @click="scan">{{ t('重新扫描') }}</button>
  </div>
</template>
