<script setup>
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { Capacitor } from '@capacitor/core'
import JSZip from 'jszip'
import DocThumb from './DocThumb.vue'
import ConfirmDialog from './ConfirmDialog.vue'
import FolderExportSheet from './FolderExportSheet.vue'
import LayoutPreview from './LayoutPreview.vue'
import ItemDetailSheet from './ItemDetailSheet.vue'
import StoragePanel from './StoragePanel.vue'
import { setLanguage, t } from '../i18n'
import { runUpdateCheck, updateState } from '../store/update'
import { APP_VERSION } from '../version'
import { BUILD_TIME } from 'virtual:build-time'

// 打包时由 vite 虚拟模块注入（ISO 时间），关于页展示；用来判断 APK 里是不是最新前端。
const buildTime = (() => {
  const date = BUILD_TIME ? new Date(BUILD_TIME) : null
  if (!date || Number.isNaN(date.getTime())) return ''
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`
})()
import { LAYOUT_OPTIONS } from '../model/layoutPresets'
import { parseMarkdown } from '../utils/markdownImport'
import { parseXmindFile } from '../utils/xmind'
import {
  createNewDocument,
  createNewFolder,
  documentNodeCount,
  duplicateDocument,
  duplicateFolder,
  folderItems,
  folderPath,
  loadDocumentForExport,
  moveDocument,
  moveFolder,
  moveItems,
  openDocument,
  openFolder,
  removeDocument,
  removeFolder,
  renameDocument,
  renameFolder,
  settings,
  state,
  THEMES,
} from '../store/mindmap'

const emit = defineEmits(['open-export', 'open-share'])

const query = ref('')
const renamingKey = ref('')
const renameDraft = ref('')
const showNewMenu = ref(false)
const newStep = ref('menu')
const tab = ref('files')
const moveItem = ref(null)
const pendingDelete = ref(null)
const deleting = ref(false)
const deleteError = ref('')
const importInput = ref(null)
const xmindInput = ref(null)
const zipInput = ref(null)
const importReport = ref(null)
const importError = ref('')
const importing = ref(false)
const folderExportItem = ref(null)
const collapsedFolders = reactive(new Set())
const morePage = ref('menu')
const appearanceOpen = ref(false)
const themeOpen = ref(false)
const languageOpen = ref(false)
const selectMode = ref(false)
const selectedItems = ref([])
const moveBatch = ref(null)
const detailItem = ref(null)
const moveError = ref('')

let pressTimer = null
let pressPoint = null
let pressItem = null
let suppressClickUntil = 0

const appearanceOptions = computed(() => [
  { value: 'light', label: t('浅色'), hint: t('始终使用浅色界面'), icon: 'M12 4.5v2M12 17.5v2M4.5 12h2M17.5 12h2M6.7 6.7l1.4 1.4M15.9 15.9l1.4 1.4M17.3 6.7l-1.4 1.4M8.1 15.9l-1.4 1.4M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Z' },
  { value: 'dark', label: t('深色'), hint: t('始终使用深色界面'), icon: 'M20 14.4A8 8 0 0 1 9.6 4 8 8 0 1 0 20 14.4Z' },
  { value: 'system', label: t('跟随系统'), hint: t('随设备外观自动切换'), icon: 'M8 3.5h8a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2ZM10.8 18.2h2.4' },
])

const languageOptions = [
  { value: 'system', label: '跟随系统' },
  { value: 'zh-CN', label: '简体中文' },
  { value: 'en', label: 'English' },
]

// iOS 浏览器才展示「添加到主屏幕」引导；原生包与 Android/桌面不显示。
const isIOSWeb = computed(() => {
  if (typeof navigator === 'undefined' || Capacitor.isNativePlatform()) return false
  const ua = navigator.userAgent || ''
  const ios = /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  if (!ios) return false
  return !window.navigator.standalone
})

const isIOSSafari = computed(() => {
  if (!isIOSWeb.value) return false
  return !/CriOS|FxiOS|EdgiOS|OPiOS|YaBrowser/.test(navigator.userAgent || '')
})

const menu = reactive({ visible: false, x: 0, y: 0, item: null })

watch(tab, (value) => {
  exitSelection()
  if (value === 'more') {
    morePage.value = 'menu'
    appearanceOpen.value = false
    themeOpen.value = false
    languageOpen.value = false
  }
})

watch(
  () => state.folderId,
  () => exitSelection()
)

watch(query, () => exitSelection())

const path = computed(() => folderPath(state.folderId))

// 文件/文件夹排序：按最近编辑时间或名称，支持正序/倒序。
function sortEntries(list) {
  const byName = settings.sortBy === 'name'
  const direction = settings.sortDir === 'asc' ? 1 : -1
  return [...list].sort((a, b) => {
    if (byName) {
      const left = String(a.title || '').trim()
      const right = String(b.title || '').trim()
      const result = left.localeCompare(right, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' })
      if (result) return result * direction
      return ((a.updatedAt || 0) - (b.updatedAt || 0)) * -1
    }
    const result = (a.updatedAt || 0) - (b.updatedAt || 0)
    if (result) return result * direction
    return String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN')
  })
}

// 排序收成一个方形图标按钮：点开后在弹层里选依据与方向，避免挤占搜索框宽度。
const sortOpen = ref(false)

const filteredFolders = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  const { folders } = folderItems()
  const matched = keyword
    ? folders.filter((folder) => (folder.title || '').toLowerCase().includes(keyword))
    : folders
  return sortEntries(matched)
})

function docText(doc) {
  const parts = []
  const walk = (node) => {
    parts.push(node.text || '')
    for (const child of node.children || []) walk(child)
  }
  walk(doc.root)
  return parts.join(' ').toLowerCase()
}

const filteredDocs = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  const { docs } = folderItems()
  const matched = keyword
    ? docs.filter(
        (doc) => (doc.title || '').toLowerCase().includes(keyword) || docText(doc).includes(keyword)
      )
    : docs
  return sortEntries(matched)
})

const items = computed(() => [
  ...filteredFolders.value.map((folder) => ({ kind: 'folder', id: folder.id, data: folder })),
  ...filteredDocs.value.map((doc) => ({ kind: 'doc', id: doc.id, data: doc })),
])

const totalFolders = computed(() => filteredFolders.value.length)
const totalDocs = computed(() => filteredDocs.value.length)

const movingItems = computed(() => {
  if (moveBatch.value) return moveBatch.value
  return moveItem.value ? [moveItem.value] : []
})

const movingFolderIds = computed(() => {
  const blocked = new Set()
  for (const item of movingItems.value) {
    if (item.kind !== 'folder') continue
    const stack = [item.id]
    while (stack.length) {
      const id = stack.pop()
      if (!id || blocked.has(id)) continue
      blocked.add(id)
      for (const folder of state.folders) {
        if (folder.parentId === id) stack.push(folder.id)
      }
    }
  }
  return blocked
})

// 文件夹不能移动到自身或自身的子目录，选择器中直接禁用这些目标。
const blockedMoveFolderIds = movingFolderIds

const moveSheetOpen = computed(() => !!moveItem.value || !!moveBatch.value)
const moveSheetTitle = computed(() =>
  moveBatch.value ? t('移动 {n} 项', { n: moveBatch.value.length }) : t('移动到')
)

const moreTitle = computed(() => {
  if (morePage.value === 'storage') return t('存储管理')
  if (morePage.value === 'help') return t('使用说明')
  if (morePage.value === 'about') return t('关于')
  return ''
})

const helpOpen = reactive(new Set())
const helpSections = computed(() => [
  {
    key: 'browse',
    title: t('文件与新建'),
    items: [
      t('底部「文件 / 更多」切换主页功能。'),
      t('右上角「新建」可创建导图、大纲或文件夹。'),
      t('点击文件夹进入下一级；返回键或左上角返回上一级。'),
      t('长按文件卡片进入多选，可批量移动或批量删除。'),
      t('文件卡片菜单里的「导出」直接导出该文件，不会先打开导图。'),
    ],
  },
  {
    key: 'outline',
    title: t('大纲工具栏'),
    items: [
      t('大纲顶部格式栏与导图一致：加粗、斜体、下划线、字号、对齐与文字颜色。'),
      t('右侧九宫格是「插入与工具」菜单：「插入」展开插入表格 / 插入图片 / 插入链接三个次级项。'),
      t('「表格工具」只在当前节点含表格时出现，「图片工具」只在含图片时出现，条件不满足的入口不会显示。'),
      t('大纲的「表格工具」是精简版，只保留表格相关项：行数列数、当前行高与列宽、全部行高列宽与统一 / 混合、删除表格。'),
      t('对齐按钮常驻顶部格式栏：水平左 / 中 / 右与垂直上 / 中 / 下，表格里作用于当前单元格，普通节点作用于节点文字。'),
      t('「链接工具」只在当前节点有链接时出现，与导图工具面板里的链接区块是同一份。'),
    ],
  },
  {
    key: 'node',
    title: t('节点与编辑'),
    items: [
      t('单击节点：选中并居中显示。'),
      t('双击节点：就地进入编辑，编辑框就是节点本身，字号与位置不会跳动。'),
      t('只在编辑状态显示上方格式栏；仅选中节点时不弹格式栏。'),
      t('空格、行首缩进与换行都会原样保存；空节点也会保留。'),
      t('编辑态按住节点可拖动；按住后直接松开会打开节点菜单。'),
      t('全局撤销 / 重做覆盖编辑、表格与样式修改。'),
    ],
  },
  {
    key: 'format',
    title: t('文字格式'),
    items: [
      t('格式栏与底部「＋」面板可设置加粗、斜体、下划线、字号、文字颜色与节点背景。'),
      t('字体颜色与底色打开同一个调色板：色相 × 明度的颜色网格，可输入 #RRGGBB、hex 片段或 rgb(…) 搜索，回车即可定位。'),
      t('调色板点「确定」才生效，取消不改变内容，生效后不退出编辑；下方「最近使用」记住 5 个颜色，重开应用仍在。'),
      t('字号、字间距、行间距、行高与列宽的 ＋/− 支持长按连续调整，松手即停，一次长按只记一条撤销。'),
      t('对齐按段落生效，同一节点内可以逐行设置左 / 中 / 右。'),
      t('文档设置里可关闭自动换行，让长文本按内容的单行宽度展示。'),
    ],
  },
  {
    key: 'table',
    title: t('图片与表格'),
    items: [
      t('底部工具栏 ＋ 可插入图片或表格，图片支持多选：一次选多张会按顺序追加到节点，节点里可有多张图，默认纵向堆叠、各自按比例缩放。'),
      t('图片工具里的「排列方式」可切垂直 / 水平：多张图且未单独选中某张时生效。垂直时所有图片同宽、水平时所有图片同高，尺寸滑块调的就是这个统一值，整组等比缩放，不重叠也不溢出节点；切换可撤销。'),
      t('大纲里一个节点的所有图片都会显示：点任意一张即可选中（主色描边），此时删除只作用于这一张；排列方式与尺寸调整跟导图共用同一份设置。'),
      t('点节点里的某张图片可单独选中它（描边高亮），此时工具面板的尺寸与删除只作用于这张；没有选中图片时作用于全部。再点一次已选中的图片可放大查看。'),
      t('双击带表格的节点即可编辑单元格，点击单元格可原地改字。'),
      t('工具面板可增减行数与列数，也能拖动表格分界线改列宽、行高，画布即时刷新。'),
      t('「当前行 / 当前列」跟随最后点击的单元格；「统一」把整表刷成同一行高或列宽，「混合」时各行各列独立，只能逐项调整。'),
      t('对齐按钮常驻顶部格式栏，水平（左 / 中 / 右）与垂直（上 / 中 / 下）都在：表格里作用于当前单元格，普通节点作用于节点文字。'),
      t('编辑态打开工具面板不会退出编辑，行高列宽与增删行列实时生效，关闭面板后光标仍在原处。'),
    ],
  },
  {
    key: 'branch',
    title: t('分支线与关联线'),
    items: [
      t('工具面板的「分支线」一行图标可切换实线 / 虚线 / 点线与箭头方向。'),
      t('带链接的节点右上角有链接徽标，点它用浏览器打开（只读时也能点）；工具面板的「链接工具」可查看、修改、删除链接。'),
      t('关联线支持颜色、实线与虚线，选中后可删除。'),
    ],
  },
  {
    key: 'gesture',
    title: t('手势与画布'),
    items: [
      t('空白处拖动平移画布，双指捏合缩放；手势期间不会退出编辑。'),
      t('只读模式下节点不可拖动，避免误操作。'),
      t('键盘弹出时会自动避让，光标始终留在可视区。'),
    ],
  },
  {
    key: 'readonly',
    title: t('只读模式'),
    items: [
      t('只读时底部工具栏只渲染可用按钮：不可用的直接隐藏不占位，剩余按钮按屏宽均分，图标不变形。'),
      t('选中节点后再点节点里的图片即可放大查看（未选中时这一下仍是选中/拖动节点）：滚轮或双指缩放、拖动平移、双击还原，Esc 或右上角关闭；只读与编辑态都能用，编辑时点图片不会打断输入。'),
      t('底部「搜索」按关键词查标题与正文（不区分大小写），结果带层级路径，点一条即选中并居中该节点，无结果会提示。'),
      t('图片最大显示宽度比原来提高 50%，导出沿用同一尺寸，始终按原始比例显示、不拉伸。'),
    ],
  },
  {
    key: 'io',
    title: t('导入与导出'),
    items: [
      t('支持导入 Markdown、XMind 和 ZIP 压缩包；Markdown 往返会保留层级、表格与行内格式。'),
      t('ZIP 会按包内目录还原文件夹，并跳过无法识别的文件。'),
      t('可导出 PNG（1x～10x）、PDF、XMind、Markdown 与纯文本。'),
      t('画布、图片与表格和导出共用同一份排版结果，导出的位置、换行与对齐与所见一致。'),
    ],
  },
  {
    key: 'cache',
    title: t('历史版本与缓存'),
    items: [
      t('打开文件前会自动保留最近 3 个历史版本。'),
      t('在「文档设置 → 历史版本」中查看并还原。'),
      t('历史版本属于缓存，「更多 → 存储管理 → 清理」会全部删除。'),
    ],
  },
  {
    key: 'icons',
    title: t('图标说明'),
  },
])

// 图标说明复用界面实际使用的 SVG，保证与真实按钮一致。
const iconHelpItems = computed(() => [
  {
    icons: [
      '<path d="M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" />',
      '<circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none" />',
    ],
    text: t('底部导航：切换文件列表与更多设置。'),
  },
  {
    icons: ['<path d="M12 5v14M5 12h14" />'],
    text: t('右上角新建：创建导图、大纲或文件夹。'),
  },
  {
    icons: [
      '<circle cx="5" cy="12" r="1.7" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.7" fill="currentColor" stroke="none" />',
    ],
    text: t('文件卡片菜单：导出、移动、复制、详情、分享、重命名和删除。'),
  },
  {
    icons: ['<path d="M15 5l-7 7 7 7" />'],
    text: t('返回：回到上一级或上一页。'),
  },
  {
    icons: [
      '<path d="M4 6h16M6.5 12h13M9 18h10" />',
      '<circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none" /><circle cx="5" cy="7" r="1.5" fill="currentColor" stroke="none" /><circle cx="5" cy="17" r="1.5" fill="currentColor" stroke="none" /><path d="M7 8.2l3 2.6M7 15.8l3-2.6" />',
    ],
    text: t('视图切换：在导图与大纲之间切换。'),
  },
  {
    icons: [
      '<path d="M9 14L4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H12" />',
      '<path d="M15 14l5-5-5-5" /><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H12" />',
    ],
    text: t('撤销 / 重做：回退或恢复最近一次修改。'),
  },
  {
    icons: [
      '<path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17v3Z" /><path d="M13.5 6.5l3 3" />',
      '<rect x="4.5" y="10" width="15" height="10" rx="2.5" /><path d="M8 10V7.5a4 4 0 0 1 8 0V10" />',
    ],
    text: t('铅笔表示当前只读、点击进入编辑；锁形表示编辑中、点击切回只读。'),
  },
  {
    icons: [
      '<circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />',
    ],
    text: t('设置：打开文档设置。'),
  },
  {
    icons: [
      '<rect x="2.5" y="8.5" width="7" height="7" rx="2" /><path d="M9.5 12h4.2M13.7 12l4.3-4.6M13.7 12l4.3 4.6" /><circle cx="19.5" cy="6.6" r="1.5" /><circle cx="19.5" cy="17.4" r="1.5" />',
    ],
    text: t('新增分支：为选中节点添加子节点。'),
  },
  {
    icons: [
      '<rect x="2.5" y="5" width="8" height="6" rx="2" /><rect x="13.5" y="5" width="8" height="6" rx="2" opacity="0.45" /><path d="M12 14v6M9 17h6" />',
    ],
    text: t('新增同类：为选中节点添加同级节点。'),
  },
  {
    icons: ['<path d="M20 4v7a4 4 0 0 1-4 4H5" /><path d="M9 10l-5 5 5 5" />'],
    text: t('换行：在节点内插入换行。'),
  },
  {
    icons: [
      '<path d="M4 20h16" stroke="#EAB308" /><path d="M8.2 16.2 16.5 8a2.1 2.1 0 0 1 3 3l-8.3 8.2H8.2Z" /><path d="M7 13h4" />',
    ],
    text: t('荧光：为选中文字加黄色高亮。'),
  },
  {
    icons: [
      '<rect x="4" y="4" width="6.6" height="6.6" rx="1.8" /><rect x="13.4" y="4" width="6.6" height="6.6" rx="1.8" /><rect x="4" y="13.4" width="6.6" height="6.6" rx="1.8" /><rect x="13.4" y="13.4" width="6.6" height="6.6" rx="1.8" />',
    ],
    text: t('插入与工具：插入表格 / 图片 / 链接，或打开表格、图片工具。'),
  },
  {
    icons: ['<circle cx="12" cy="12" r="8.5" /><path d="M8 12h8" />'],
    text: t('收起 / 展开：收起或展开选中分支。'),
  },
  {
    icons: [
      '<path d="M8 3.5H5.5a2 2 0 0 0-2 2V8M16 3.5h2.5a2 2 0 0 1 2 2V8M8 20.5H5.5a2 2 0 0 1-2-2V16M16 20.5h2.5a2 2 0 0 0 2-2V16" /><circle cx="12" cy="12" r="2.2" />',
    ],
    text: t('居中：让整张导图适配画布。'),
  },
  {
    icons: ['<path d="M12 5v14M5 12h14" />'],
    text: t('底部工具栏 ＋：打开字间距、行间距和插入图片、表格、链接。'),
  },
  {
    icons: ['<circle cx="12" cy="12" r="8.5" /><path d="M8 12h8M12 8v8" />'],
    text: t('节点旁 ＋：分支被收起时出现，点击展开子节点。'),
  },
])

function openHelpPage() {
  helpOpen.clear()
  morePage.value = 'help'
}

function closeHelpPage() {
  helpOpen.clear()
  morePage.value = 'menu'
}

function goMoreMenu() {
  if (morePage.value === 'help') closeHelpPage()
  else morePage.value = 'menu'
}

function toggleHelp(key) {
  if (helpOpen.has(key)) helpOpen.delete(key)
  else helpOpen.add(key)
}

function itemKey(item) {
  return `${item.kind}-${item.id}`
}

function isSelected(item) {
  const key = itemKey(item)
  return selectedItems.value.some((entry) => itemKey(entry) === key)
}

const selectedCount = computed(() => selectedItems.value.length)

const allSelected = computed(
  () => items.value.length > 0 && items.value.every((item) => isSelected(item))
)

const folderChoices = computed(() => {
  const result = []
  const walk = (parentId, depth) => {
    state.folders
      .filter((folder) => (folder.parentId || null) === (parentId || null))
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
      .forEach((folder) => {
        const hasChildren = state.folders.some((item) => item.parentId === folder.id)
        result.push({
          id: folder.id,
          title: folder.title,
          depth,
          hasChildren,
          disabled: blockedMoveFolderIds.value.has(folder.id),
        })
        if (!collapsedFolders.has(folder.id)) walk(folder.id, depth + 1)
      })
  }
  walk(null, 0)
  return result
})

const parentFolderId = computed(() => {
  if (!state.folderId) return null
  return state.folders.find((folder) => folder.id === state.folderId)?.parentId || null
})

function toggleFolder(id) {
  if (collapsedFolders.has(id)) collapsedFolders.delete(id)
  else collapsedFolders.add(id)
}

function folderDocs(folderId) {
  const ids = new Set([folderId])
  let changed = true
  while (changed) {
    changed = false
    for (const folder of state.folders) {
      if (folder.parentId && ids.has(folder.parentId) && !ids.has(folder.id)) {
        ids.add(folder.id)
        changed = true
      }
    }
  }
  return state.docs.filter((doc) => ids.has(doc.folderId))
}

function folderStats(folderId) {
  let docs = 0
  let folders = 0
  const stack = [folderId]
  const seen = new Set()
  while (stack.length) {
    const id = stack.pop()
    if (seen.has(id)) continue
    seen.add(id)
    for (const folder of state.folders) {
      if ((folder.parentId || null) === id) {
        folders += 1
        stack.push(folder.id)
      }
    }
    docs += state.docs.filter((doc) => (doc.folderId || null) === id).length
  }
  return { docs, folders }
}

function relativeTime(timestamp) {
  if (!timestamp) return t('刚刚')
  const diff = Date.now() - timestamp
  const minute = 60 * 1000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return t('刚刚')
  if (diff < hour) return t('{n} 分钟前', { n: Math.floor(diff / minute) })
  if (diff < day) return t('{n} 小时前', { n: Math.floor(diff / hour) })
  if (diff < day * 2) return t('昨天')
  const date = new Date(timestamp)
  return t('{m} 月 {d} 日', { m: date.getMonth() + 1, d: date.getDate() })
}

function itemMeta(item) {
  if (item.kind === 'folder') {
    const stats = folderStats(item.id)
    return t('{docs} 个文件 · {folders} 个子文件夹', { docs: stats.docs, folders: stats.folders })
  }
  return t('{time} · {nodes} 个节点', {
    time: relativeTime(item.data.updatedAt),
    nodes: documentNodeCount(item.data),
  })
}

function openItem(item) {
  if (renamingKey.value) return
  if (item.kind === 'folder') {
    query.value = ''
    openFolder(item.id)
  } else {
    openDocument(item.id)
  }
}

/* ------------------------------ 多选 ------------------------------ */

function exitSelection() {
  selectMode.value = false
  selectedItems.value = []
  moveBatch.value = null
  moveError.value = ''
}

function toggleSelect(item) {
  const key = itemKey(item)
  const index = selectedItems.value.findIndex((entry) => itemKey(entry) === key)
  if (index >= 0) selectedItems.value.splice(index, 1)
  else selectedItems.value.push(item)
  if (!selectedItems.value.length) selectMode.value = false
}

function selectAllVisible() {
  if (allSelected.value) {
    // 只清空勾选，仍保留多选状态，方便继续点选其它项目。
    selectedItems.value = []
    return
  }
  selectedItems.value = [...items.value]
  selectMode.value = true
}

function clearLongPress() {
  if (pressTimer) clearTimeout(pressTimer)
  pressTimer = null
  pressPoint = null
  pressItem = null
}

function startLongPress(event, item) {
  if (selectMode.value || renamingKey.value) return
  if (event.button !== undefined && event.button !== 0) return
  if (event.target?.closest?.('.card-actions')) return
  clearLongPress()
  pressPoint = { x: event.clientX, y: event.clientY }
  pressItem = item
  pressTimer = setTimeout(() => {
    pressTimer = null
    const target = pressItem
    pressItem = null
    if (!target) return
    selectMode.value = true
    if (!isSelected(target)) toggleSelect(target)
    suppressClickUntil = Date.now() + 700
    try {
      navigator.vibrate?.(12)
    } catch {
      /* ignore */
    }
  }, 480)
}

function handlePressMove(event) {
  if (!pressTimer || !pressPoint) return
  if (
    Math.abs(event.clientX - pressPoint.x) > 10 ||
    Math.abs(event.clientY - pressPoint.y) > 10
  ) {
    clearLongPress()
  }
}

function onItemClick(item, event) {
  if (Date.now() < suppressClickUntil) {
    event?.preventDefault?.()
    return
  }
  if (selectMode.value) {
    toggleSelect(item)
    return
  }
  openItem(item)
}

onBeforeUnmount(clearLongPress)


function navigate(folderId) {
  query.value = ''
  openFolder(folderId)
}

function createDoc(mode, layout) {
  showNewMenu.value = false
  newStep.value = 'menu'
  createNewDocument(mode === 'outline' ? t('新建大纲') : t('未命名导图'), {
    mode,
    folderId: state.folderId,
    settings: layout ? { layout } : undefined,
  })
}

async function createFolder() {
  showNewMenu.value = false
  const folder = await createNewFolder(t('新建文件夹'), state.folderId)
  if (folder) startRename({ kind: 'folder', id: folder.id, data: folder })
}

function startRename(item) {
  renamingKey.value = `${item.kind}-${item.id}`
  renameDraft.value = item.data.title
  nextTick(() => {
    const input = document.querySelector('.rename-input')
    input?.focus()
    input?.select()
  })
}

async function commitRename(item) {
  if (renamingKey.value !== `${item.kind}-${item.id}`) return
  const value = renameDraft.value
  renamingKey.value = ''
  if (!value.trim() || value.trim() === item.data.title) return
  if (item.kind === 'folder') await renameFolder(item.id, value)
  else await renameDocument(item.id, value)
}

function cancelRename() {
  renamingKey.value = ''
}

function deleteFromMenu(item) {
  closeMenu()
  deleteError.value = ''
  pendingDelete.value = item || null
}

const deleteTitle = computed(() =>
  pendingDelete.value?.kind === 'folder' ? t('删除这个文件夹？') : t('删除这个文件？')
)

const deleteMessage = computed(() => {
  const item = pendingDelete.value
  if (!item) return ''
  if (item.kind === 'folder') {
    const stats = folderStats(item.id)
    return t('「{title}」及其中 {docs} 个文件、{folders} 个子文件夹将被永久删除，无法恢复。', {
      title: item.data.title,
      docs: stats.docs,
      folders: stats.folders,
    })
  }
  return t('「{title}」将被永久删除，无法恢复。', {
    title: item.data.title || t('未命名导图'),
  })
})

async function confirmDelete() {
  const item = pendingDelete.value
  if (!item || deleting.value) return
  deleting.value = true
  deleteError.value = ''
  try {
    if (item.kind === 'folder') await removeFolder(item.id)
    else await removeDocument(item.id)
    pendingDelete.value = null
  } catch (error) {
    deleteError.value = error?.message || t('删除失败，请重试')
  } finally {
    deleting.value = false
  }
}

function cancelDelete() {
  if (deleting.value) return
  pendingDelete.value = null
  deleteError.value = ''
}

/* 多选批量删除：与单条删除共用一套确认弹窗与错误提示。 */
const batchDeleteOpen = ref(false)
const batchDeleting = ref(false)
const batchDeleteError = ref('')

const batchDeleteMessage = computed(() =>
  t('已选 {n} 项将被永久删除，无法恢复；文件夹内的文件会一并删除。', {
    n: selectedItems.value.length,
  })
)

function deleteSelected() {
  if (!selectedItems.value.length) return
  batchDeleteError.value = ''
  batchDeleteOpen.value = true
}

function cancelBatchDelete() {
  if (batchDeleting.value) return
  batchDeleteOpen.value = false
  batchDeleteError.value = ''
}

async function confirmBatchDelete() {
  if (batchDeleting.value) return
  const targets = [...selectedItems.value]
  if (!targets.length) {
    batchDeleteOpen.value = false
    return
  }
  batchDeleting.value = true
  batchDeleteError.value = ''
  try {
    for (const item of targets) {
      if (item.kind === 'folder') await removeFolder(item.id)
      else await removeDocument(item.id)
    }
    batchDeleteOpen.value = false
    exitSelection()
  } catch (error) {
    batchDeleteError.value = error?.message || t('删除失败，请重试')
  } finally {
    batchDeleting.value = false
  }
}

function openItemMenu(event, item) {
  event.stopPropagation()
  const rect = event.currentTarget.getBoundingClientRect()
  const width = 168
  const height = item.kind === 'doc' ? 300 : 270
  menu.item = item
  menu.x = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
  menu.y = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - height - 8))
  menu.visible = true
}

function closeMenu() {
  menu.visible = false
  menu.item = null
}

function exportItem(item) {
  closeMenu()
  if (!item || item.kind !== 'doc') return
  // 文件列表里直接导出：只把文档装载进编辑数据，不切到导图页。
  loadDocumentForExport(item.id)
  emit('open-export')
}

function shareItem(item) {
  closeMenu()
  if (!item || item.kind !== 'doc') return
  openDocument(item.id)
  emit('open-share')
}

function openNewSheet() {
  importError.value = ''
  newStep.value = 'menu'
  showNewMenu.value = true
}

function triggerImport() {
  importError.value = ''
  importInput.value?.click()
}

function triggerXmindImport() {
  importError.value = ''
  xmindInput.value?.click()
}

async function onXmindFile(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file || importing.value) return
  importing.value = true
  importError.value = ''
  try {
    const result = await parseXmindFile(file)
    showNewMenu.value = false
    await createNewDocument(result.title, { root: result.root, folderId: state.folderId })
  } catch (error) {
    importError.value = error?.message || t('导入 XMind 失败，请检查文件')
  } finally {
    importing.value = false
  }
}

async function onImportFile(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file || importing.value) return
  importing.value = true
  importError.value = ''
  importNotice.value = ''
  try {
    const text = await file.text()
    const fallback = file.name.replace(/\.md$/i, '').trim() || t('导入的导图')
    const { title, root, warnings } = await parseMarkdown(text, fallback)
    showNewMenu.value = false
    if (warnings?.length) {
      // 有降级项时不直接打开文档，先展示一次提示，避免静默丢弃内容。
      await createNewDocument(title, { root, folderId: state.folderId, open: false })
      importReport.value = {
        docs: 1,
        folders: 0,
        skipped: [],
        notes: [`${file.name}：${warnings.join('；')}`],
        error: '',
      }
    } else {
      await createNewDocument(title, { root, folderId: state.folderId })
    }
  } catch (error) {
    importError.value = error?.message || t('导入失败，请检查 Markdown 文件')
  } finally {
    importing.value = false
  }
}

function triggerZipImport() {
  importError.value = ''
  zipInput.value?.click()
}

function zipBaseName(path) {
  const name = String(path || '').split('/').pop() || ''
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

async function ensureZipFolder(segments, rootId, cache, stats) {
  let parentId = rootId
  let key = ''
  for (const segment of segments) {
    const name = String(segment || '').trim()
    if (!name || name === '.' || name === '..') continue
    key = key ? `${key}/${name}` : name
    if (cache.has(key)) {
      parentId = cache.get(key)
      continue
    }
    let folder = state.folders.find(
      (item) => (item.parentId || null) === (parentId || null) && item.title === name
    )
    if (!folder) {
      folder = await createNewFolder(name, parentId)
      stats.folders += 1
    }
    cache.set(key, folder.id)
    parentId = folder.id
  }
  return parentId
}

async function onZipFile(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file || importing.value) return
  importing.value = true
  importError.value = ''
  const report = { docs: 0, folders: 0, skipped: [], notes: [], error: '' }
  try {
    const zip = await JSZip.loadAsync(await file.arrayBuffer())
    const entries = Object.values(zip.files)
      .filter((entry) => !entry.dir)
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    const folderCache = new Map()
    for (const entry of entries) {
      const path = String(entry.name || '').replace(/\\/g, '/')
      const name = path.split('/').pop() || path
      if (
        path.startsWith('__MACOSX/') ||
        path.includes('/__MACOSX/') ||
        name === '.DS_Store' ||
        name === 'Thumbs.db' ||
        name.startsWith('._')
      ) {
        report.skipped.push({ name: path, reason: t('系统或隐藏文件') })
        continue
      }
      const parts = path.split('/')
      const fileName = parts.pop() || ''
      const lower = fileName.toLowerCase()
      if (!lower.endsWith('.md') && !lower.endsWith('.xmind')) {
        report.skipped.push({
          name: path,
          reason: lower.includes('.')
            ? t('不支持的文件类型（.{ext}）', { ext: lower.split('.').pop() })
            : t('缺少可识别的扩展名'),
        })
        continue
      }
      try {
        const folderId = await ensureZipFolder(parts, state.folderId, folderCache, report)
        if (lower.endsWith('.md')) {
          const text = await entry.async('string')
          const fallback = zipBaseName(fileName) || t('导入的导图')
          const { title, root, warnings } = await parseMarkdown(text, fallback)
          if (warnings?.length) report.notes.push(`${fileName}：${warnings.join('；')}`)
          await createNewDocument(title, { root, folderId, open: false })
        } else {
          const result = await parseXmindFile({
            name: fileName,
            arrayBuffer: () => entry.async('arraybuffer'),
          })
          await createNewDocument(result.title, { root: result.root, folderId, open: false })
        }
        report.docs += 1
      } catch (error) {
        report.skipped.push({
          name: path,
          reason: error?.message || t('文件解析失败'),
        })
      }
    }
    showNewMenu.value = false
    importReport.value = report
  } catch (error) {
    showNewMenu.value = false
    importReport.value = { docs: 0, folders: 0, skipped: [], notes: [], error: error?.message || t('压缩包无法读取') }
  } finally {
    importing.value = false
  }
}

function prepareMoveSheet() {
  closeMenu()
  moveError.value = ''
  collapsedFolders.clear()
  state.folders.forEach((folder) => {
    if (state.folders.some((child) => child.parentId === folder.id)) collapsedFolders.add(folder.id)
  })
}

function closeMoveSheet() {
  moveItem.value = null
  moveBatch.value = null
  moveError.value = ''
}

function moveTarget(item) {
  prepareMoveSheet()
  moveBatch.value = null
  moveItem.value = item
}

function openBatchMove() {
  if (!selectedItems.value.length) return
  prepareMoveSheet()
  moveItem.value = null
  moveBatch.value = [...selectedItems.value]
}

function exportFolder(item) {
  closeMenu()
  if (!item || item.kind !== 'folder') return
  folderExportItem.value = item
}

const folderExportDocs = computed(() =>
  folderExportItem.value ? folderDocs(folderExportItem.value.id) : []
)

async function confirmMove(folderId) {
  if (moveBatch.value) {
    const result = await moveItems(moveBatch.value, folderId)
    if (result.failed) {
      moveError.value = t('部分项目无法移动到该目录，请重试')
      return
    }
    moveBatch.value = null
    exitSelection()
    return
  }
  const item = moveItem.value
  if (!item) return
  if (item.kind === 'folder') {
    const ok = await moveFolder(item.id, folderId)
    if (!ok) {
      moveError.value = t('不能把文件夹移动到自身或子目录')
      return
    }
  } else {
    await moveDocument(item.id, folderId)
  }
  moveItem.value = null
}

async function duplicateItem(item) {
  closeMenu()
  if (!item) return
  if (item.kind === 'folder') await duplicateFolder(item.id)
  else await duplicateDocument(item.id)
}

function openDetail(item) {
  closeMenu()
  if (item) detailItem.value = item
}

function renameFromMenu(item) {
  closeMenu()
  if (item) startRename(item)
}

/** 返回键按 Home 内部层级逐级消费；返回 false 时才允许退出应用。 */
function handleBack() {
  if (importReport.value) {
    importReport.value = null
    return true
  }
  if (menu.visible) {
    closeMenu()
    return true
  }
  if (showNewMenu.value) {
    showNewMenu.value = false
    return true
  }
  if (pendingDelete.value) {
    cancelDelete()
    return true
  }
  if (moveSheetOpen.value) {
    closeMoveSheet()
    return true
  }
  if (folderExportItem.value) {
    folderExportItem.value = null
    return true
  }
  if (detailItem.value) {
    detailItem.value = null
    return true
  }
  if (selectMode.value) {
    exitSelection()
    return true
  }
  if (tab.value === 'more') {
    if (themeOpen.value) {
      themeOpen.value = false
      return true
    }
    if (appearanceOpen.value) {
      appearanceOpen.value = false
      return true
    }
    if (languageOpen.value) {
      languageOpen.value = false
      return true
    }
    if (morePage.value !== 'menu') {
      // 使用说明等子页面内，返回键先回更多首页，而不是先收起分类。
      if (morePage.value === 'help') closeHelpPage()
      else morePage.value = 'menu'
      return true
    }
    if (helpOpen.size) {
      helpOpen.clear()
      return true
    }
    tab.value = 'files'
    return true
  }
  if (state.folderId) {
    openFolder(parentFolderId.value)
    return true
  }
  return false
}

defineExpose({ handleBack })
</script>

<template>
  <div class="home">
    <div v-show="tab === 'files'" class="home-pane">
      <header v-if="!selectMode" class="home-head">
        <div class="home-brand">
          <span class="home-logo" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
              <circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" />
              <circle cx="4.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
              <circle cx="18.5" cy="6" r="1.6" fill="currentColor" stroke="none" />
              <circle cx="18.5" cy="18" r="1.6" fill="currentColor" stroke="none" />
              <path d="M6.1 12h3.3M14.6 11.2l2.5-3.4M14.6 12.8l2.5 3.4" />
            </svg>
          </span>
          <h1>AeroMindmap</h1>
        </div>

        <div class="new-wrap">
          <button class="new-doc-btn" @click="openNewSheet">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <path d="M12 5v14M5 12h14" />
            </svg>
            {{ t('新建') }}
          </button>
          <input
            ref="importInput"
            type="file"
            accept=".md,text/markdown"
            style="display: none"
            @change="onImportFile"
          />
          <input
            ref="xmindInput"
            type="file"
            accept=".xmind,application/vnd.xmind.workbook,application/zip"
            style="display: none"
            @change="onXmindFile"
          />
          <input
            ref="zipInput"
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            style="display: none"
            @change="onZipFile"
          />
        </div>
      </header>

      <header v-else class="home-head select-head">
        <button class="text-btn" @click="exitSelection">{{ t('取消') }}</button>
        <strong class="select-title">{{ t('已选择 {n} 项', { n: selectedCount }) }}</strong>
        <button class="text-btn" @click="selectAllVisible">
          {{ allSelected ? t('取消全选') : t('全选') }}
        </button>
      </header>

      <div v-if="showNewMenu" class="sheet-mask" @click.self="showNewMenu = false">
        <section class="settings-sheet" role="dialog" :aria-label="t('新建')">
          <div class="sheet-grabber"></div>
          <header class="sheet-head">
            <h2>{{ newStep === 'menu' ? t('新建') : t('选择导图样式') }}</h2>
            <button class="icon-btn" :aria-label="t('关闭新建')" @click="showNewMenu = false">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </header>
          <div class="sheet-body">
            <template v-if="newStep === 'menu'">
              <div class="settings-group">
                <div class="settings-label">{{ t('新建') }}</div>
                <button class="export-item" :disabled="importing" @click="newStep = 'layout'">
                <span class="export-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                    <circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none" />
                    <circle cx="5" cy="7" r="1.6" fill="currentColor" stroke="none" />
                    <circle cx="5" cy="17" r="1.6" fill="currentColor" stroke="none" />
                    <path d="M7 8.2l3 2.6M7 15.8l3-2.6" />
                  </svg>
                </span>
                <span class="export-text"><strong>{{ t('新建导图') }}</strong></span>
              </button>
              <button class="export-item" :disabled="importing" @click="createDoc('outline')">
                <span class="export-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                    <path d="M4 6h16M4 12h11M4 18h13" />
                  </svg>
                </span>
                <span class="export-text"><strong>{{ t('新建大纲') }}</strong></span>
              </button>
              <button class="export-item" :disabled="importing" @click="createFolder">
                <span class="export-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" />
                  </svg>
                </span>
                <span class="export-text"><strong>{{ t('新建文件夹') }}</strong></span>
              </button>
              </div>
              <div class="settings-group">
                <div class="settings-label">{{ t('导入') }}</div>
                <button class="export-item" :disabled="importing" @click="triggerImport">
                <span class="export-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M12 16V4M7 9l5-5 5 5M5 20h14" />
                  </svg>
                </span>
                <span class="export-text">
                  <strong>{{ importing ? t('导入 Markdown · 导入中…') : t('导入 Markdown') }}</strong>
                </span>
              </button>
              <button class="export-item" :disabled="importing" @click="triggerXmindImport">
                <span class="export-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M5 4h9l5 5v11H5Z" />
                    <path d="M14 4v5h5M12 11v6M9.5 14.5 12 17l2.5-2.5" />
                  </svg>
                </span>
                <span class="export-text">
                  <strong>{{ importing ? t('导入 XMind · 导入中…') : t('导入 XMind') }}</strong>
                </span>
              </button>
              <button class="export-item" :disabled="importing" @click="triggerZipImport">
                <span class="export-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M5 4h9l5 5v11H5Z" />
                    <path d="M14 4v5h5" />
                    <path d="M9 12h2M13 12h2M9 16h2M13 16h2" />
                    <path d="M11 7h2v3h-2Z" />
                  </svg>
                </span>
                <span class="export-text">
                  <strong>{{ importing ? t('导入压缩包（ZIP） · 导入中…') : t('导入压缩包（ZIP）') }}</strong>
                </span>
              </button>
              </div>
            </template>
            <template v-else>
              <div class="settings-group">
                <div class="layout-card-grid">
                  <button
                    v-for="option in LAYOUT_OPTIONS"
                    :key="option.value"
                    class="layout-card"
                    @click="createDoc('map', option.value)"
                  >
                    <span class="layout-preview" aria-hidden="true">
                      <LayoutPreview :value="option.value" />
                    </span>
                    <span class="layout-card-label">{{ t(option.label) }}</span>
                  </button>
                </div>
              </div>
              <button class="ghost-btn new-back-btn" @click="newStep = 'menu'">{{ t('返回') }}</button>
            </template>
            <div v-if="importError" class="export-status error">{{ importError }}</div>
          </div>
        </section>
      </div>

      <nav v-if="path.length" class="breadcrumbs" :aria-label="t('文件夹路径')">
        <button class="crumb home-crumb" :title="t('根目录')" :aria-label="t('根目录')" @click="navigate(null)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4.5 10.5L12 4l7.5 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-3.5v-5h-5v5H6A1.5 1.5 0 0 1 4.5 19Z" />
          </svg>
        </button>
        <template v-for="crumb in path" :key="crumb.id">
          <span class="crumb-sep">/</span>
          <button class="crumb" :class="{ current: crumb.id === state.folderId }" @click="navigate(crumb.id)">
            {{ crumb.title }}
          </button>
        </template>
        <button v-if="state.folderId" class="crumb-back" :aria-label="t('返回上一级')" @click="navigate(parentFolderId)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14.5 6L8.5 12l6 6" />
          </svg>
          {{ t('返回') }}
        </button>
      </nav>

      <div class="home-tools">
        <label class="search-field">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <circle cx="10.5" cy="10.5" r="6.5" />
            <path d="M15.5 15.5L21 21" />
          </svg>
          <input v-model="query" type="search" :placeholder="t('搜索当前目录')" spellcheck="false" />
        </label>
        <span class="doc-count">{{ t('{folders} 文件夹 · {docs} 文件', { folders: totalFolders, docs: totalDocs }) }}</span>
        <div class="sort-wrap">
          <button
            class="sort-btn"
            :aria-expanded="sortOpen"
            :aria-label="t('排序方式')"
            :title="t('排序方式')"
            @click="sortOpen = !sortOpen"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 7h9M4 12h6M4 17h4M17 5v14M17 19l-3-3M17 19l3-3" />
            </svg>
          </button>
          <div v-if="sortOpen" class="popover-mask" @click="sortOpen = false"></div>
          <div v-if="sortOpen" class="sort-menu" role="menu" :aria-label="t('排序方式')">
            <button
              :class="{ active: settings.sortBy === 'updated' }"
              @click="settings.sortBy = 'updated'"
            >{{ t('最近编辑') }}</button>
            <button
              :class="{ active: settings.sortBy === 'name' }"
              @click="settings.sortBy = 'name'"
            >{{ t('文件名') }}</button>
            <i class="sort-menu-sep"></i>
            <button
              :class="{ active: settings.sortDir === 'asc' }"
              @click="settings.sortDir = 'asc'"
            >{{ t('正序') }}</button>
            <button
              :class="{ active: settings.sortDir === 'desc' }"
              @click="settings.sortDir = 'desc'"
            >{{ t('倒序') }}</button>
          </div>
        </div>
        <div class="view-switch" role="group" :aria-label="t('视图切换')">
          <button :class="{ active: settings.homeView === 'grid' }" :title="t('图标视图')" :aria-label="t('图标视图')" @click="settings.homeView = 'grid'">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
              <rect x="4" y="4" width="6.5" height="6.5" rx="1.6" />
              <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6" />
              <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6" />
              <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6" />
            </svg>
          </button>
          <button :class="{ active: settings.homeView === 'list' }" :title="t('列表视图')" :aria-label="t('列表视图')" @click="settings.homeView = 'list'">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
        </div>
      </div>

      <div v-if="items.length" :class="settings.homeView === 'grid' ? 'doc-grid' : 'doc-list'">
        <article
          v-for="item in items"
          :key="`${item.kind}-${item.id}`"
          class="doc-card"
          :class="[
            item.kind,
            settings.homeView,
            { selected: isSelected(item), selecting: selectMode },
          ]"
          @pointerdown="startLongPress($event, item)"
          @pointermove="handlePressMove"
          @pointerup="clearLongPress"
          @pointercancel="clearLongPress"
          @pointerleave="clearLongPress"
          @contextmenu.prevent
        >
          <span
            v-if="selectMode"
            class="select-check"
            :class="{ checked: isSelected(item) }"
            :aria-label="isSelected(item) ? t('已选择') : t('未选择')"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
              <path d="M5 12.5l4.2 4.2L19 7" />
            </svg>
          </span>
          <div
            class="doc-open"
            role="button"
            tabindex="0"
            @click="onItemClick(item, $event)"
            @keydown.enter.prevent="onItemClick(item, $event)"
          >
            <template v-if="settings.homeView === 'grid'">
              <div v-if="item.kind === 'folder'" class="doc-thumb folder-thumb">
                <svg class="folder-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round">
                  <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H10l2 2h6.5A2.5 2.5 0 0 1 21 9.5v8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5Z" />
                </svg>
                <span class="folder-count">{{ t('{n} 个文件', { n: folderStats(item.id).docs }) }}</span>
              </div>
              <div v-else class="doc-thumb">
                <DocThumb :doc="item.data" />
              </div>
            </template>
            <div v-else class="row-icon" :class="item.kind">
              <svg v-if="item.kind === 'folder'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">
                <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H10l2 2h6.5A2.5 2.5 0 0 1 21 9.5v8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5Z" />
              </svg>
              <svg v-else-if="item.data.mode === 'outline'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
                <path d="M4 6h16M6.5 12h13M9 18h10" />
              </svg>
              <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
                <circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none" />
                <circle cx="5" cy="7" r="1.5" fill="currentColor" stroke="none" />
                <circle cx="5" cy="17" r="1.5" fill="currentColor" stroke="none" />
                <path d="M7 8.2l3 2.6M7 15.8l3-2.6" />
              </svg>
            </div>

            <div class="doc-info">
              <input
                v-if="renamingKey === `${item.kind}-${item.id}`"
                v-model="renameDraft"
                class="rename-input"
                maxlength="40"
                spellcheck="false"
                @click.stop
                @keydown.enter.stop.prevent="commitRename(item)"
                @keydown.esc.stop.prevent="cancelRename"
                @blur="commitRename(item)"
              />
              <template v-else>
                <h3>{{ item.data.title || (item.kind === 'folder' ? t('新建文件夹') : t('未命名导图')) }}</h3>
                <p>{{ itemMeta(item) }}</p>
              </template>
            </div>
          </div>

          <div v-if="!selectMode" class="card-actions" @click.stop @pointerdown.stop>
            <button class="icon-btn menu-trigger" :title="t('更多操作')" :aria-label="t('更多操作')" @click.stop="openItemMenu($event, item)">
              <svg viewBox="0 0 24 24" fill="currentColor">
                <circle cx="5" cy="12" r="1.7" />
                <circle cx="12" cy="12" r="1.7" />
                <circle cx="19" cy="12" r="1.7" />
              </svg>
            </button>
          </div>
        </article>
      </div>

      <div v-else class="empty-state">
        <svg viewBox="0 0 24 24" width="46" height="46" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="4" width="7" height="7" rx="2" />
          <rect x="14" y="13" width="7" height="7" rx="2" />
          <path d="M10 7.5h3.5a1.5 1.5 0 0 1 1.5 1.5v4M14 13H10.5A1.5 1.5 0 0 1 9 11.5v-4" opacity="0.5" />
        </svg>
        <strong>{{ query ? t('没有找到匹配内容') : t('这里还是空的') }}</strong>
        <button v-if="!query" class="new-doc-btn" @click="showNewMenu = true">{{ t('新建') }}</button>
      </div>
    </div>

    <div v-if="tab === 'more'" class="home-pane">
      <header class="home-head more-head">
        <template v-if="morePage === 'menu'">
          <div class="home-brand">
            <span class="home-logo" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                <circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" />
                <circle cx="4.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
                <circle cx="18.5" cy="6" r="1.6" fill="currentColor" stroke="none" />
                <circle cx="18.5" cy="18" r="1.6" fill="currentColor" stroke="none" />
                <path d="M6.1 12h3.3M14.6 11.2l2.5-3.4M14.6 12.8l2.5 3.4" />
              </svg>
            </span>
            <h1>AeroMindmap</h1>
          </div>
        </template>
        <template v-else>
          <div class="home-brand">
            <button class="icon-btn back-btn" :title="t('返回')" :aria-label="t('返回')" @click="goMoreMenu">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <path d="M15 5l-7 7 7 7" />
              </svg>
            </button>
            <h1>{{ moreTitle }}</h1>
          </div>
        </template>
      </header>

      <div v-if="morePage === 'menu'" class="more-settings">
        <div v-if="isIOSWeb" class="settings-group ios-install-hint">
          <div class="setting-row">
            <div class="row-text">
              <span>{{ isIOSSafari ? t('安装到主屏幕') : t('请用 Safari 安装') }}</span>
              <small v-if="isIOSSafari">{{ t('点 Safari 底部「分享」→「添加到主屏幕」，即可全屏并离线使用。') }}</small>
              <small v-else>{{ t('iOS 仅 Safari 支持添加到主屏幕：请用 Safari 打开本页，再点「分享 → 添加到主屏幕」。') }}</small>
            </div>
          </div>
        </div>

        <div class="settings-group">
          <button
            class="setting-row entry-row"
            :aria-expanded="themeOpen"
            :aria-label="t('主题色')"
            @click="themeOpen = !themeOpen"
          >
            <div class="row-text">
              <span class="row-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="8.5" />
                  <circle cx="8.2" cy="9.8" r="1" fill="currentColor" stroke="none" />
                  <circle cx="12" cy="7.8" r="1" fill="currentColor" stroke="none" />
                  <circle cx="15.8" cy="9.8" r="1" fill="currentColor" stroke="none" />
                </svg>
              </span>
              <span>{{ t('主题色') }}</span>
            </div>
            <svg
              class="entry-chevron"
              :class="{ open: themeOpen }"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.9"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M9 5l7 7-7 7" />
            </svg>
          </button>
          <div v-if="themeOpen" class="more-appearance">
            <div class="theme-list">
              <button
                v-for="item in THEMES"
                :key="item.name"
                class="theme-item"
                :class="{ active: settings.theme === item.name }"
                :aria-label="t(item.name)"
                @click="settings.theme = item.name"
              >
                <span
                  class="theme-dot"
                  :style="{ background: `linear-gradient(135deg, ${item.primary}, ${item.primary2})` }"
                ></span>
                <span>{{ t(item.name) }}</span>
              </button>
            </div>
          </div>
        </div>

        <div class="settings-group">
          <button
            class="setting-row entry-row"
            :aria-expanded="appearanceOpen"
            :aria-label="t('外观')"
            @click="appearanceOpen = !appearanceOpen"
          >
            <div class="row-text">
              <span class="row-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="3.8" />
                  <path d="M12 3.2v2M12 18.8v2M3.2 12h2M18.8 12h2M5.8 5.8l1.4 1.4M16.8 16.8l1.4 1.4M18.2 5.8l-1.4 1.4M7.2 16.8l-1.4 1.4" />
                </svg>
              </span>
              <span>{{ t('外观') }}</span>
            </div>
            <svg
              class="entry-chevron"
              :class="{ open: appearanceOpen }"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.9"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M9 5l7 7-7 7" />
            </svg>
          </button>
          <div v-if="appearanceOpen" class="appearance-list more-appearance">
            <button
              v-for="option in appearanceOptions"
              :key="option.value"
              class="appearance-option"
              :class="{ active: settings.appearance === option.value }"
              @click="settings.appearance = option.value"
            >
              <span class="appearance-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                  <path :d="option.icon" />
                </svg>
              </span>
              <span class="appearance-copy">
                <strong>{{ option.label }}</strong>
              </span>
              <span class="appearance-check">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M5 12.5l4.2 4.2L19 7" />
                </svg>
              </span>
            </button>
          </div>
        </div>

        <div class="settings-group">
          <button
            class="setting-row entry-row"
            :aria-expanded="languageOpen"
            @click="languageOpen = !languageOpen"
          >
            <div class="row-text">
              <span class="row-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="8.5" />
                  <path d="M3.5 12h17M12 3.5c2.4 2.4 3.6 5.3 3.6 8.5s-1.2 6.1-3.6 8.5M12 3.5C9.6 5.9 8.4 8.8 8.4 12s1.2 6.1 3.6 8.5" />
                </svg>
              </span>
              <span>{{ t('语言') }}</span>
            </div>
            <svg
              class="entry-chevron"
              :class="{ open: languageOpen }"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.9"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M9 5l7 7-7 7" />
            </svg>
          </button>
          <div v-if="languageOpen" class="appearance-list more-appearance">
            <button
              v-for="option in languageOptions"
              :key="option.value"
              class="appearance-option"
              :class="{ active: (settings.language || 'system') === option.value }"
              @click="setLanguage(option.value); languageOpen = false"
            >
              <span class="appearance-copy">
                <strong>{{ option.value === 'system' ? t('跟随系统') : option.label }}</strong>
              </span>
              <span class="appearance-check">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M5 12.5l4.2 4.2L19 7" />
                </svg>
              </span>
            </button>
          </div>
        </div>

        <div class="settings-group">
          <button class="setting-row entry-row" @click="morePage = 'storage'">
            <div class="row-text">
              <span class="row-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                  <ellipse cx="12" cy="6" rx="7.5" ry="3" />
                  <path d="M4.5 6v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6" />
                  <path d="M4.5 12v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6" />
                </svg>
              </span>
              <span>{{ t('存储管理') }}</span>
            </div>
            <svg class="entry-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <path d="M9 5l7 7-7 7" />
            </svg>
          </button>
        </div>

        <div class="settings-group">
          <button class="setting-row entry-row" @click="openHelpPage">
            <div class="row-text">
              <span class="row-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M12 6.5C10.4 5.2 8.2 4.5 5.5 4.5H4v13h1.5c2.7 0 4.9.7 6.5 2 1.6-1.3 3.8-2 6.5-2H20v-13h-1.5c-2.7 0-4.9.7-6.5 2Z" />
                  <path d="M12 6.5v13" />
                </svg>
              </span>
              <span>{{ t('使用说明') }}</span>
            </div>
            <svg class="entry-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <path d="M9 5l7 7-7 7" />
            </svg>
          </button>
        </div>

        <div class="settings-group">
          <button class="setting-row entry-row" @click="morePage = 'about'">
            <div class="row-text">
              <span class="row-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="8.5" />
                  <path d="M12 11v5.5" />
                  <circle cx="12" cy="7.8" r="1" fill="currentColor" stroke="none" />
                </svg>
              </span>
              <span>{{ t('关于') }}</span>
            </div>
            <svg class="entry-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <path d="M9 5l7 7-7 7" />
            </svg>
          </button>
        </div>
      </div>

      <div v-else-if="morePage === 'storage'" class="more-settings">
        <StoragePanel />
      </div>

      <div v-else-if="morePage === 'help'" class="more-settings">
        <div v-for="section in helpSections" :key="section.key" class="settings-group">
          <button
            class="setting-row entry-row"
            :aria-expanded="helpOpen.has(section.key)"
            @click="toggleHelp(section.key)"
          >
            <div class="row-text">
              <span>{{ section.title }}</span>
            </div>
            <svg
              class="entry-chevron"
              :class="{ open: helpOpen.has(section.key) }"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.9"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M9 5l7 7-7 7" />
            </svg>
          </button>
          <div v-show="helpOpen.has(section.key)" class="help-content">
            <div v-if="section.key === 'icons'" class="help-icon-list">
              <div v-for="(item, index) in iconHelpItems" :key="index" class="help-icon-row">
                <span class="help-icon-glyphs" aria-hidden="true">
                  <svg
                    v-for="(glyph, glyphIndex) in item.icons"
                    :key="glyphIndex"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.7"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    v-html="glyph"
                  ></svg>
                </span>
                <span class="help-icon-text">{{ item.text }}</span>
              </div>
            </div>
            <ul v-else>
              <li v-for="(item, index) in section.items" :key="index">{{ item }}</li>
            </ul>
          </div>
        </div>
      </div>

      <div v-else class="more-settings">
        <div class="settings-group">
          <div class="setting-row">
            <div class="row-text">
              <span>{{ t('应用名称') }}</span>
              <small>AeroMindmap</small>
            </div>
          </div>
          <div class="setting-row">
            <div class="row-text">
              <span>{{ t('版本') }}</span>
              <small>{{ APP_VERSION }}</small>
            </div>
          </div>
          <div class="setting-row">
            <div class="row-text">
              <span>{{ t('构建时间') }}</span>
              <small>{{ buildTime || '—' }}</small>
            </div>
          </div>
          <button
            class="setting-row entry-row"
            :disabled="updateState.checking"
            @click="runUpdateCheck({ manual: true })"
          >
            <div class="row-text">
              <span>{{ updateState.checking ? t('检查更新中…') : t('检查更新') }}</span>
              <small v-if="updateState.manualMessage === 'latest'">{{ t('已是最新版本') }}</small>
              <small v-else-if="updateState.manualMessage === 'failed'">{{ t('检查失败，请稍后重试') }}</small>
            </div>
            <svg class="entry-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6" />
            </svg>
          </button>
          <div class="setting-row">
            <div class="row-text">
              <span>{{ t('数据存储') }}</span>
              <small>{{ t('本地保存') }}</small>
            </div>
          </div>
          <div class="setting-row">
            <div class="row-text">
              <span>{{ t('渲染方式') }}</span>
              <small>{{ t('SVG 画布 + 卡片渲染，与导出同源') }}</small>
            </div>
          </div>
          <div class="setting-row">
            <div class="row-text">
              <span>{{ t('导入格式') }}</span>
              <small>Markdown / XMind / ZIP</small>
            </div>
          </div>
          <div class="setting-row">
            <div class="row-text">
              <span>{{ t('导出格式') }}</span>
              <small>PNG / PDF / XMind / Markdown / TXT</small>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>

  <div v-if="selectMode" class="select-actions" role="toolbar" :aria-label="t('批量操作')">
    <span class="select-actions-count">{{ t('已选 {n} 项', { n: selectedCount }) }}</span>
    <button class="new-doc-btn" @click="openBatchMove">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" />
        <path d="M12 10v6M9 13l3 3 3-3" />
      </svg>
      {{ t('移动到…') }}
    </button>
    <button class="new-doc-btn danger" @click="deleteSelected">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
        <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M10 11v6M14 11v6" />
      </svg>
      {{ t('删除') }}
    </button>
  </div>

  <nav class="home-tabbar" :aria-label="t('主导航')">
    <button :class="{ active: tab === 'files' }" @click="tab = 'files'">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
        <path d="M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" />
      </svg>
      <span>{{ t('文件') }}</span>
    </button>
    <button :class="{ active: tab === 'more' }" @click="tab = 'more'">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
        <circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none" />
      </svg>
      <span>{{ t('更多') }}</span>
    </button>
  </nav>

  <div v-if="importReport" class="sheet-mask" @click.self="importReport = null">
    <section class="settings-sheet import-report" role="dialog" :aria-label="t('压缩包导入结果')">
      <div class="sheet-grabber"></div>
      <header class="sheet-head">
        <h2>{{ t('导入结果') }}</h2>
        <button class="icon-btn" :aria-label="t('关闭导入结果')" @click="importReport = null">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </header>
      <div class="sheet-body">
        <div v-if="importReport.error" class="export-status error">{{ importReport.error }}</div>
        <template v-else>
          <div class="import-report-summary">
            {{ t('成功导入') }} <strong>{{ importReport.docs }}</strong> {{ t('个文档、') }}<strong>{{ importReport.folders }}</strong> {{ t('个文件夹') }}
          </div>
          <div v-if="importReport.notes?.length" class="import-report-skipped">
            <div class="settings-label">{{ t('导入提示') }}</div>
            <ul class="import-report-list">
              <li v-for="(note, index) in importReport.notes" :key="`note-${index}`">
                <small>{{ note }}</small>
              </li>
            </ul>
          </div>
          <div v-if="importReport.skipped.length" class="import-report-skipped">
            <div class="settings-label">{{ t('跳过 {n} 项', { n: importReport.skipped.length }) }}</div>
            <ul class="import-report-list">
              <li v-for="(item, index) in importReport.skipped" :key="`${item.name}-${index}`">
                <span>{{ item.name }}</span>
                <small>{{ item.reason }}</small>
              </li>
            </ul>
          </div>
          <p v-else class="import-report-ok">{{ t('没有跳过文件。') }}</p>
        </template>
        <button class="ghost-btn primary import-report-close" @click="importReport = null">{{ t('完成') }}</button>
      </div>
    </section>
  </div>

  <div v-if="menu.visible" class="popover-mask" @click="closeMenu"></div>
  <div v-if="menu.visible && menu.item" class="item-menu" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }" @click.stop>
    <template v-if="menu.item.kind === 'doc'">
      <button class="item-menu-btn" @click="exportItem(menu.item)">{{ t('导出') }}</button>
      <button class="item-menu-btn" @click="moveTarget(menu.item)">{{ t('移动') }}</button>
      <button class="item-menu-btn" @click="duplicateItem(menu.item)">{{ t('创建副本') }}</button>
      <button class="item-menu-btn" @click="openDetail(menu.item)">{{ t('详情') }}</button>
      <button class="item-menu-btn" @click="shareItem(menu.item)">{{ t('分享') }}</button>
      <div class="item-menu-sep"></div>
      <button class="item-menu-btn" @click="renameFromMenu(menu.item)">{{ t('重命名') }}</button>
      <button class="item-menu-btn danger" @click="deleteFromMenu(menu.item)">{{ t('删除') }}</button>
    </template>
    <template v-else>
      <button class="item-menu-btn" @click="exportFolder(menu.item)">{{ t('导出') }}</button>
      <button class="item-menu-btn" @click="moveTarget(menu.item)">{{ t('移动') }}</button>
      <button class="item-menu-btn" @click="duplicateItem(menu.item)">{{ t('创建副本') }}</button>
      <button class="item-menu-btn" @click="openDetail(menu.item)">{{ t('详情') }}</button>
      <div class="item-menu-sep"></div>
      <button class="item-menu-btn" @click="renameFromMenu(menu.item)">{{ t('重命名') }}</button>
      <button class="item-menu-btn danger" @click="deleteFromMenu(menu.item)">{{ t('删除') }}</button>
    </template>
  </div>

  <div v-if="moveSheetOpen" class="sheet-mask" @click.self="closeMoveSheet">
    <section class="settings-sheet move-sheet" role="dialog" :aria-label="moveSheetTitle">
      <div class="sheet-grabber"></div>
      <header class="sheet-head">
        <h2>{{ moveSheetTitle }}</h2>
        <button class="icon-btn" :aria-label="t('关闭')" @click="closeMoveSheet">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </header>
      <div class="sheet-body move-body">
        <button class="move-choice" @click="confirmMove(null)">{{ t('根目录') }}</button>
        <div
          v-for="folder in folderChoices"
          :key="folder.id"
          class="move-row"
          :style="{ paddingLeft: `${folder.depth * 16}px` }"
        >
          <button
            class="move-choice"
            :disabled="folder.disabled"
            :title="folder.disabled ? t('不能移动到自身或子目录') : folder.title"
            @click="confirmMove(folder.id)"
          >
            {{ folder.title }}
            <small v-if="folder.disabled" class="move-choice-hint">{{ t('不可选') }}</small>
          </button>
          <button
            v-if="folder.hasChildren"
            class="move-toggle"
            :class="{ collapsed: collapsedFolders.has(folder.id) }"
            :aria-label="collapsedFolders.has(folder.id) ? t('展开子目录') : t('收起子目录')"
            :aria-expanded="!collapsedFolders.has(folder.id)"
            @click.stop="toggleFolder(folder.id)"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M6 15l6-6 6 6" />
            </svg>
          </button>
        </div>
        <p v-if="moveError" class="move-error">{{ moveError }}</p>
      </div>
    </section>
  </div>

  <ConfirmDialog
    v-if="pendingDelete"
    :title="deleteTitle"
    :message="deleteMessage"
    :busy="deleting"
    :error="deleteError"
    @cancel="cancelDelete"
    @confirm="confirmDelete"
  />

  <ConfirmDialog
    v-if="batchDeleteOpen"
    :title="t('删除已选项目')"
    :message="batchDeleteMessage"
    :busy="batchDeleting"
    :error="batchDeleteError"
    @cancel="cancelBatchDelete"
    @confirm="confirmBatchDelete"
  />

  <FolderExportSheet
    v-if="folderExportItem"
    :folder="folderExportItem.data"
    :docs="folderExportDocs"
    @close="folderExportItem = null"
  />

  <ItemDetailSheet v-if="detailItem" :item="detailItem" @close="detailItem = null" />
</template>
