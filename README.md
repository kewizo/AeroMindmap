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

## 构建 APK

### 云打包（GitHub Actions）

工作流文件：`.github/workflows/android.yml`

触发方式：

- 手动：Actions → Build AeroMindmap APK → Run workflow
- 推送 tag：`git tag v1.0.0 && git push origin v1.0.0`

行为：

- 配置了签名 Secrets：构建 `assembleRelease`，上传 **已签名 release APK**。
- 未配置签名 Secrets：输出警告并降级为 `assembleDebug`，上传 **debug APK**（可直接安装，但不是正式发布签名）。
- 只设置了 `AERO_KEYSTORE_BASE64`、缺少密码/别名时：工作流直接失败，避免产出错误签名包。

需要的 Repository Secrets：

| Secret 名称 | 说明 |
| --- | --- |
| `AERO_KEYSTORE_BASE64` | release keystore 的 Base64 文本（`base64 -w0 xxx.jks`） |
| `AERO_KEYSTORE_PASSWORD` | keystore 密码 |
| `AERO_KEY_ALIAS` | key 别名 |
| `AERO_KEY_PASSWORD` | key 密码 |

Artifacts 名称与产物路径（`<版本>` 取自工作流顶部的 `APP_VERSION`）：

| Artifact | 文件路径 |
| --- | --- |
| `AeroMindmap-<版本>.apk` | `android/app/build/outputs/apk/release/AeroMindmap-<版本>.apk` |
| `AeroMindmap-<版本>.apk` | `android/app/build/outputs/apk/debug/AeroMindmap-<版本>.apk` |

### 本地打包

准备 keystore 后，通过环境变量注入签名信息（`android/app/build.gradle` 会读取）：

```bash
# Windows PowerShell
$env:AEROMINDMAP_KEYSTORE_PATH="D:\path\to\release.jks"
$env:AEROMINDMAP_STORE_PASSWORD="your-store-password"
$env:AEROMINDMAP_KEY_ALIAS="your-key-alias"
$env:AEROMINDMAP_KEY_PASSWORD="your-key-password"

npm run build
npx cap sync android
cd android
./gradlew assembleRelease
```

产物：`android/app/build/outputs/apk/release/app-release.apk`（云打包会重命名为 `AeroMindmap-<版本>.apk`）

不配置签名时可直接构建 debug 包：

```bash
cd android
./gradlew assembleDebug
# 产物：android/app/build/outputs/apk/debug/app-debug.apk
```

## 版本信息

- applicationId / namespace：`com.aeromindmap.app`
- versionName：由 `.github/workflows/android.yml` 顶部的 `APP_VERSION` 定义（当前 `1.0.5`），云打包时注入 gradle 并同步到 `package.json`；本地构建回退为 `1.0.5`。
- versionCode：云打包自动取 `1000 + GitHub run number`，无需手改；本地构建回退为 `2`。

发版时只需修改 yml 顶部的 `APP_VERSION`，gradle 的 `versionName` 与 APK 产物名（`AeroMindmap-<版本>.apk`）会自动保持一致。
