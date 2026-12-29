import { reactive, watch } from 'vue'
import { settings } from '../store/mindmap'
import enCommon from './en/common'
import enEditor from './en/editor'
import enHome from './en/home'
import enSettings from './en/settings'

const dictionaries = {
  en: { ...enCommon, ...enHome, ...enEditor, ...enSettings },
}

function systemLang() {
  if (typeof navigator === 'undefined') return 'zh-CN'
  return (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh-CN' : 'en'
}

export const i18n = reactive({ lang: 'zh-CN' })

function resolveLang() {
  const preference = settings.language || 'system'
  if (preference === 'zh-CN' || preference === 'en') return preference
  return systemLang()
}

export function syncLanguage() {
  i18n.lang = resolveLang()
  if (typeof document !== 'undefined') document.documentElement.lang = i18n.lang
}

export function setLanguage(value) {
  settings.language = value === 'en' || value === 'zh-CN' ? value : 'system'
  syncLanguage()
}

/**
 * 以中文原文为 key 的轻量翻译：中文环境直接返回原文，英文查表。
 * 支持 `{name}` 占位符替换。
 */
export function t(text, params) {
  if (text == null || text === '') return text
  let out = i18n.lang === 'en' ? dictionaries.en[text] ?? text : text
  if (params) {
    out = out.replace(/\{(\w+)\}/g, (match, key) =>
      params[key] === undefined ? match : String(params[key])
    )
  }
  return out
}

watch(() => settings.language, syncLanguage, { immediate: true })
