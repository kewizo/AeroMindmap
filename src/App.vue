<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watchEffect } from 'vue'
import { App as CapacitorApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import TopBar from './components/TopBar.vue'
import HomeView from './components/HomeView.vue'
import MindCanvas from './components/MindCanvas.vue'
import OutlineView from './components/OutlineView.vue'
import BottomToolbar from './components/BottomToolbar.vue'
import SettingsSheet from './components/SettingsSheet.vue'
import ExportSheet from './components/ExportSheet.vue'
import ShareSheet from './components/ShareSheet.vue'
import { goHome, openFolder, settings, state, THEMES, withAlpha } from './store/mindmap'

const canvasRef = ref(null)
const showSettings = ref(false)
const showExport = ref(false)
const showShare = ref(false)
let backListener = null

const systemDark = ref(false)
const media = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null
const onSchemeChange = (event) => {
  systemDark.value = event.matches
}
systemDark.value = !!media?.matches
media?.addEventListener?.('change', onSchemeChange)

const theme = computed(() => THEMES.find((item) => item.name === settings.theme) || THEMES[0])
const themeVars = computed(() => ({
  '--primary': theme.value.primary,
  '--primary-2': theme.value.primary2,
  '--primary-soft': withAlpha(theme.value.primary, 0.12),
}))

const appearance = computed(() => {
  if (settings.appearance === 'dark' || settings.appearance === 'light') return settings.appearance
  return systemDark.value ? 'dark' : 'light'
})

watchEffect(() => {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.appearance = appearance.value
  document.documentElement.style.colorScheme = appearance.value
})

function closeOverlay() {
  if (showSettings.value) {
    showSettings.value = false
    return true
  }
  if (showExport.value) {
    showExport.value = false
    return true
  }
  if (showShare.value) {
    showShare.value = false
    return true
  }
  return false
}

onMounted(async () => {
  if (!Capacitor.isNativePlatform()) return
  try {
    backListener = await CapacitorApp.addListener('backButton', () => {
      if (closeOverlay()) return
      if (state.view !== 'home') {
        goHome()
        return
      }
      if (state.folderId) {
        const parentId = state.folders.find((folder) => folder.id === state.folderId)?.parentId || null
        openFolder(parentId)
        return
      }
      CapacitorApp.exitApp()
    })
  } catch {
    /* 插件不可用时保持系统默认行为 */
  }
})

onBeforeUnmount(() => {
  media?.removeEventListener?.('change', onSchemeChange)
  backListener?.remove?.()
})
</script>

<template>
  <div class="app" :style="themeVars">
    <HomeView
      v-if="state.view === 'home'"
      @open-export="showExport = true"
      @open-share="showShare = true"
    />

    <template v-else>
      <TopBar
        @back="goHome"
        @open-settings="showSettings = true"
        @open-export="showExport = true"
      />
      <MindCanvas v-if="state.editorMode === 'map'" ref="canvasRef" />
      <OutlineView v-else />
      <BottomToolbar v-if="state.editorMode === 'map'" @fit="canvasRef && canvasRef.fitView()" />
    </template>

    <SettingsSheet v-if="showSettings" @close="showSettings = false" />
    <ExportSheet v-if="showExport" @close="showExport = false" />
    <ShareSheet v-if="showShare" @close="showShare = false" />
  </div>
</template>
