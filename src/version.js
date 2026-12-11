import pkg from '../package.json'

// 版本号唯一来源：package.json 的 version。
// 直接作为模块导入，开发服热更新与打包都会读取同一份值，不再依赖构建期常量或手写字符串。
export const APP_VERSION = pkg.version
