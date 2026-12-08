<script setup>
import { computed } from 'vue'
import {
  findNode,
  removeNodeImage,
  removeNodeTable,
  resizeTable,
  state,
  updateNodeImageSize,
  updateNodeTable,
} from '../store/mindmap'

const emit = defineEmits(['close'])

const node = computed(() => findNode(state.selectedId)?.node || null)
const image = computed(() => node.value?.image || null)
const table = computed(() => node.value?.table || null)
const imageWidth = computed(() => Math.round(image.value?.displayW || image.value?.w || 0))

function setImageWidth(event) {
  updateNodeImageSize(state.selectedId, Number(event.target.value))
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
    <section class="settings-sheet" role="dialog" aria-label="调整图片或表格">
      <div class="sheet-grabber"></div>
      <header class="sheet-head">
        <h2>调整</h2>
        <button class="icon-btn" aria-label="关闭调整" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </header>
      <div class="sheet-body">
        <div v-if="image" class="settings-group">
          <div class="settings-label">
            <span>图片大小</span>
            <small>{{ imageWidth }}px</small>
          </div>
          <input
            class="adjust-range"
            type="range"
            min="24"
            max="208"
            step="2"
            :value="imageWidth"
            aria-label="图片显示宽度"
            @input="setImageWidth"
          />
          <button class="adjust-remove" @click="removeImage">删除图片</button>
        </div>

        <div v-if="table" class="settings-group">
          <div class="settings-label">表格</div>
          <div class="setting-row">
            <div class="row-text">
              <span>行数</span>
              <small>{{ table.rows }}</small>
            </div>
            <div class="stepper">
              <button aria-label="减少行数" @click="resizeTable(table.rows - 1, table.cols, state.selectedId)">−</button>
              <em>{{ table.rows }}</em>
              <button aria-label="增加行数" @click="resizeTable(table.rows + 1, table.cols, state.selectedId)">+</button>
            </div>
          </div>
          <div class="setting-row">
            <div class="row-text">
              <span>列数</span>
              <small>{{ table.cols }}</small>
            </div>
            <div class="stepper">
              <button aria-label="减少列数" @click="resizeTable(table.rows, table.cols - 1, state.selectedId)">−</button>
              <em>{{ table.cols }}</em>
              <button aria-label="增加列数" @click="resizeTable(table.rows, table.cols + 1, state.selectedId)">+</button>
            </div>
          </div>
          <div class="setting-row">
            <div class="row-text">
              <span>列宽</span>
              <small>{{ table.colWidths[0] }}px</small>
            </div>
            <div class="stepper">
              <button aria-label="减小列宽" @click="adjustCol(-6)">−</button>
              <button aria-label="增大列宽" @click="adjustCol(6)">+</button>
            </div>
          </div>
          <div class="setting-row">
            <div class="row-text">
              <span>行高</span>
              <small>{{ table.rowHeights[0] }}px</small>
            </div>
            <div class="stepper">
              <button aria-label="减小行高" @click="adjustRow(-4)">−</button>
              <button aria-label="增大行高" @click="adjustRow(4)">+</button>
            </div>
          </div>
          <button class="adjust-remove" @click="removeTable">删除表格</button>
        </div>
      </div>
    </section>
  </div>
</template>
