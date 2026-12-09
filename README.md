# 哔哩漫游X 扩展版 Web（BiliRoamingX-Ext Web）

> 修改版哔哩漫游X（[`kangdy05/BiliRoamingX-Ext`](https://github.com/kangdy05/BiliRoamingX-Ext) / 上游 [`BiliRoamingX/BiliRoamingX`](https://github.com/BiliRoamingX/BiliRoamingX) v1.28.7）的**桌面 Chromium Manifest V3 浏览器扩展**完整移植版。
>
> 严格遵循母本功能边界，**不做多余新功能**；开源协议遵循 **GNU GPL-3.0**。

## 完整使用说明

👉 请查阅完整中文使用手册：**[`docs/USAGE.md`](./docs/USAGE.md)**（涵盖安装加载、隐藏分区解锁口令、五大核心增强模块详尽配置、3A 双模式地区解锁、全站 8 大分区净化、快捷键与 FAQ 排查）。

## 核心移植特性

### 1. 修改版 5 项核心扩展（完整桌面端移植）
1. **视频流并发加速（方案 2 + 方案 1 替代 Android 本地代理）**：
   - **方案 2（去 PCDN + 智能 UPOS 优选）**：在 `document_start` 阶段拦截 `window.__playinfo__`、`fetch`、`XMLHttpRequest` 中的 `playurl`，强制屏蔽 `*.szbdyd.com`、`*.mcdn.bilivideo.*` 及纯 IP 节点，重写为高速官方 UPOS 并生成多 UPOS 镜像池，附带全节点实时测速工具。
   - **方案 1（纯 JS 多 UPOS 并发滑窗预取引擎）**：直接拦截播放器对 `.m4s` 的 `Range` 请求（同时覆盖 `fetch` 与 `XMLHttpRequest`），按可配 2~12 线程 × 256/512/1024 KB 分片跨 UPOS 镜像域名轮询并发预取；单节点 403/5xx/掉速自动降权切换，拖动进度条立即 `AbortController` 取消旧预取。
2. **外部视频下载器（桌面端 2A 适配）**：
   - 视频详情页工具栏一键注入「⬇ 外部下载」按钮，支持确认弹窗或直接调用；同时支持自定义 URI 协议唤起（`motrix://`、`bbdown://` 等）、一键复制命令（`BBDown` / `yt-dlp`）/纯净链接，以及可选 Aria2/Motrix JSON-RPC 推送。
3. **AI API 字幕翻译**：
   - 接入统一 AI 设置中心（DeepSeek / OpenAI / Gemini / 自定义 OpenAI 兼容接口），50 行 × 3 并发批量翻译，自动剥离 `<think>` 推理块与 Markdown 代码块、HTTP 400/422 自动降级 `response_format`，突破原版仅限英文限制，支持日/韩/英全外语字幕。
4. **大会员每月 5B 币券自动充电**：
   - 后台定时 + 手动立即执行，支持 UID 昵称查询与一键「充给自己」。严格执行安全校验（`vipStatus === 1 && coupon_balance >= 5.0`）与周期幂等锁，**绝不动用现金/付费 B 币余额**。
5. **AI 字幕本地空降兜底（配合 Re:BSB 1.28.7）**：
   - 内置 Re:BilibiliSponsorBlock 官方主备服 + 4 个高速镜像与 `/api/status/uptime` 健康检测；无云端数据时自动拉取 CC/AI 字幕送 AI 识别恰饭/推广片段，内置防误杀护栏（置信度 ≥ 0.70、单段 ≤ 45%、总计 ≤ 55%）、6 小时 LRU 缓存、BV 号实时测试与 `ai-local-` 本地投票保护。

### 2. 上游 BiliRoamingX v1.28.7 全分区 Web 移植
- **播放器与字幕**：默认画质、Hi-Res、默认/记忆/自定义倍速菜单、长按右方向键倍速、禁连播、禁分段进度条、禁 WebRTC P2P 上传、屏蔽彩色弹幕、繁转简、微软/谷歌/AI 翻译、字幕导入（ASS/SRT/VTT/BCC）与保存（SRT/BCC）、自定义字幕样式。
- **首页 / 热门 / 动态 / 直播间 / 视频详情 / 用户空间（含 1.28.7 `spaceGame` 屏蔽「玩的游戏」） / 搜索页**：完整移植 API 层与 DOM 层净化、正则/关键词/UP/UID/播放量/时长过滤、发评匿名审核检测、评论区性别标识、去直播间马赛克遮罩与水印。
- **【隐藏分区】解锁地区限制（3A 双模式）**：在设置页顶部搜索框输入 **`蒙古上单`** 或 **`Hidden`** 解锁；同时支持分地区 HTTP 解析反代服务器与可选 `chrome.proxy` PAC 分流（默认关闭，不冲突本地代理）。
- **杂项与工具**：自动领取大会员卡券及每日经验、净化分享链接（`b23.tv` 展开 + 白名单参数）、AV 号徽章、禁用 AVIF、隐私埋点拦截、自定义主题色、文本折叠、路由跳转（`bilibili://`）、JSON 配置备份/恢复与调试日志。

## 架构与安全隔离（v1.28.7.3）

- **特权隔离通信**：MAIN 世界仅同步脱敏后的 `PublicPageSettings`（不向页面暴露 API Key、Aria2 密钥、代理地址或个人配置），ISOLATED ↔ MAIN 通过一次性密封 `MessageChannel` 通信；Background Service Worker 对来源与 RPC 权限做严格 ACL 校验，Aria2 推送校验真实用户手势与 B 站 CDN 域名白名单。
- **MV3 持久化与轻量化打包**：AI 空降 6 小时 LRU 缓存与调试日志持久化至 `chrome.storage`；采用 `opencc-js/t2cn` 精简字库使 `dist/background.js` 压缩至 ~285 KB。
- **全量 Shadow DOM 与 SSR 支持**：支持 `<bili-comments>` 与楼中楼 Shadow DOM 递归监听、`window.__INITIAL_STATE__` SSR 净化及 `/x/v2/subtitle/web/view`、XHR/Fetch 统一接口拦截。

## 安装与构建

```bash
pnpm install
npm run check   # TypeScript 类型检查 + esbuild 打包至 dist/ + Vitest 自动化测试
```

打包完成后，打开 Chrome / Edge / Ego 浏览器扩展管理页（`chrome://extensions`）：
1. 开启右上角 **开发者模式**；
2. 点击 **加载已解压的扩展程序**；
3. 选择本项目的 `dist/` 目录即可使用。

## 开源许可

本项目继承母本与上游协议，采用 **GNU General Public License v3.0 (GPL-3.0)** 开源，详见 [`LICENSE`](./LICENSE)。
