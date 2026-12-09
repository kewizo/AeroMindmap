import pkg from '../package.json'

// 正常构建由 Vite define 注入 __APP_VERSION__；未注入时回退到 package.json。
export const APP_VERSION =
  typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__ ? __APP_VERSION__ : pkg.version
