import { beginStepBatch, endStepBatch } from '../store/mindmap'

// 长按步进节奏：
// - 按下立即执行一步，手感不打折；
// - 按住 420ms 后开始连发（避免误触）；
// - 首段间隔 110ms，每连发一次间隔 ×0.86 加速，最快 40ms 一步（约 25 步/秒）。
const HOLD_DELAY = 420
const REPEAT_START = 110
const REPEAT_MIN = 40
const REPEAT_ACCEL = 0.86
// 触摸与鼠标都可能补发 click：按下后这段时间内的 click 一律忽略，避免重复走一步。
const CLICK_GUARD = 700

let repeatTimer = 0
let activeStep = null
let activePointerId = null
let lastPressAt = 0

function clearRepeat() {
  if (!repeatTimer) return
  clearTimeout(repeatTimer)
  repeatTimer = 0
}

/** 结束当前按住：清定时器，并把整段连发合并成一条撤销记录。 */
export function endStepPress() {
  const wasActive = !!activeStep
  activeStep = null
  activePointerId = null
  clearRepeat()
  if (wasActive) endStepBatch()
}

function onRelease(event) {
  if (!activeStep) return
  // 多指操作时，只有发起按压的那根手指抬起才结束。
  if (
    activePointerId !== null &&
    event &&
    typeof event.pointerId === 'number' &&
    event.pointerId !== activePointerId
  ) {
    return
  }
  endStepPress()
}

if (typeof window !== 'undefined') {
  window.addEventListener('pointerup', onRelease, true)
  window.addEventListener('pointercancel', onRelease, true)
  window.addEventListener('blur', () => endStepPress())
}

/**
 * 步进按钮按下：立即走一步 + 长按连发。
 * @param {PointerEvent} event
 * @param {() => void} step 每次步进要执行的动作（内部自行夹范围）
 * @param {{ batch?: boolean }} options batch=false 时不合并撤销记录（如文档设置本身不记历史）
 */
export function pressStep(event, step, options = {}) {
  if (!step) return
  if (event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if (typeof event.button === 'number' && event.button > 0) return
  }
  endStepPress()
  lastPressAt = Date.now()
  if (options.batch !== false) beginStepBatch()
  activePointerId = typeof event?.pointerId === 'number' ? event.pointerId : null
  activeStep = step
  step()
  let interval = REPEAT_START
  const tick = (delay) => {
    clearRepeat()
    repeatTimer = setTimeout(() => {
      repeatTimer = 0
      if (!activeStep) return
      activeStep()
      interval = Math.max(REPEAT_MIN, Math.round(interval * REPEAT_ACCEL))
      tick(interval)
    }, delay)
  }
  tick(HOLD_DELAY)
}

/**
 * 键盘触发的 click（detail === 0）走一步；指针点击已被 pressStep 处理，这里跳过。
 * @param {MouseEvent} event
 * @param {() => void} step
 * @param {{ batch?: boolean }} options
 */
export function clickStep(event, step, options = {}) {
  if (!step) return
  if (event && event.detail > 0) return
  if (Date.now() - lastPressAt < CLICK_GUARD) return
  if (options.batch === false) {
    step()
    return
  }
  beginStepBatch()
  step()
  endStepBatch()
}
