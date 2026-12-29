<script setup>
import { computed, nextTick, onMounted, ref } from 'vue'
import { t } from '../i18n'
import { collectNodeMatches } from '../utils/search'
import { state } from '../store/mindmap'

const emit = defineEmits(['close', 'select'])

const keyword = ref('')
const submitted = ref('')
const inputEl = ref(null)

const results = computed(() =>
  submitted.value ? collectNodeMatches(state.doc?.root, submitted.value) : []
)
const searched = computed(() => !!submitted.value)

function submit() {
  submitted.value = keyword.value.trim()
}

function choose(item) {
  if (!item) return
  emit('select', item.id)
  emit('close')
}

// 打开面板即聚焦输入框，直接可以打字搜索。
onMounted(() => {
  nextTick(() => inputEl.value?.focus())
})
</script>

<template>
  <div class="search-mask" @pointerdown.self="emit('close')"></div>
  <section class="search-panel" role="dialog" aria-modal="false" :aria-label="t('搜索节点')">
    <div class="search-head">
      <span class="search-title">{{ t('搜索节点') }}</span>
      <button class="search-close" :aria-label="t('关闭')" :title="t('关闭')" @click="emit('close')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </div>

    <form class="search-form" @submit.prevent="submit">
      <input
        ref="inputEl"
        v-model="keyword"
        class="search-input"
        type="search"
        enterkeyhint="search"
        autocomplete="off"
        spellcheck="false"
        :placeholder="t('输入关键词，匹配标题与正文')"
        :aria-label="t('搜索关键词')"
      />
      <button class="search-submit" type="submit">{{ t('查询') }}</button>
    </form>

    <div v-if="searched" class="search-results">
      <p v-if="!results.length" class="search-empty">{{ t('没有找到包含该内容的节点') }}</p>
      <button
        v-for="item in results"
        :key="item.id"
        class="search-item"
        @click="choose(item)"
      >
        <span class="search-item-text">{{ item.text || t('（空节点）') }}</span>
        <span v-if="item.path" class="search-item-path">{{ item.path }}</span>
      </button>
    </div>
    <p v-else class="search-hint">{{ t('输入关键词后点「查询」，点结果即选中并居中该节点') }}</p>
  </section>
</template>
