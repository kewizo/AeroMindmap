<script setup>
import { computed, ref, watch } from 'vue'
import { t } from '../i18n'
import { findNode, setNodeLink, state } from '../store/mindmap'

// 当前节点的链接：为空时整块不渲染（导图面板与大纲链接工具共用这一份）。
const link = computed(() => findNode(state.selectedId)?.node?.link || '')
const draft = ref(link.value)

watch(link, (value) => {
  draft.value = value || ''
})

function apply() {
  const value = draft.value.trim()
  if (!value) return
  setNodeLink(state.selectedId, value)
  draft.value = value
}

function remove() {
  setNodeLink(state.selectedId, '')
  draft.value = ''
}
</script>

<template>
  <div v-if="link" class="settings-group">
    <div class="settings-label">{{ t('链接工具') }}</div>
    <input
      v-model="draft"
      class="link-tool-input"
      type="url"
      inputmode="url"
      spellcheck="false"
      placeholder="https://"
      :aria-label="t('链接地址')"
      @keydown.enter.prevent="apply"
    />
    <div class="link-tool-actions">
      <button class="ghost-btn" @click="apply">{{ t('修改链接') }}</button>
      <button class="ghost-btn danger" @click="remove">{{ t('删除链接') }}</button>
    </div>
  </div>
</template>
