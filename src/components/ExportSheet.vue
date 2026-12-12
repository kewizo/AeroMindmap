<script setup>
import { computed, ref } from 'vue'
import { t } from '../i18n'
import { state } from '../store/mindmap'
import { exportMarkdown, exportPdf, exportPng, exportTxt, exportXmind } from '../utils/export'

const emit = defineEmits(['close'])
const busy = ref('')
const status = ref('')
const isError = ref(false)
const pngScale = ref(0)
// 清晰度收成一个按钮：点开弹层再选倍率，避免一排放 10 个按钮。
const scaleOpen = ref(false)

const scales = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]

// 节点越多，导出所需的像素密度越高；给出推荐倍率并作为默认值。
const nodeCount = computed(() => {
  let total = 0
  const walk = (node) => {
    total += 1
    for (const child of node?.children || []) walk(child)
  }
  if (state.doc?.root) walk(state.doc.root)
  return total
})

const recommendedScale = computed(() => {
  const count = nodeCount.value
  if (count > 320) return 10
  if (count > 180) return 8
  if (count > 90) return 6
  if (count > 40) return 4
  return 3
})

const effectiveScale = computed(() => pngScale.value || recommendedScale.value)

const formats = computed(() => [
  {
    value: 'png',
    label: t('PNG 图片'),
    hint: t('按所选倍率重新绘制'),
    icon: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm2 12 3.6-4.2 2.7 3.1 2.1-2.3L19 17M8.5 8.5h.01',
  },
  {
    value: 'pdf',
    label: t('PDF 文档'),
    hint: t('矢量输出，放大不模糊'),
    icon: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Zm0 0v5h5M9 13h6M9 17h4',
  },
  {
    value: 'xmind',
    label: 'XMind',
    hint: t('Zen/2020+ 格式'),
    icon: 'M12 4a2.2 2.2 0 1 1 0 4.4A2.2 2.2 0 0 1 12 4Zm-6 11.6a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4Zm12 0a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4ZM10.4 8.3 7.2 15M13.6 8.3 16.8 15',
  },
  {
    value: 'md',
    label: 'Markdown',
    hint: t('保留层级文本'),
    icon: 'M3 6h18v12H3Zm3.5 8V10l2 2.2 2-2.2v4M16 10v4M14 12.5l2 2 2-2',
  },
  {
    value: 'txt',
    label: t('纯文本 TXT'),
    hint: t('纯文本大纲'),
    icon: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Zm0 0v5h5M8.5 13h7M8.5 17h7',
  },
])

const STATUS = {
  png: () => t('PNG 已导出（{scale}x）', { scale: effectiveScale.value }),
  pdf: () => t('PDF 已导出（矢量）'),
  xmind: () => t('XMind 已导出'),
  md: () => t('Markdown 已导出'),
  txt: () => t('TXT 已导出'),
}

async function run(kind) {
  if (busy.value) return
  busy.value = kind
  status.value = ''
  isError.value = false
  try {
    if (kind === 'png') await exportPng(effectiveScale.value)
    else if (kind === 'pdf') await exportPdf()
    else if (kind === 'xmind') await exportXmind()
    else if (kind === 'md') await exportMarkdown()
    else await exportTxt()
    status.value = STATUS[kind]?.() || t('已导出')
  } catch (error) {
    isError.value = true
    status.value = t(error?.message || '导出失败')
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <div class="sheet-mask" @click.self="emit('close')">
    <section class="settings-sheet export-sheet" role="dialog" :aria-label="t('导出')">
      <div class="sheet-grabber"></div>
      <header class="sheet-head">
        <h2>{{ t('导出') }}</h2>
        <button class="icon-btn" :aria-label="t('关闭导出')" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </header>

      <div class="sheet-body">
        <div class="settings-group export-options">
          <div class="export-option-row">
            <div class="export-option-label">
              <span>{{ t('PNG 清晰度') }}</span>
              <small>{{ t('当前 {count} 个节点，推荐 {scale}x 清晰度', { count: nodeCount, scale: recommendedScale }) }}</small>
            </div>
            <div class="export-scale-picker">
              <button
                class="export-scale-trigger"
                :aria-expanded="scaleOpen"
                :aria-label="t('PNG 清晰度')"
                @click="scaleOpen = !scaleOpen"
              >
                <span>{{ effectiveScale }}x</span>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M6 9.5l6 6 6-6" />
                </svg>
              </button>
              <div v-if="scaleOpen" class="popover-mask" @click="scaleOpen = false"></div>
              <div v-if="scaleOpen" class="export-scale-menu" role="menu" :aria-label="t('PNG 清晰度')">
                <button
                  v-for="scale in scales"
                  :key="scale"
                  class="export-scale-item"
                  :class="{ active: effectiveScale === scale }"
                  @click="pngScale = scale; scaleOpen = false"
                >
                  <span>{{ scale }}x</span>
                  <em v-if="scale === recommendedScale">{{ t('推荐') }}</em>
                </button>
              </div>
            </div>
          </div>
          <div class="export-option-row">
            <div class="export-option-label">
              <span>{{ t('PDF 清晰度') }}</span>
              <small>{{ t('文字、连线与节点均为矢量，放大不糊') }}</small>
            </div>
            <span class="export-badge">{{ t('矢量无损') }}</span>
          </div>
        </div>

        <div class="settings-group">
          <div class="export-section-title">{{ t('导出为') }}</div>
          <div class="export-grid">
            <button
              v-for="item in formats"
              :key="item.value"
              class="export-card"
              :disabled="!!busy"
              @click="run(item.value)"
            >
              <span class="export-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                  <path :d="item.icon" />
                </svg>
              </span>
              <span class="export-card-text">
                <strong>{{ item.label }}{{ busy === item.value ? ' · ' + t('导出中…') : '' }}</strong>
                <small>{{ item.hint }}</small>
              </span>
            </button>
          </div>
        </div>

        <div v-if="status" class="export-status" :class="{ error: isError }">{{ status }}</div>
      </div>
    </section>
  </div>
</template>
