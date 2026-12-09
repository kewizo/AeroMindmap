<script setup>
import { computed } from 'vue'
import LayoutPreview from './LayoutPreview.vue'
import { LAYOUT_OPTIONS } from '../model/layoutPresets'
import { state } from '../store/mindmap'

const emit = defineEmits(['close', 'export'])

const docSettings = computed(() => state.doc?.settings || {})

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
