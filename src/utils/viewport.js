/**
 * 键盘遮挡高度（px）。
 *
 * 两种外壳的表现不同：
 * - iOS Safari / 普通 PWA：布局视口不变，只有 visualViewport 变矮；
 * - Capacitor WebView（adjustResize）：布局视口本身变矮，visualViewport 跟着变。
 *
 * 因此先按 visualViewport 算，再用 innerHeight 兜底，双路判断避免某一路缺失时完全失效。
 */
export function readKeyboardInset() {
  if (typeof window === 'undefined') return 0
  const viewport = window.visualViewport
  const layoutHeight = Math.max(
    window.innerHeight || 0,
    document.documentElement?.clientHeight || 0
  )
  if (!layoutHeight) return 0
  if (viewport) {
    const visibleBottom = (viewport.offsetTop || 0) + viewport.height
    const byVisual = layoutHeight - visibleBottom
    if (byVisual > 80) return Math.round(byVisual)
  }
  const byLayout = layoutHeight - (window.innerHeight || layoutHeight)
  return byLayout > 80 ? Math.round(byLayout) : 0
}

/** 当前可视区下边界（visualViewport 优先，回退到布局视口）。 */
export function readVisibleBottom() {
  if (typeof window === 'undefined') return 0
  const viewport = window.visualViewport
  if (viewport) return (viewport.offsetTop || 0) + viewport.height
  return window.innerHeight || 0
}

/** 当前可视区上边界（visualViewport 被平移时的 offsetTop）。 */
export function readVisibleTop() {
  if (typeof window === 'undefined') return 0
  return window.visualViewport?.offsetTop || 0
}
