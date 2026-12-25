import { Capacitor } from '@capacitor/core'
import { App } from '@capacitor/app'

/**
 * 节点链接可能是用户裸写的域名（example.com/xxx），补成可打开的绝对地址；
 * 已经带协议（https:、mailto:、tel: 等）的原样返回。
 */
export function normalizeLink(url) {
  const value = String(url || '').trim()
  if (!value) return ''
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return value
  return `https://${value}`
}

/**
 * 打开外部链接：
 * - Android（Capacitor 原生壳）交给 @capacitor/app 的 openUrl，走系统浏览器；
 * - PWA / 浏览器用新窗口打开，加 noopener 防止新页面能反向操作本页。
 */
export async function openExternalLink(url) {
  const target = normalizeLink(url)
  if (!target) return
  if (Capacitor.isNativePlatform()) {
    try {
      await App.openUrl({ url: target })
      return
    } catch {
      // 插件不可用时退回下面的新窗口方式，避免点了没反应
    }
  }
  window.open(target, '_blank', 'noopener,noreferrer')
}
