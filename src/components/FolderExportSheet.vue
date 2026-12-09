<script setup>
import { computed, ref } from 'vue'
import { t } from '../i18n'
import { exportFolderZip } from '../utils/export'

const props = defineProps({
  folder: { type: Object, required: true },
  docs: { type: Array, default: () => [] },
})

const emit = defineEmits(['close'])
const busy = ref('')
const status = ref('')
const isError = ref(false)
const progress = ref({ done: 0, total: 0, title: '' })

const formats = computed(() => [
  { value: 'png', label: t('PNG 图片'), hint: t('逐张导出为图片') },
  { value: 'pdf', label: t('PDF 文档'), hint: t('逐份导出为 PDF') },
  { value: 'md', label: 'Markdown', hint: t('保留层级文本') },
  { value: 'txt', label: t('纯文本 TXT'), hint: t('纯文本大纲') },
])

function close() {
  if (!busy.value) emit('close')
}

async function run(format) {
  if (busy.value) return
  busy.value = format
  status.value = ''
  isError.value = false
  progress.value = { done: 0, total: props.docs.length, title: '' }
  try {
    const result = await exportFolderZip({
      folderName: props.folder.title,
      docs: props.docs,
      format,
      onProgress: (value) => {
        progress.value = value
      },
    })
    status.value = result.shared
      ? t('{filename} 已生成，已打开系统分享', { filename: result.filename })
      : t('{filename} 已生成并开始下载', { filename: result.filename })
  } catch (error) {
    isError.value = true
    status.value = t(error?.message || '导出失败')
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <div class="sheet-mask" @click.self="close">
    <section class="settings-sheet" role="dialog" :aria-label="t('导出文件夹')">
      <div class="sheet-grabber"></div>
      <header class="sheet-head">
        <h2>{{ t('导出文件夹') }}</h2>
        <button class="icon-btn" :aria-label="t('关闭导出文件夹')" :disabled="!!busy" @click="close">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </header>

      <div class="sheet-body">
        <div class="settings-group">
          <div class="settings-label">
            <span>{{ folder.title }}</span>
            <small>{{ t('{n} 个文件 · 打包为 zip', { n: docs.length }) }}</small>
          </div>
          <button
            v-for="item in formats"
            :key="item.value"
            class="export-item"
            :disabled="!!busy"
            @click="run(item.value)"
          >
            <span class="export-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <rect x="4" y="4" width="16" height="16" rx="3" />
                <path d="M8 9h8M8 13h8M8 17h5" />
              </svg>
            </span>
            <span class="export-text">
              <strong>{{ item.label }}{{ busy === item.value ? ' · ' + t('生成中…') : '' }}</strong>
              <small>{{ item.hint }}</small>
            </span>
          </button>
        </div>

        <div v-if="busy" class="export-status">
          {{ t('正在生成 {done}/{total}', { done: progress.done, total: progress.total }) }}
          <template v-if="progress.title"> · {{ progress.title }}</template>
        </div>
        <div v-else-if="status" class="export-status" :class="{ error: isError }">{{ status }}</div>
      </div>
    </section>
  </div>
</template>
