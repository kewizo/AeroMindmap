<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watchEffect } from 'vue'
import { App as CapacitorApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { StatusBar, Style } from '@capacitor/status-bar'
import { registerSW } from 'virtual:pwa-register'
import { APP_VERSION } from './version'
import { t } from './i18n'
import { closeUpdateDialog, runUpdateCheck, updateState } from './store/update'
import TopBar from './components/TopBar.vue'
import HomeView from './components/HomeView.vue'
import MindCanvas from './components/MindCanvas.vue'
import OutlineView from './components/OutlineView.vue'
import BottomToolbar from './components/BottomToolbar.vue'
import SettingsSheet from './components/SettingsSheet.vue'
import ExportSheet from './components/ExportSheet.vue'
import ShareSheet from './components/ShareSheet.vue'
import { goHome, settings, state, THEMES, withAlpha } from './store/mindmap'
import { readKeyboardInset } from './utils/viewport'

const canvasRef = ref(null)
const homeRef = ref(null)
const showSettings = ref(false)
const showExport = ref(false)
const showShare = ref(false)
const pwaUpdateReady = ref(false)
let swUpdateTimer = 0
let backListener = null

// 键盘弹出时：顶部栏用 visualViewport.offsetTop 贴顶补偿，正文区用 --kb-inset 自行压缩，
// 不再整体上移 App（整体位移会把标题栏/工具栏一起推出屏幕）。
function syncViewportOffset() {
  if (typeof document === 'undefined') return
  const viewport = window.visualViewport
  const offset = Math.max(0, Math.round(viewport?.offsetTop || 0))
  document.documentElement.style.setProperty('--app-offset', `${offset}px`)
  document.documentElement.style.setProperty('--kb-inset', `${readKeyboardInset()}px`)
}

function attachViewportOffset() {
  window.visualViewport?.addEventListener('resize', syncViewportOffset)
  window.visualViewport?.addEventListener('scroll', syncViewportOffset)
  window.addEventListener('resize', syncViewportOffset)
  syncViewportOffset()
}

function detachViewportOffset() {
  window.visualViewport?.removeEventListener('resize', syncViewportOffset)
  window.visualViewport?.removeEventListener('scroll', syncViewportOffset)
  window.removeEventListener('resize', syncViewportOffset)
  document.documentElement.style.removeProperty('--app-offset')
  document.documentElement.style.removeProperty('--kb-inset')
}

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

function isNativeRuntime() {
  if (Capacitor.isNativePlatform()) return true
  // WebView 桥接可能尚未初始化，再兜底检查全局 Capacitor。
  return typeof window !== 'undefined' && !!window.Capacitor?.isNativePlatform?.()
}

function setupWebRuntime() {
  if (typeof navigator === 'undefined') return
  // 原生包内不注册 Service Worker，保持 WebView 资源加载与旧缓存行为一致。
  if (isNativeRuntime()) return
  // 申请持久化存储，降低浏览器自动清理本地数据的概率（用户手动清除仍会丢失）。
  navigator.storage?.persist?.().catch(() => {})
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  try {
    registerSW({
      immediate: true,
      // autoUpdate 会自动换上新缓存；这里保留一次轻提示，由用户决定何时刷新页面。
      onNeedReload() {
        pwaUpdateReady.value = true
      },
      onRegisteredSW(_swUrl, registration) {
        if (!registration) return
        clearInterval(swUpdateTimer)
        swUpdateTimer = setInterval(() => {
          registration.update().catch(() => {})
        }, 30 * 60 * 1000)
      },
    })
  } catch {
    /* 不支持 Service Worker 时按普通网页运行 */
  }
}

function reloadForUpdate() {
  pwaUpdateReady.value = false
  window.location.reload()
}

function openUpdateDownload() {
  const url = updateState.info?.apkUrl
  if (url) window.open(url, '_blank', 'noopener')
  closeUpdateDialog()
}

onMounted(async () => {
  attachViewportOffset()
  if (!isNativeRuntime()) setupWebRuntime()
  // 启动后静默检查新版本；失败/离线不提示。
  setTimeout(() => runUpdateCheck().catch(() => {}), 1500)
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
  clearInterval(swUpdateTimer)
  detachViewportOffset()
  media?.removeEventListener?.('change', onSchemeChange)
  backListener?.remove?.()
})
</script>

<template>
  <div
    class="app"
    :class="{ 'wrap-lines': settings.wrapLines !== false }"
    :style="themeVars"
  >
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
      <BottomToolbar
        v-if="state.editorMode === 'map'"
        @fit="canvasRef && canvasRef.fitView()"
        @focus-node="(id) => canvasRef && canvasRef.focusNodeById(id)"
      />
    </template>

    <SettingsSheet
      v-if="showSettings"
      @close="showSettings = false"
      @export="showSettings = false; showExport = true"
    />
    <ExportSheet v-if="showExport" @close="showExport = false" />
    <ShareSheet v-if="showShare" @close="showShare = false" />

    <transition name="pwa-toast">
      <div v-if="pwaUpdateReady" class="pwa-update-toast" role="status">
        <span>{{ t('发现新版本，刷新后生效') }}</span>
        <button class="pwa-update-refresh" @click="reloadForUpdate">{{ t('刷新') }}</button>
        <button class="pwa-update-close" :aria-label="t('关闭提示')" @click="pwaUpdateReady = false">×</button>
      </div>
    </transition>

    <div v-if="updateState.dialogVisible && updateState.info" class="update-mask" @click.self="closeUpdateDialog">
      <section class="update-dialog" role="dialog" aria-modal="true" :aria-label="t('发现新版本')">
        <h2>{{ t('发现新版本') }} {{ updateState.info.versionName }}</h2>
        <p>{{ t('当前版本 {v}。下载安装最新 APK 即可体验新版本。', { v: APP_VERSION }) }}</p>
        <p v-if="updateState.info.notes" class="update-notes">{{ updateState.info.notes }}</p>
        <div class="update-actions">
          <button class="ghost-btn" @click="closeUpdateDialog">{{ t('以后再说') }}</button>
          <button class="ghost-btn primary" @click="openUpdateDownload">{{ t('去下载') }}</button>
        </div>
      </section>
    </div>
  </div>
</template>

<style>
.pwa-update-toast {
  position: fixed;
  left: 50%;
  bottom: calc(20px + env(safe-area-inset-bottom, 0px));
  z-index: 300;
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: calc(100vw - 32px);
  padding: 9px 10px 9px 14px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  box-shadow: var(--shadow-soft);
  color: var(--ink);
  font-size: 12.5px;
  transform: translateX(-50%);
}
.pwa-update-refresh {
  flex: none;
  height: 28px;
  padding: 0 12px;
  border: none;
  border-radius: 8px;
  background: var(--primary);
  color: #fff;
  font-size: 12.5px;
  font-weight: 600;
}
.pwa-update-close {
  flex: none;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  font-size: 16px;
  line-height: 1;
}
.pwa-toast-enter-active,
.pwa-toast-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}
.pwa-toast-enter-from,
.pwa-toast-leave-to {
  opacity: 0;
  transform: translate(-50%, 8px);
}
.update-mask {
  position: fixed;
  inset: 0;
  z-index: 400;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(10, 14, 26, 0.42);
}
.update-dialog {
  width: min(360px, 100%);
  padding: 20px;
  border-radius: 18px;
  border: 1px solid var(--line);
  background: var(--surface);
  box-shadow: var(--shadow-soft);
  color: var(--ink);
}
.update-dialog h2 {
  margin: 0 0 8px;
  font-size: 16px;
  font-weight: 700;
}
.update-dialog p {
  margin: 0 0 8px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--muted);
}
.update-notes {
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--card-soft);
}
.update-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 14px;
}
</style>
