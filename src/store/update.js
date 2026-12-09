import { reactive } from 'vue'
import { checkForUpdate } from '../utils/update'

export const updateState = reactive({
  checking: false,
  info: null,
  dialogVisible: false,
  manualMessage: '',
  checkedAt: 0,
})

/** manual=true 用于「关于 → 检查更新」，会给出“已是最新/检查失败”的反馈。 */
export async function runUpdateCheck({ manual = false } = {}) {
  if (updateState.checking) return null
  updateState.checking = true
  if (manual) updateState.manualMessage = ''
  try {
    const result = await checkForUpdate()
    updateState.checkedAt = Date.now()
    if (result.status === 'update') {
      updateState.info = result.info
      updateState.dialogVisible = true
      updateState.manualMessage = ''
    } else if (manual) {
      updateState.manualMessage = result.status === 'error' ? 'failed' : 'latest'
    }
    return result.info || null
  } catch {
    if (manual) updateState.manualMessage = 'failed'
    return null
  } finally {
    updateState.checking = false
  }
}

export function closeUpdateDialog() {
  updateState.dialogVisible = false
}
