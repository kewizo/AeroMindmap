<script setup>
import { computed, onMounted, ref } from 'vue'
import LayoutPreview from './LayoutPreview.vue'
import { LAYOUT_OPTIONS } from '../model/layoutPresets'
import { getDocumentVersions, restoreDocumentVersion, state } from '../store/mindmap'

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
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`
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
    historyNotice.value = restored ? '已还原到该历史版本' : '还原失败，文件可能已切换'
    restoreConfirmId.value = ''
    await loadVersions()
  } catch {
    historyNotice.value = '还原失败，请重试'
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


const layoutOptions = LAYOUT_OPTIONS

const edgeOptions = [
  { value: 'curve', label: '曲线' },
  { value: 'straight', label: '直线' },
  { value: 'polyline', label: '折线' },
]

const backgroundOptions = [
  { value: 'dots', label: '点阵' },
  { value: 'grid', label: '网格' },
  { value: 'plain', label: '纯色' },
]

const colorModeOptions = [
  { value: 'color', label: '彩色' },
  { value: 'solid', label: '纯色' },
]
</script>

<template>
  <div class="sheet-mask" @click.self="emit('close')">
    <section class="settings-sheet doc-settings" role="dialog" aria-label="文档设置">
      <div class="sheet-grabber"></div>
      <header class="sheet-head">
        <h2>文档设置</h2>
        <button class="icon-btn" aria-label="关闭文档设置" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </header>

      <div class="sheet-body">
        <div class="settings-group">
          <div class="settings-label">导图样式</div>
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
          <div class="settings-label">连线</div>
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
          <div class="settings-label">画布背景</div>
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
            <div class="settings-label color-mode-label">水平间距</div>
            <div class="gap-actions">
              <button
                class="gap-reset"
                :disabled="(docSettings.hGap || 0) === 0"
                @click="resetGap('hGap')"
              >恢复默认</button>
              <div class="stepper">
                <button
                  :disabled="(docSettings.hGap || 0) <= -12"
                  aria-label="减小水平间距"
                  @click="stepGap('hGap', -4)"
                >−</button>
                <em>{{ docSettings.hGap || 0 }}px</em>
                <button
                  :disabled="(docSettings.hGap || 0) >= 48"
                  aria-label="增大水平间距"
                  @click="stepGap('hGap', 4)"
                >+</button>
              </div>
            </div>
          </div>
          <div class="setting-row">
            <div class="settings-label color-mode-label">垂直间距</div>
            <div class="gap-actions">
              <button
                class="gap-reset"
                :disabled="(docSettings.vGap || 0) === 0"
                @click="resetGap('vGap')"
              >恢复默认</button>
              <div class="stepper">
                <button
                  :disabled="(docSettings.vGap || 0) <= -12"
                  aria-label="减小垂直间距"
                  @click="stepGap('vGap', -4)"
                >−</button>
                <em>{{ docSettings.vGap || 0 }}px</em>
                <button
                  :disabled="(docSettings.vGap || 0) >= 48"
                  aria-label="增大垂直间距"
                  @click="stepGap('vGap', 4)"
                >+</button>
              </div>
            </div>
          </div>
        </div>

        <div class="settings-group">
          <div class="setting-row color-mode-row">
            <div class="settings-label color-mode-label">色彩模式</div>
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
              <span>历史版本</span>
              <small>自动保留最近 3 个打开前版本</small>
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
            <p v-if="versionsLoading" class="version-empty">正在读取历史版本…</p>
            <p v-else-if="!versions.length" class="version-empty">暂无历史版本，再次打开该文件后会自动缓存。</p>
            <div v-for="version in versions" :key="version.id" class="version-row">
              <div class="version-meta">
                <strong>{{ version.title || '未命名导图' }}</strong>
                <small>{{ formatVersionTime(version.createdAt) }} · {{ version.nodeCount || 0 }} 个节点</small>
              </div>
              <button
                class="ghost-btn version-restore"
                :class="{ danger: restoreConfirmId === version.id }"
                :disabled="!!restoringId"
                @click="restoreVersion(version)"
              >
                {{ restoringId === version.id ? '还原中…' : restoreConfirmId === version.id ? '确认还原' : '还原' }}
              </button>
            </div>
            <p v-if="historyNotice" class="version-notice">{{ historyNotice }}</p>
          </div>
        </div>

        <div class="settings-group">
          <button class="setting-row entry-row" @click="emit('export')">
            <div class="row-text"><span>导出</span></div>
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
