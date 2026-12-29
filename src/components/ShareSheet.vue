<script setup>
import { ref } from 'vue'
import { t } from '../i18n'
import { sharePdf, sharePng } from '../utils/export'

const emit = defineEmits(['close'])
const busy = ref('')
const status = ref('')
const isError = ref(false)

async function run(kind) {
  if (busy.value) return
  busy.value = kind
  status.value = ''
  isError.value = false
  try {
    const result = kind === 'png' ? await sharePng() : await sharePdf()
    if (result?.cancelled) return
    status.value = result?.downloaded ? t('文件已下载，请手动发送') : t('已打开系统分享')
  } catch (error) {
    if (/cancel/i.test(error?.message || '')) return
    isError.value = true
    status.value = t(error?.message || '分享失败')
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <div class="sheet-mask" @click.self="emit('close')">
    <section class="settings-sheet" role="dialog" :aria-label="t('分享')">
      <div class="sheet-grabber"></div>
      <header class="sheet-head">
        <h2>{{ t('分享') }}</h2>
        <button class="icon-btn" :aria-label="t('关闭分享')" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </header>

      <div class="sheet-body">
        <div class="settings-group">
          <button class="export-item" :disabled="!!busy" @click="run('png')">
            <span class="export-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="3" />
                <circle cx="8.5" cy="8.5" r="1.6" />
                <path d="M21 15.5l-4.5-4.5L7 20" />
              </svg>
            </span>
            <span class="export-text">
              <strong>{{ t('PNG 图片') }}{{ busy === 'png' ? ' · ' + t('生成中…') : '' }}</strong>
            </span>
          </button>

          <button class="export-item" :disabled="!!busy" @click="run('pdf')">
            <span class="export-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
                <path d="M14 3v5h5M9 13h6M9 17h4" />
              </svg>
            </span>
            <span class="export-text">
              <strong>{{ t('PDF 文档') }}{{ busy === 'pdf' ? ' · ' + t('生成中…') : '' }}</strong>
            </span>
          </button>
        </div>

        <div v-if="status" class="export-status" :class="{ error: isError }">{{ status }}</div>
      </div>
    </section>
  </div>
</template>
