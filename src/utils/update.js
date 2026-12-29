import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { APP_VERSION } from '../version'

const UPDATE_URL =
  typeof __UPDATE_URL__ !== 'undefined' && __UPDATE_URL__ ? __UPDATE_URL__ : './version.json'

export { APP_VERSION }

function partsOf(version) {
  return String(version || '')
    .replace(/^v/i, '')
    .split(/[.-]/)
    .map((part) => Number.parseInt(part, 10) || 0)
}

export function compareVersions(a, b) {
  const left = partsOf(a)
  const right = partsOf(b)
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const x = left[index] || 0
    const y = right[index] || 0
    if (x !== y) return x > y ? 1 : -1
  }
  return 0
}

function validVersion(data) {
  return data && typeof data.versionName === 'string' && data.versionName ? data : null
}

/** 拉取 version.json；失败、超时、离线都返回 { ok: false }，由调用方静默跳过。 */
export async function fetchLatestVersion(timeout = 8000) {
  const url = `${UPDATE_URL}${UPDATE_URL.includes('?') ? '&' : '?'}_=${Date.now()}`
  try {
    if (Capacitor.isNativePlatform()) {
      // 原生 WebView 跨域请求受 CORS 限制，用 CapacitorHttp 走原生网络栈。
      const response = await CapacitorHttp.get({
        url,
        headers: { 'Cache-Control': 'no-cache' },
        connectTimeout: timeout,
        readTimeout: timeout,
      })
      if (response.status !== 200) return { ok: false }
      const data = typeof response.data === 'string' ? JSON.parse(response.data) : response.data
      const latest = validVersion(data)
      return latest ? { ok: true, data: latest } : { ok: false }
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeout)
    try {
      const response = await fetch(url, { cache: 'no-store', signal: controller.signal })
      if (!response.ok) return { ok: false }
      const latest = validVersion(await response.json())
      return latest ? { ok: true, data: latest } : { ok: false }
    } finally {
      clearTimeout(timer)
    }
  } catch {
    return { ok: false }
  }
}

/** 返回 { status: 'update' | 'latest' | 'error', info? }。 */
export async function checkForUpdate() {
  const result = await fetchLatestVersion()
  if (!result.ok) return { status: 'error' }
  if (compareVersions(result.data.versionName, APP_VERSION) > 0) {
    return { status: 'update', info: result.data }
  }
  return { status: 'latest' }
}
