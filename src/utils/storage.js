import { Capacitor } from '@capacitor/core'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { clearVersions, listAllVersions } from '../store/db'

const encoder = new TextEncoder()

export function formatBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0)
  if (value < 1024) return `${Math.round(value)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let size = value / 1024
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  const digits = size >= 100 ? 0 : size >= 10 ? 1 : 2
  return `${size.toFixed(digits)} ${units[index]}`
}

/** 按 UTF-8 字节数估算一条 JSON 记录的占用。 */
export function jsonBytes(value) {
  try {
    return encoder.encode(JSON.stringify(value)).length
  } catch {
    return 0
  }
}

function yieldToUi() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

async function scanNativeDirectory(directory, path = '') {
  if (!Capacitor.isNativePlatform()) return { bytes: 0, files: 0, directories: 0 }
  try {
    const result = await Filesystem.readdir({ path, directory })
    let bytes = 0
    let files = 0
    let directories = 0
    for (const entry of result.files || []) {
      if (entry.type === 'directory') {
        directories += 1
        const child = await scanNativeDirectory(directory, path ? `${path}/${entry.name}` : entry.name)
        bytes += child.bytes
        files += child.files
        directories += child.directories
      } else {
        bytes += Number(entry.size) || 0
        files += 1
      }
    }
    return { bytes, files, directories }
  } catch {
    // 目录不存在或插件不可用时按 0 处理。
    return { bytes: 0, files: 0, directories: 0 }
  }
}

async function clearNativeDirectory(directory, path = '') {
  if (!Capacitor.isNativePlatform()) return
  try {
    const result = await Filesystem.readdir({ path, directory })
    for (const entry of result.files || []) {
      const target = path ? `${path}/${entry.name}` : entry.name
      try {
        if (entry.type === 'directory') {
          await Filesystem.rmdir({ path: target, directory, recursive: true })
        } else {
          await Filesystem.deleteFile({ path: target, directory })
        }
      } catch {
        /* 单个文件清理失败不影响其它缓存 */
      }
    }
  } catch {
    /* ignore */
  }
}

function collectLegacyKeys() {
  const keys = []
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (key && key.startsWith('aeromindmap')) keys.push(key)
    }
  } catch {
    /* localStorage 不可用时忽略 */
  }
  return keys
}

/**
 * 应用本身体积：
 * - Android 未向 WebView 暴露安装包/APK 大小，只能如实说明无法读取；
 * - 浏览器下按已加载的同源资源体积估算，取不到时同样说明原因。
 */
function estimateAppBytes() {
  if (Capacitor.isNativePlatform()) {
    return { bytes: null, note: 'Android 未开放读取安装包大小的接口，无法统计' }
  }
  try {
    const entries = performance.getEntriesByType?.('resource') || []
    const origin = window.location.origin
    let total = 0
    for (const entry of entries) {
      if (!entry.name || !entry.name.startsWith(origin)) continue
      total += Number(entry.encodedBodySize) || Number(entry.transferSize) || 0
    }
    if (total > 0) return { bytes: total, note: '按本次已加载的前端资源体积估算' }
    return { bytes: null, note: '浏览器未返回资源体积，无法统计' }
  } catch {
    return { bytes: null, note: '当前环境不支持读取应用体积' }
  }
}

/**
 * 扫描应用私有存储：
 * - 文档：IndexedDB 中的所有导图（含内嵌图片、表格）
 * - 缩略图：首页缩略图为实时渲染，无持久化文件，正常为 0
 * - 缓存：Android 应用私有 Cache 目录（导出分享的临时文件等）
 * - 其他：文件夹、设置、旧版本 localStorage 遗留与原生私有 Data 目录文件
 */
export async function scanStorage({ docs = [], folders = [], settings = {}, onProgress } = {}) {
  const report = (percent, label) =>
    onProgress?.({ percent: Math.max(0, Math.min(100, Math.round(percent))), label })

  report(2, '准备扫描…')
  await yieldToUi()

  let docsBytes = 0
  const docTotal = docs.length
  for (let index = 0; index < docTotal; index += 1) {
    docsBytes += jsonBytes(docs[index])
    if (index % 4 === 0 || index === docTotal - 1) {
      report(6 + ((index + 1) / Math.max(1, docTotal)) * 56, `正在统计文档 ${index + 1}/${docTotal}`)
      await yieldToUi()
    }
  }

  report(64, '正在统计缩略图…')
  await yieldToUi()
  // 首页缩略图由 SVG 实时绘制，没有落盘缓存。
  const thumbBytes = 0

  report(70, '正在扫描缓存目录…')
  await yieldToUi()
  const cache = await scanNativeDirectory(Directory.Cache)
  let versionBytes = 0
  let versionCount = 0
  try {
    const versions = await listAllVersions()
    versionCount = versions.length
    versionBytes = versions.reduce((total, item) => total + jsonBytes(item), 0)
  } catch {
    /* 历史版本库不可用时按 0 处理 */
  }

  report(88, '正在统计其他数据…')
  await yieldToUi()
  const legacyKeys = collectLegacyKeys()
  let legacyBytes = 0
  for (const key of legacyKeys) {
    try {
      legacyBytes += (localStorage.getItem(key) || '').length * 2
    } catch {
      /* ignore */
    }
  }
  let otherBytes = jsonBytes({ folders, settings }) + legacyBytes
  if (Capacitor.isNativePlatform()) {
    const data = await scanNativeDirectory(Directory.Data)
    otherBytes += data.bytes
  }
  const app = estimateAppBytes()

  report(100, '扫描完成')
  return {
    docsBytes,
    thumbBytes,
    cacheBytes: cache.bytes + versionBytes,
    otherBytes,
    appBytes: app.bytes,
    appNote: app.note,
    legacyKeys: legacyKeys.length,
    legacyBytes,
    totalBytes: docsBytes + thumbBytes + cache.bytes + versionBytes + otherBytes,
    docCount: docTotal,
    cacheFiles: cache.files + versionCount,
    versionCount,
    versionBytes,
  }
}

/**
 * 只清理可安全删除的缓存与旧版遗留：应用私有 Cache 目录、旧版 localStorage 键值。
 * 绝不触碰 IndexedDB 中的用户文档。
 */
export async function clearAppCache() {
  let removedBytes = 0
  let removedFiles = 0
  let removedVersions = 0
  try {
    const versions = await listAllVersions()
    removedVersions = versions.length
    removedBytes += versions.reduce((total, item) => total + jsonBytes(item), 0)
    await clearVersions()
  } catch {
    /* 历史版本清理失败不影响其它缓存 */
  }
  if (Capacitor.isNativePlatform()) {
    const before = await scanNativeDirectory(Directory.Cache)
    await clearNativeDirectory(Directory.Cache)
    removedBytes += before.bytes
    removedFiles = before.files
  }
  let removedKeys = 0
  for (const key of collectLegacyKeys()) {
    try {
      localStorage.removeItem(key)
      removedKeys += 1
    } catch {
      /* ignore */
    }
  }
  return { removedBytes, removedFiles, removedKeys, removedVersions }
}
