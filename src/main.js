import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import { initStore } from './store/mindmap'

initStore().finally(() => {
  createApp(App).mount('#app')
})
