<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { t } from '../i18n'

const props = defineProps({
  title: { type: String, required: true },
  message: { type: String, required: true },
  busy: { type: Boolean, default: false },
  error: { type: String, default: '' },
})

const emit = defineEmits(['cancel', 'confirm'])
const cancelRef = ref(null)

function cancel() {
  if (!props.busy) emit('cancel')
}

function onKeydown(event) {
  if (event.key === 'Escape') cancel()
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  cancelRef.value?.focus()
})

onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="confirm-mask" @click.self="cancel">
    <div class="confirm-card" role="alertdialog" aria-modal="true" :aria-label="title">
      <h3>{{ title }}</h3>
      <p>{{ message }}</p>
      <p v-if="error" class="confirm-error">{{ error }}</p>
      <div class="confirm-actions">
        <button ref="cancelRef" class="ghost-btn" :disabled="busy" @click="cancel">{{ t('取消') }}</button>
        <button class="ghost-btn danger-solid" :disabled="busy" @click="emit('confirm')">
          {{ busy ? t('删除中…') : t('删除') }}
        </button>
      </div>
    </div>
  </div>
</template>
