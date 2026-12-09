# PWA / GitHub Pages 说明

PWA 与 APK 共用同一份源码，Android 工作流一次运行会并行产出 APK 与 Pages 站点。

## 目录内容

- `generate_pwa_icons.py`：用 Pillow 按应用图标风格生成 192/512/maskable 图标到 `public/`。
  重新生成：`python pwa/generate_pwa_icons.py`
- 其余 PWA 配置在 `vite.config.js` 的 `VitePWA` 中；构建产物为 `dist/manifest.webmanifest` 与 `dist/sw.js`。

## 本地构建 / 预览

```bash
npm run build
npm run preview -- --host 0.0.0.0
```

Service Worker 只在 HTTPS 或 `localhost` 下可注册；手机通过局域网 IP + HTTP 访问时无法注册 SW，
但页面功能正常。需要真机离线测试时请用 HTTPS 隧道或部署到 Pages。

## GitHub Pages

1. 仓库 Settings → Pages → Source 选择 **GitHub Actions**。
2. 手动运行 `Build AeroMindmap APK` 工作流（或推送 `v*` tag）。
3. `deploy-pwa` job 会用 `configure-pages` 的 `base_path` 注入 `VITE_BASE`，构建并发布 `dist`；
   job 末尾会打印 `https://<owner>.github.io/<repo>/` 地址。

`deploy-pwa` 与 APK job 相互独立，PWA 失败不会影响 APK 上传。

## 数据与缓存

- Service Worker 只预缓存构建产物（JS/CSS/HTML/图标），不添加运行时缓存路由，不触碰 IndexedDB。
- 文档数据保存在浏览器本地（IndexedDB），按域名隔离：换域名、清站点数据或卸载 PWA 都会丢失，
  建议定期在文档菜单导出备份。启动时会尝试 `navigator.storage.persist()` 申请持久化。
- 新版本由 SW `autoUpdate` 自动替换缓存，页面底部会出现一次「发现新版本」提示，由用户决定刷新时机。

## 平台限制

- iOS 安装入口仅 Safari「分享 → 添加到主屏幕」；Chrome/Firefox 等 iOS 浏览器不支持安装。
- iOS Safari 的 Canvas 内存上限更紧，PNG 导出限制为单边 4096、总像素约 1600 万；其它平台保持原上限。
- iOS 已通过 `touch-action: none` + 禁用双击缩放手势，双击判定窗口为 360ms。
