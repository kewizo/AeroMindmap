<script setup>
import { computed, onMounted, ref } from 'vue'
import LayoutPreview from './LayoutPreview.vue'
import { LAYOUT_OPTIONS } from '../model/layoutPresets'
import { t } from '../i18n'
import { clickStep, pressStep } from '../utils/stepPress'
import { getDocumentVersions, restoreDocumentVersion, settings, state } from '../store/mindmap'

const emit = defineEmits(['close', 'export'])

const docSettings = computed(() => state.doc?.settings || {})
const historyOpen = ref(false)
const versions = ref([])
const versionsLoading = ref(false)
const restoreConfirmId = ref('')
const restoringId = ref('')
const historyNotice = ref('')

function formatVersionTime(timestamp) {
  if (!timestamp) return ''
  const date = new Date(timestamp)
  const pad = (value) => String(value).padStart(2, '0')
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  return t('{m}月{d}日 {time}', { m: date.getMonth() + 1, d: date.getDate(), time })
}

async function loadVersions() {
  if (!state.doc?.id) return
  versionsLoading.value = true
  try {
    versions.value = await getDocumentVersions(state.doc.id)
  } catch {
    versions.value = []
  } finally {
    versionsLoading.value = false
  }
}

function toggleHistory() {
  historyOpen.value = !historyOpen.value
  restoreConfirmId.value = ''
  historyNotice.value = ''
  if (historyOpen.value) loadVersions()
}

async function restoreVersion(version) {
  if (restoringId.value) return
  if (restoreConfirmId.value !== version.id) {
    restoreConfirmId.value = version.id
    return
  }
  restoringId.value = version.id
  historyNotice.value = ''
  try {
    const restored = await restoreDocumentVersion(version.id)
    historyNotice.value = restored ? t('已还原到该历史版本') : t('还原失败，文件可能已切换')
    restoreConfirmId.value = ''
    await loadVersions()
  } catch {
    historyNotice.value = t('还原失败，请重试')
  } finally {
    restoringId.value = ''
  }
}

onMounted(loadVersions)

function stepGap(key, delta) {
  const current = Number(docSettings.value[key]) || 0
  docSettings.value[key] = Math.max(-12, Math.min(48, current + delta))
}

function resetGap(key) {
  docSettings.value[key] = 0
}


const layoutOptions = computed(() =>
  LAYOUT_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))
)

const edgeOptions = computed(() => [
  { value: 'curve', label: t('曲线') },
  { value: 'straight', label: t('直线') },
  { value: 'polyline', label: t('折线') },
])

const backgroundOptions = computed(() => [
  { value: 'dots', label: t('点阵') },
  { value: 'grid', label: t('网格') },
  { value: 'plain', label: t('纯色') },
])

const colorModeOptions = computed(() => [
  { value: 'color', label: t('彩色') },
  { value: 'solid', label: t('纯色') },
])
</script>

