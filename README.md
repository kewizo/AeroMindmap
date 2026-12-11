# AeroMindmap

AeroMindmap 是一个自研的轻量思维导图应用，基于 **Vue 3 + SVG + Capacitor**，支持画布/大纲双视图、富文本与行内媒体、表格、节点拖动、关联线路由，并可打包为 Android APK。

## 技术栈

- Vue 3（`<script setup>`）
- SVG 渲染思维导图（布局与关联线路由在 `src/model/`）
- Vite 6 构建
- Capacitor 6 打包 Android

## 项目结构

```
src/           源码（组件、模型、状态、工具）
public/        静态资源
resources/     Android 图标源图
android/       Capacitor 生成的 Android 工程
.github/       GitHub Actions 云打包
```

## 本地开发

```bash
npm install
npm run dev        # 开发服务器，默认 http://localhost:5173/
npm run build      # 生产构建，输出到 dist/
npm run preview    # 预览构建产物
npm run cap:sync   # 构建并同步到 Android 工程
npm run android    # 用 Android Studio 打开 android 工程
```

## 版本信息

- applicationId / namespace：`com.aeromindmap.app`
- versionName：由 `.github/workflows/android.yml` 顶部的 `APP_VERSION` 定义（当前 `1.0.10`），云打包时注入 gradle 并同步到 `package.json`；本地构建回退为 `1.0.10`。
- versionCode：云打包自动取 `1000 + GitHub run number`，无需手改；本地构建回退为 `2`。

发版时只需修改 yml 顶部的 `APP_VERSION`，gradle 的 `versionName` 与 APK 产物名（`AeroMindmap-<版本>.apk`）会自动保持一致。
