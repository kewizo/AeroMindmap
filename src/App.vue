<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watchEffect } from 'vue'
import { App as CapacitorApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { StatusBar, Style } from '@capacitor/status-bar'
import TopBar from './components/TopBar.vue'
import HomeView from './components/HomeView.vue'
import MindCanvas from './components/MindCanvas.vue'
import OutlineView from './components/OutlineView.vue'
import BottomToolbar from './components/BottomToolbar.vue'
import SettingsSheet from './components/SettingsSheet.vue'
import ExportSheet from './components/ExportSheet.vue'
import ShareSheet from './components/ShareSheet.vue'
import { goHome, settings, state, THEMES, withAlpha } from './store/mindmap'

const canvasRef = ref(null)
const homeRef = ref(null)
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

const STATUS_BAR_LIGHT = '#F3F5FA'
const STATUS_BAR_DARK = '#0F1320'

async function applyNativeSystemBars(dark) {
  if (!Capacitor.isNativePlatform()) return
  try {
    await StatusBar.setOverlaysWebView({ overlay: true })
    if (Capacitor.getPlatform() === 'android') {
      // Android 15 强制沉浸式（edge-to-edge）时该颜色可能被忽略，
      // 实际状态栏背景由顶部栏/首页画布延伸到安全区，图标亮暗仍由 setStyle 控制。
      await StatusBar.setBackgroundColor({ color: dark ? STATUS_BAR_DARK : STATUS_BAR_LIGHT })
    }
    await StatusBar.setStyle({ style: dark ? Style.Light : Style.Dark })
  } catch {
    /* 状态栏插件不可用时保持系统默认行为 */
  }
}

watchEffect(() => {
  if (typeof document === 'undefined') return
  const dark = appearance.value === 'dark'
  document.documentElement.dataset.appearance = appearance.value
  document.documentElement.style.colorScheme = appearance.value
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', dark ? STATUS_BAR_DARK : STATUS_BAR_LIGHT)
  applyNativeSystemBars(dark)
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
  // 部分 Android WebView 在 setup 阶段桥接尚未就绪，挂载后再同步一次系统栏样式。
  applyNativeSystemBars(appearance.value === 'dark')
  if (!Capacitor.isNativePlatform()) return
  try {
    backListener = await CapacitorApp.addListener('backButton', () => {
      if (closeOverlay()) return
      if (state.view !== 'home') {
        // 导图内先关闭节点菜单/编辑态，再退回文件列表。
        if (state.editorMode === 'map' && canvasRef.value?.handleBack?.()) return
        goHome()
        return
      }
      // 首页内部（文件夹、更多子页、弹窗）逐级返回，只有根页面才退出。
      if (homeRef.value?.handleBack?.()) return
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
      ref="homeRef"
      @open-export="showExport = true"
      @open-share="showShare = true"
    />

    <template v-else>
      <TopBar @back="goHome" @open-settings="showSettings = true" />
      <MindCanvas v-if="state.editorMode === 'map'" ref="canvasRef" />
      <OutlineView v-else />
      <BottomToolbar v-if="state.editorMode === 'map'" @fit="canvasRef && canvasRef.fitView()" />
    </template>

    <SettingsSheet
      v-if="showSettings"
      @close="showSettings = false"
      @export="showSettings = false; showExport = true"
    />
    <ExportSheet v-if="showExport" @close="showExport = false" />
    <ShareSheet v-if="showShare" @close="showShare = false" />
  </div>
</template>
