import { reactive } from 'vue'

// 编辑器 → 外部工具栏 / 撤销按钮的共享状态与命令桥。
// 避免 FormatBar、BottomToolbar、TopBar 各自维护一份格式状态。
export const editorState = reactive({
  active: false,
  bold: false,
  italic: false,
  underline: false,
  color: '',
  align: '',
  fontSize: '',
  highlight: false,
  canUndo: false,
  canRedo: false,
})

export const editorActions = {
  undo: null,
  redo: null,
  // 由画布注册：全局撤销前先把进行中的编辑会话合并成一条记录。
  commitEditing: null,
  // 由画布注册：点击格式工具栏期间保持编辑会话与选区。
  keepEditing: null,
  // 由画布注册：编辑中把节点级样式（字号、字间距、行间距）实时应用到编辑层。
  applyNodeStyle: null,
  // 由画布注册：打开工具面板期间保持编辑会话（不提交、不丢焦点与选区）。
  holdEditing: null,
  // 由画布注册：工具面板改了表格尺寸/行列后，把同一份数据推回编辑器。
  refreshTable: null,
  setFormat: null,
  // 由编辑器注册：设置光标所在单元格的垂直对齐。
  setCellVAlign: null,
  toggleHighlight: null,
  lineBreak: null,
  focus: null,
}

export function resetEditorState() {
  editorState.active = false
  editorState.bold = false
  editorState.italic = false
  editorState.underline = false
  editorState.color = ''
  editorState.align = ''
  editorState.fontSize = ''
  editorState.highlight = false
  editorState.canUndo = false
  editorState.canRedo = false
  editorActions.undo = null
  editorActions.redo = null
  editorActions.commitEditing = null
  editorActions.keepEditing = null
  editorActions.applyNodeStyle = null
  editorActions.holdEditing = null
  editorActions.refreshTable = null
  editorActions.setCellVAlign = null
  editorActions.setFormat = null
  editorActions.toggleHighlight = null
  editorActions.lineBreak = null
  editorActions.focus = null
}