<template>
  <div class="sheet-mask" @click.self="emit('close')">
    <section class="settings-sheet doc-settings" role="dialog" :aria-label="t('文档设置')">
      <div class="sheet-grabber"></div>
      <header class="sheet-head">
        <h2>{{ t('文档设置') }}</h2>
        <button class="icon-btn" :aria-label="t('关闭文档设置')" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </header>

      <div class="sheet-body">
        <div class="settings-group">
          <div class="settings-label">{{ t('导图样式') }}</div>
          <div class="style-picker">
            <div class="layout-card-grid">
              <button
                v-for="option in layoutOptions"
                :key="option.value"
                class="layout-card"
                :class="{ active: docSettings.layout === option.value }"
                @click="docSettings.layout = option.value"
              >
                <span class="layout-preview" aria-hidden="true">
                  <LayoutPreview :value="option.value" />
                </span>
                <span class="layout-card-label">{{ option.label }}</span>
              </button>
            </div>
          </div>
        </div>

        <div class="settings-group">
          <div class="settings-label">{{ t('连线') }}</div>
          <div class="layout-card-grid edge-card-grid">
            <button
              v-for="option in edgeOptions"
              :key="option.value"
              class="layout-card"
              :class="{ active: docSettings.edge === option.value }"
              :title="option.label"
              :aria-label="option.label"
              @click="docSettings.edge = option.value"
            >
              <span class="layout-preview" aria-hidden="true">
                <LayoutPreview edge :value="option.value" />
              </span>
            </button>
          </div>
        </div>

        <div class="settings-group">
          <div class="setting-row color-mode-row">
            <div class="settings-label color-mode-label">{{ t('长内容自动换行') }}</div>
            <button
              class="switch"
              :class="{ on: settings.wrapLines !== false }"
              role="switch"
              :aria-checked="settings.wrapLines !== false"
              :aria-label="t('长内容自动换行')"
              @click="settings.wrapLines = settings.wrapLines === false"
            >
              <i></i>
            </button>
          </div>
        </div>

        <div class="settings-group">
          <div class="settings-label">{{ t('画布背景') }}</div>
          <div class="segmented">
            <button
              v-for="option in backgroundOptions"
              :key="option.value"
              :class="{ active: docSettings.background === option.value }"
              @click="docSettings.background = option.value"
            >
              {{ option.label }}
            </button>
          </div>
        </div>

        <div class="settings-group">
          <div class="setting-row">
            <div class="settings-label color-mode-label">{{ t('水平间距') }}</div>
            <div class="gap-actions">
              <button
                class="gap-reset"
                :disabled="(docSettings.hGap || 0) === 0"
                @click="resetGap('hGap')"
              >{{ t('恢复默认') }}</button>
              <div class="stepper">
                <button
                  :disabled="(docSettings.hGap || 0) <= -12"
                  :aria-label="t('减小水平间距')"
                  @pointerdown.prevent="pressStep($event, () => stepGap('hGap', -4), { batch: false })"
                  @click="clickStep($event, () => stepGap('hGap', -4), { batch: false })"
                >−</button>
                <em>{{ docSettings.hGap || 0 }}px</em>
                <button
                  :disabled="(docSettings.hGap || 0) >= 48"
                  :aria-label="t('增大水平间距')"
                  @pointerdown.prevent="pressStep($event, () => stepGap('hGap', 4), { batch: false })"
                  @click="clickStep($event, () => stepGap('hGap', 4), { batch: false })"
                >+</button>
              </div>
            </div>
          </div>
          <div class="setting-row">
            <div class="settings-label color-mode-label">{{ t('垂直间距') }}</div>
            <div class="gap-actions">
              <button
                class="gap-reset"
                :disabled="(docSettings.vGap || 0) === 0"
                @click="resetGap('vGap')"
              >{{ t('恢复默认') }}</button>
              <div class="stepper">
                <button
                  :disabled="(docSettings.vGap || 0) <= -12"
                  :aria-label="t('减小垂直间距')"
                  @pointerdown.prevent="pressStep($event, () => stepGap('vGap', -4), { batch: false })"
                  @click="clickStep($event, () => stepGap('vGap', -4), { batch: false })"
                >−</button>
                <em>{{ docSettings.vGap || 0 }}px</em>
                <button
                  :disabled="(docSettings.vGap || 0) >= 48"
                  :aria-label="t('增大垂直间距')"
                  @pointerdown.prevent="pressStep($event, () => stepGap('vGap', 4), { batch: false })"
                  @click="clickStep($event, () => stepGap('vGap', 4), { batch: false })"
                >+</button>
              </div>
            </div>
          </div>
        </div>

        <div class="settings-group">
          <div class="setting-row color-mode-row">
            <div class="settings-label color-mode-label">{{ t('色彩模式') }}</div>
            <div class="segmented color-mode-segmented">
              <button
                v-for="option in colorModeOptions"
                :key="option.value"
                :class="{ active: (docSettings.colorMode || 'color') === option.value }"
                @click="docSettings.colorMode = option.value"
              >
                {{ option.label }}
              </button>
            </div>
          </div>
        </div>

        <div class="settings-group">
          <button class="setting-row entry-row" :aria-expanded="historyOpen" @click="toggleHistory">
            <div class="row-text">
              <span>{{ t('历史版本') }}</span>
              <small>{{ t('自动保留最近 3 个打开前版本') }}</small>
            </div>
            <svg
              class="entry-chevron"
              :class="{ open: historyOpen }"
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
          <div v-if="historyOpen" class="version-list">
            <p v-if="versionsLoading" class="version-empty">{{ t('正在读取历史版本…') }}</p>
            <p v-else-if="!versions.length" class="version-empty">{{ t('暂无历史版本，再次打开该文件后会自动缓存。') }}</p>
            <div v-for="version in versions" :key="version.id" class="version-row">
              <div class="version-meta">
                <strong>{{ version.title || t('未命名导图') }}</strong>
                <small>{{ formatVersionTime(version.createdAt) }} · {{ t('{n} 个节点', { n: version.nodeCount || 0 }) }}</small>
              </div>
              <button
                class="ghost-btn version-restore"
                :class="{ danger: restoreConfirmId === version.id }"
                :disabled="!!restoringId"
                @click="restoreVersion(version)"
              >
                {{ restoringId === version.id ? t('还原中…') : restoreConfirmId === version.id ? t('确认还原') : t('还原') }}
              </button>
            </div>
            <p v-if="historyNotice" class="version-notice">{{ historyNotice }}</p>
          </div>
        </div>

        <div class="settings-group">
          <button class="setting-row entry-row" @click="emit('export')">
            <div class="row-text"><span>{{ t('导出') }}</span></div>
            <svg
              class="entry-chevron"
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
        </div>
      </div>
    </section>
  </div>
</template>
