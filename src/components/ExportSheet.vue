<script setup>
import { ref } from 'vue'
import { exportMarkdown, exportPdf, exportPng, exportTxt } from '../utils/export'

const emit = defineEmits(['close'])
const busy = ref('')
const status = ref('')
const isError = ref(false)

const STATUS = {
  png: 'PNG 已导出',
  md: 'Markdown 已导出',
  pdf: 'PDF 已导出',
  txt: 'TXT 已导出',
}

async function run(kind) {
  if (busy.value) return
  busy.value = kind
  status.value = ''
  isError.value = false
  try {
    if (kind === 'png') await exportPng()
    else if (kind === 'md') await exportMarkdown()
    else if (kind === 'pdf') await exportPdf()
    else await exportTxt()
    status.value = STATUS[kind] || '已导出'
  } catch (error) {
    isError.value = true
    status.value = error?.message || '导出失败'
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <div class="sheet-mask" @click.self="emit('close')">
    <section class="settings-sheet" role="dialog" aria-label="导出">
      <div class="sheet-grabber"></div>
      <header class="sheet-head">
        <h2>导出</h2>
        <button class="icon-btn" aria-label="关闭导出" @click="emit('close')">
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
              <strong>PNG 图片{{ busy === 'png' ? ' · 导出中…' : '' }}</strong>
            </span>
            <svg class="export-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 4v12M7 11l5 5 5-5M5 20h14" />
            </svg>
          </button>

          <button class="export-item" :disabled="!!busy" @click="run('md')">
            <span class="export-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="4" width="18" height="16" rx="3" />
                <path d="M7 15V9l2.5 3L12 9v6M16.5 9v6M14.5 13.5L16.5 15l2-1.5" />
              </svg>
            </span>
            <span class="export-text">
              <strong>Markdown{{ busy === 'md' ? ' · 导出中…' : '' }}</strong>
            </span>
            <svg class="export-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 4v12M7 11l5 5 5-5M5 20h14" />
            </svg>
          </button>

          <button class="export-item" :disabled="!!busy" @click="run('pdf')">
            <span class="export-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
                <path d="M14 3v5h5M9 13h6M9 17h4" />
              </svg>
            </span>
            <span class="export-text">
              <strong>PDF 文档{{ busy === 'pdf' ? ' · 导出中…' : '' }}</strong>
            </span>
          </button>

          <button class="export-item" :disabled="!!busy" @click="run('txt')">
            <span class="export-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
                <path d="M14 3v5h5M8.5 13h7M8.5 17h7" />
              </svg>
            </span>
            <span class="export-text">
              <strong>纯文本 TXT{{ busy === 'txt' ? ' · 导出中…' : '' }}</strong>
            </span>
          </button>
        </div>

        <div v-if="status" class="export-status" :class="{ error: isError }">{{ status }}</div>
      </div>
    </section>
  </div>
</template>
