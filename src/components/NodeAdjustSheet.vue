<script setup>
import { computed } from 'vue'
import { t } from '../i18n'
import {
  findNode,
  removeNodeImage,
  removeNodeTable,
  resizeTable,
  state,
  updateNodeBranchStyle,
  updateNodeImageSize,
  updateNodeTable,
} from '../store/mindmap'

const emit = defineEmits(['close'])

const hit = computed(() => findNode(state.selectedId))
const node = computed(() => hit.value?.node || null)
const image = computed(() => node.value?.image || null)
const table = computed(() => node.value?.table || null)
const imageWidth = computed(() => Math.round(image.value?.displayW || image.value?.w || 0))
const hasBranch = computed(() => !!hit.value?.parent)
const branchLine = computed(() => node.value?.style?.branchLine || 'solid')
const branchArrow = computed(() => node.value?.style?.branchArrow || 'none')
const hasContent = computed(() => hasBranch.value || !!image.value || !!table.value)

const lineOptions = computed(() => [
  { value: 'solid', label: t('实线') },
  { value: 'dashed', label: t('虚线') },
  { value: 'dotted', label: t('点线') },
])

const arrowOptions = computed(() => [
  { value: 'none', label: t('无箭头') },
  { value: 'end', label: t('指向子节点') },
  { value: 'start', label: t('指向父节点') },
  { value: 'both', label: t('双向箭头') },
])

function setImageWidth(event) {
  updateNodeImageSize(state.selectedId, Number(event.target.value))
}

function setBranchLine(value) {
  updateNodeBranchStyle({ line: value })
}

function setBranchArrow(value) {
  updateNodeBranchStyle({ arrow: value })
}

function adjustCol(delta) {
  if (!table.value) return
  const colWidths = table.value.colWidths.map((width) => Math.max(36, Math.min(320, width + delta)))
  updateNodeTable({ colWidths })
}

function adjustRow(delta) {
  if (!table.value) return
  const rowHeights = table.value.rowHeights.map((height) => Math.max(24, Math.min(160, height + delta)))
  updateNodeTable({ rowHeights })
}

function removeImage() {
  removeNodeImage(state.selectedId)
}

function removeTable() {
  removeNodeTable(state.selectedId)
}
</script>

<template>
  <div class="sheet-mask" @click.self="emit('close')">
    <section class="settings-sheet" role="dialog" :aria-label="t('功能')">
      <div class="sheet-grabber"></div>
      <header class="sheet-head">
        <h2>{{ t('功能') }}</h2>
        <button class="icon-btn" :aria-label="t('关闭功能面板')" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </header>
      <div class="sheet-body">
        <div v-if="hasBranch" class="settings-group">
          <div class="settings-label">{{ t('分支线') }}</div>
          <div class="adjust-field">
            <span class="adjust-field-label">{{ t('线型') }}</span>
            <div class="segmented adjust-segmented" role="group" :aria-label="t('线型')">
              <button
                v-for="item in lineOptions"
                :key="item.value"
                :class="{ active: branchLine === item.value }"
                @click="setBranchLine(item.value)"
              >{{ item.label }}</button>
            </div>
          </div>
          <div class="adjust-field">
            <span class="adjust-field-label">{{ t('箭头') }}</span>
            <div class="segmented adjust-segmented arrow-segmented" role="group" :aria-label="t('箭头')">
              <button
                v-for="item in arrowOptions"
                :key="item.value"
                :class="{ active: branchArrow === item.value }"
                @click="setBranchArrow(item.value)"
              >{{ item.label }}</button>
            </div>
          </div>
        </div>

        <div v-if="image" class="settings-group">
          <div class="settings-label">
            <span>{{ t('图片大小') }}</span>
            <small>{{ imageWidth }}px</small>
          </div>
          <input
            class="adjust-range"
            type="range"
            min="24"
            max="208"
            step="2"
            :value="imageWidth"
            :aria-label="t('图片显示宽度')"
            @input="setImageWidth"
          />
          <button class="adjust-remove" @click="removeImage">{{ t('删除图片') }}</button>
        </div>

        <div v-if="table" class="settings-group">
          <div class="settings-label">{{ t('表格') }}</div>
          <div class="adjust-grid">
            <div class="adjust-cell">
              <span class="adjust-cell-label">{{ t('行数') }}</span>
              <div class="stepper">
                <button :aria-label="t('减少行数')" @click="resizeTable(table.rows - 1, table.cols, state.selectedId)">−</button>
                <em>{{ table.rows }}</em>
                <button :aria-label="t('增加行数')" @click="resizeTable(table.rows + 1, table.cols, state.selectedId)">+</button>
              </div>
            </div>
            <div class="adjust-cell">
              <span class="adjust-cell-label">{{ t('列数') }}</span>
              <div class="stepper">
                <button :aria-label="t('减少列数')" @click="resizeTable(table.rows, table.cols - 1, state.selectedId)">−</button>
                <em>{{ table.cols }}</em>
                <button :aria-label="t('增加列数')" @click="resizeTable(table.rows, table.cols + 1, state.selectedId)">+</button>
              </div>
            </div>
            <div class="adjust-cell">
              <span class="adjust-cell-label">{{ t('行高') }}</span>
              <div class="stepper">
                <button :aria-label="t('减小行高')" @click="adjustRow(-4)">−</button>
                <em>{{ table.rowHeights[0] }}</em>
                <button :aria-label="t('增大行高')" @click="adjustRow(4)">+</button>
              </div>
            </div>
            <div class="adjust-cell">
              <span class="adjust-cell-label">{{ t('列宽') }}</span>
              <div class="stepper">
                <button :aria-label="t('减小列宽')" @click="adjustCol(-6)">−</button>
                <em>{{ table.colWidths[0] }}</em>
                <button :aria-label="t('增大列宽')" @click="adjustCol(6)">+</button>
              </div>
            </div>
          </div>
          <button class="adjust-remove" @click="removeTable">{{ t('删除表格') }}</button>
        </div>

        <p v-if="!hasContent" class="adjust-empty">{{ t('该节点暂无可调整的内容') }}</p>
      </div>
    </section>
  </div>
</template>
