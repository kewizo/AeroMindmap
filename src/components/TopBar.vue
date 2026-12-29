<script setup>
import { computed } from 'vue'
import { t } from '../i18n'
import { redo, setEditorMode, state, toggleReadOnly, undo } from '../store/mindmap'
import { editorState } from '../editor/bridge'

defineEmits(['back', 'open-settings'])

const canUndo = computed(() => state.history.length > 0 || (editorState.active && editorState.canUndo))
const canRedo = computed(() => state.future.length > 0 || (editorState.active && editorState.canRedo))
const isOutline = computed(() => state.editorMode === 'outline')

function toggleMode() {
  setEditorMode(isOutline.value ? 'map' : 'outline')
}

function onToggleReadOnly() {
  // 切到只读前先让正在编辑的内容失焦提交，避免草稿丢失。
  if (!state.readOnly && document.activeElement?.blur) {
    document.activeElement.blur()
  }
  toggleReadOnly()
}
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <button class="icon-btn back-btn" :title="t('返回我的导图')" :aria-label="t('返回我的导图')" @click="$emit('back')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
          <path d="M15 5l-7 7 7 7" />
        </svg>
      </button>
      <span class="logo" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" />
          <circle cx="4.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="18.5" cy="6" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="18.5" cy="18" r="1.6" fill="currentColor" stroke="none" />
          <path d="M6.1 12h3.3M14.6 11.2l2.5-3.4M14.6 12.8l2.5 3.4" />
        </svg>
      </span>
      <div class="title-block">
        <input
          v-model="state.doc.title"
          class="doc-title"
          maxlength="40"
          spellcheck="false"
          :readonly="state.readOnly"
          :aria-label="t('导图标题')"
        />
        <span class="save-state"><i></i>{{ t('已保存到本机') }}</span>
      </div>
    </div>

    <div class="actions">
      <button
        class="icon-btn mode-btn"
        :class="{ active: isOutline }"
        :title="isOutline ? t('切换到导图视图') : t('切换到大纲视图')"
        :aria-label="t('切换视图')"
        @click="toggleMode"
      >
        <svg v-if="isOutline" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none" />
          <circle cx="5" cy="7" r="1.5" fill="currentColor" stroke="none" />
          <circle cx="5" cy="17" r="1.5" fill="currentColor" stroke="none" />
          <path d="M7 8.2l3 2.6M7 15.8l3-2.6" />
        </svg>
        <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
          <path d="M4 6h16M6.5 12h13M9 18h10" />
        </svg>
        <span>{{ isOutline ? t('大纲') : t('导图') }}</span>
      </button>
      <button class="icon-btn" :disabled="state.readOnly || !canUndo" :title="t('撤销')" :aria-label="t('撤销')" @click="undo">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M9 14L4 9l5-5" />
          <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H12" />
        </svg>
      </button>
      <button class="icon-btn" :disabled="state.readOnly || !canRedo" :title="t('重做')" :aria-label="t('重做')" @click="redo">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M15 14l5-5-5-5" />
          <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H12" />
        </svg>
      </button>
      <button
        class="icon-btn mode-btn edit-toggle"
        :class="{ active: !state.readOnly }"
        :title="state.readOnly ? t('切换到编辑') : t('切换到只读')"
        :aria-label="state.readOnly ? t('切换到编辑') : t('切换到只读')"
        @click="onToggleReadOnly"
      >
        <svg v-if="state.readOnly" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17v3Z" />
          <path d="M13.5 6.5l3 3" />
        </svg>
        <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <rect x="4.5" y="10" width="15" height="10" rx="2.5" />
          <path d="M8 10V7.5a4 4 0 0 1 8 0V10" />
        </svg>
      </button>
      <button class="icon-btn" :title="t('设置')" :aria-label="t('设置')" @click="$emit('open-settings')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      </button>
    </div>
  </header>
</template>
