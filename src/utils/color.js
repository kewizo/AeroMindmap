// 调色板的纯计算部分：颜色网格、色值解析与最近使用去重。
// 与组件分开，方便单测与在导出/其它颜色入口复用。

const HUE_COUNT = 18
const HUE_STEP = 20
// 每个色相铺 6 级明度：浅 → 深，刚好一行。
const LEVELS = [0.86, 0.74, 0.62, 0.5, 0.38, 0.26]

export const RECENT_COLORS_MAX = 5

export function isHexColor(value) {
  return /^#[0-9a-f]{6}$/i.test(String(value || ''))
}

function toHex(value) {
  const n = Math.max(0, Math.min(255, Math.round(value)))
  return n.toString(16).padStart(2, '0')
}

export function rgbToHex(r, g, b) {
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

export function hslToHex(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  let rgb
  if (h < 60) rgb = [c, x, 0]
  else if (h < 120) rgb = [x, c, 0]
  else if (h < 180) rgb = [0, c, x]
  else if (h < 240) rgb = [0, x, c]
  else if (h < 300) rgb = [x, 0, c]
  else rgb = [c, 0, x]
  return rgbToHex((rgb[0] + m) * 255, (rgb[1] + m) * 255, (rgb[2] + m) * 255)
}

/**
 * 按「色相一行、明度一列」铺开，末尾补一条灰阶。
 * 明暗两端降饱和度，避免浅色发灰、深色发脏。
 */
export function buildColorGrid() {
  const list = []
  for (let index = 0; index < HUE_COUNT; index += 1) {
    const hue = index * HUE_STEP
    LEVELS.forEach((lightness, levelIndex) => {
      const edge = levelIndex === 0 || levelIndex === LEVELS.length - 1
      list.push(hslToHex(hue, edge ? 0.62 : 0.78, lightness))
    })
  }
  for (let index = 0; index < 10; index += 1) {
    const value = Math.round(255 - (255 * index) / 9)
    list.push(rgbToHex(value, value, value))
  }
  return list
}

/**
 * 支持 #RRGGBB、#RGB、hex 片段、rgb(…) 与逗号分隔的 RGB。
 * 返回 { exact, fragment }：exact 是可立即选中的完整色值，fragment 用于筛网格。
 */
export function parseColorQuery(raw) {
  const text = String(raw || '').trim().toLowerCase()
  if (!text) return { exact: '', fragment: '' }
  const compact = text.replace(/\s+/g, '')
  const hex = compact.match(/^#?([0-9a-f]{6}|[0-9a-f]{3})$/)
  if (hex) {
    const body = hex[1]
    const full =
      body.length === 3
        ? body
            .split('')
            .map((char) => char + char)
            .join('')
        : body
    return { exact: `#${full}`, fragment: '' }
  }
  // 2~5 位十六进制当作片段，用来在网格里定位。
  if (/^#?[0-9a-f]{2,5}$/.test(compact)) {
    return { exact: '', fragment: compact.replace('#', '') }
  }
  const rgb = compact.match(/^(?:rgba?\()?(\d{1,3}),(\d{1,3}),(\d{1,3})\)?$/)
  if (rgb) {
    return { exact: rgbToHex(Number(rgb[1]), Number(rgb[2]), Number(rgb[3])), fragment: '' }
  }
  return { exact: '', fragment: '' }
}

/** 按解析结果过滤网格；手输的色值不在网格里时置顶成一个可直接选中的自定义色。 */
export function filterColors(grid, parsed) {
  const exact = parsed?.exact || ''
  const fragment = parsed?.fragment || ''
  let list = fragment ? grid.filter((color) => color.slice(1).includes(fragment)) : grid
  if (exact && !list.includes(exact)) list = [exact, ...list]
  return list
}

/** 最近使用：去重、最新的排最前、最多保留 max 个。 */
export function mergeRecentColor(list, color, max = RECENT_COLORS_MAX) {
  const value = String(color || '').toLowerCase()
  if (!isHexColor(value)) return Array.isArray(list) ? list.slice(0, max) : []
  const rest = (Array.isArray(list) ? list : []).filter(
    (item) => isHexColor(item) && String(item).toLowerCase() !== value
  )
  return [value, ...rest].slice(0, max)
}
