import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { VitePWA } from 'vite-plugin-pwa'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8'))

// 默认相对路径，放到任意子路径（GitHub Pages /repo/、Capacitor 本地）都能运行；
// Pages 工作流会通过 VITE_BASE 注入 configure-pages 的 base_path。
const envBase = process.env.VITE_BASE
const base = envBase ? (envBase.endsWith('/') ? envBase : `${envBase}/`) : './'
// 构建时间：vite 启动/打包时生成一次，通过虚拟模块注入前端（define 的 typeof 守卫在 dev 下不替换）。
const buildTime = new Date().toISOString()

export default defineConfig({
  base,
  plugins: [
    vue(),
    {
      name: 'aeromindmap-build-time',
      resolveId(id) {
        return id === 'virtual:build-time' ? '\0virtual:build-time' : null
      },
      load(id) {
        return id === '\0virtual:build-time' ? `export const BUILD_TIME = ${JSON.stringify(buildTime)}` : null
      },
    },
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false,
      manifest: {
        name: 'AeroMindmap',
        short_name: 'AeroMindmap',
        description: pkg.description,
        lang: 'zh-CN',
        theme_color: '#4C6FFF',
        background_color: '#F3F5FA',
        display: 'standalone',
        start_url: base,
        scope: base,
        icons: [
          {
            src: `${base}pwa-192x192.png`,
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: `${base}pwa-512x512.png`,
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: `${base}pwa-maskable-512x512.png`,
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // 只预缓存构建产物；不添加运行时缓存路由，避免触碰 IndexedDB / 接口请求。
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest}'],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  // 版本号唯一来源：package.json 的 version（前端直接导入，构建与开发服读取同一份值）。
  define: {
    // 更新清单地址：CI 注入 Pages 上的绝对地址；本地/相对部署默认读同目录 version.json。
    __UPDATE_URL__: JSON.stringify(process.env.VITE_UPDATE_URL || './version.json'),
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
  },
})
