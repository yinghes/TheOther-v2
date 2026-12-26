# The Other v2

一款基于 **Tauri v2 + Svelte 5 + TypeScript + Tailwind CSS + Rust** 重构的桌面习惯打卡与极简待办工具。

## 为什么重构（相对旧版 egui 的核心升级）

- **现代暗黑极客视觉（Vercel / Raycast 风格）**：彻底移除旧版点阵、准星、切角、悬空括号与多色杂烩，采用深黑曜石暗色（默认）与通透浅色双主题，原生 ClearType 字体渲染、精准 DPI 缩放与克制单强调色。
- **清晰的布局与信息架构**：
  - 可折叠左侧导航栏带完整中文标签与数量徽标（打卡 / 记录 / 清单 / 看板 / 日历 + 清单分类 + 底部独立设置入口与撤销/重做按钮）。
  - 主内容区采用居中阅读宽幅（`920~960px`），消灭宽屏空白荒漠。
  - 保留 Windows 11 原生窗口圆角、Snap Layouts 分屏贴靠、关闭键体验与窗口尺寸/位置记忆。
- **高频便捷性**：
  - 打卡与清单页顶部常驻**行内快速录入栏**（回车即创建）。
  - 替换三列滚轮，改用带**周一至周日星期表头**、跨天区间与提醒时间（`HH:MM`）的**迷你月历**。
  - 完整 `Ctrl+K` 命令面板支持**中文、全拼、拼音首字母（如 `dk`/`qd`）、多词分词与英文别名**。
  - 卡片与列表行全面支持**右键菜单**与 **50 步全路径撤销 / 重做**（编辑、拖拽、看板换列、日历改期、导入数据全部可撤销）。
- **真正可靠的后台与实用能力**：
  - **独立 Rust 后台线程**驱动专注计时器与定时提醒——最小化到系统托盘后，每日打卡提醒、任务具体时间提醒与番茄钟通知依然准时送达，空闲零轮询。
  - 专注时长同时记入**习惯、任务与自由专注**账本，并在记录页汇总展示。
  - 习惯支持**指定星期**与**请假/休息日**（不中断连续天数）；修复跨天重复任务漂移与每月 31 日退化问题。
  - **100% 兼容旧版 `%APPDATA%\TheOther\store.json`**（首次写入前自动备份 `store.v1.bak`），支持 JSON 合并/覆盖导入、Markdown 周报、UTF-8 BOM CSV 导出与一键打开数据/导出目录。

## 运行与开发

### Windows 桌面版
- 直接双击项目根目录的 `TheOther.exe` 即可运行（无需安装，依托 Windows 自带 WebView2）。
- 本地开发：
  ```bash
  npm install
  npx tauri dev
  ```
- 正式打包：
  ```bash
  npx tauri build --no-bundle
  ```

### Android 手机版
- 直接将项目根目录的 `TheOther-Android.apk` 传到安卓手机（支持 Android 6.0 ~ Android 15，API 23~35）点击安装即可。
- 手机版与电脑版共用同一套 Schema 5 JSON 数据格式：在任意一端的「设置与数据」导出 JSON 备份，传到另一端选择「合并导入」或「覆盖导入」即可无缝互通。
- 重新编译 APK：
  ```bash
  npm run build
  npx cap sync android
  cd android
  .\gradlew.bat assembleRelease
  ```
  签名密钥与口令不随仓库分发：把 `theother-release.jks` 放到 `android/app/`，并在 `android/keystore.properties` 写入 `storeFile` / `storePassword` / `keyAlias` / `keyPassword` 后即可产出已签名的 release 包。

### 应用内自动更新（GitHub Releases）
- 桌面端与 Android 手机端均内置 **GitHub Releases 自动检查与下载更新**（位于「设置与数据 → 应用更新与版本」）：
  - **Android**：应用内下载带实时进度条的 `.apk`，校验安装包完整性后自动拉起系统安装器覆盖升级。
  - **Windows**：应用内下载新版便携版 `TheOther.exe`（或 `.msi` 安装包），校验 PE 文件头后自动原子替换并无感重启。
- **发布新版本流程**：
  1. 更新版本号（`package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`android/app/build.gradle`）并重新编译 `TheOther.exe` 与 `TheOther-Android.apk`。
  2. 在 GitHub 仓库的 [Releases](https://github.com/yinghes/TheOther-v2/releases) 新建 Release，Tag 填 `v2.x.x`（如 `v2.0.3`），正文写更新日志，并上传附件 `TheOther-Android.apk` 与 `TheOther.exe` 即可被客户端自动检测到。

## 开源协议

[MIT](./LICENSE) © 2026 yinghes
