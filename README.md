<div align="center">

<img src="public/assets/icon.svg" width="128" alt="墨译 InkTrans">

<h1>墨译 InkTrans</h1>

<p>
  <a href="https://chromewebstore.google.com/detail/nfliboaeadadophfcmldafkhhefpninb"><img src="https://img.shields.io/badge/Chrome_Web_Store-4285F4?logo=googlechrome&logoColor=white" alt="从 Chrome 应用商店安装墨译"></a>
  <img src="https://img.shields.io/github/manifest-json/v/lqqk7/inktrans?filename=public/manifest.json&label=version&color=059669" alt="version">
  <a href="https://github.com/lqqk7/inktrans/releases"><img src="https://img.shields.io/github/downloads/lqqk7/inktrans/total?color=10B981" alt="downloads"></a>
  <img src="https://img.shields.io/badge/Chrome-138%2B-059669?logo=googlechrome&logoColor=white" alt="Chrome 138+">
  <img src="https://img.shields.io/badge/Manifest-V3-646A73" alt="Manifest V3">
  <img src="https://img.shields.io/badge/WebGPU-Local%20LLM-065F46" alt="WebGPU Local LLM">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-6B35B0" alt="MIT license"></a>
</p>

<p><strong>简体中文</strong> · <a href="README.en.md">English</a></p>

<p><strong>不传云端，本地直译。</strong><br>Chrome 纯本地开源翻译扩展：浏览器原生端侧翻译 + 多档 WebGPU 开源大模型 + Kokoro-82M 本地神经语音。<br>永久免费，没有广告，不需要注册，不用装 Ollama，文本只留在你的本地浏览器。</p>

<p><a href="#安装">安装</a> · <a href="#功能">功能</a> · <a href="#本地模型选型">模型选型</a> · <a href="PRIVACY.md">隐私政策</a> · <a href="https://github.com/lqqk7/inktrans/issues">反馈</a></p>

</div>

![网页双语对照与轻量浮窗](store/1-floating.png)

## 安装

**[从 Chrome 应用商店安装墨译](https://chromewebstore.google.com/detail/nfliboaeadadophfcmldafkhhefpninb)**

### 手动安装

需要桌面版 Chrome 138 或更高版本（使用本地 WebGPU 大模型需开启浏览器硬件加速）：

1. 打开[最新版本](https://github.com/lqqk7/inktrans/releases/latest)页面，在 Assets 中下载 `inktrans-<版本>.zip`。
2. 解压到一个固定的文件夹。安装后请勿移动或删除该文件夹，否则扩展无法运行。
3. 打开 `chrome://extensions`，开启右上角的「开发者模式」。
4. 点击「加载已解压的扩展程序」，选择解压后包含 `manifest.json` 的文件夹。
5. 点击浏览器工具栏的墨译图标打开设置中心，即可管理本地模型或配置各场景引擎；刷新已打开的网页即可使用网页浮窗、划词翻译、输入框翻译与视频字幕。

**更新**：手动安装的版本不会自动更新。请下载新版安装包，用其中的文件替换原文件夹里的内容，在扩展程序页重新加载墨译，并刷新已打开的网页。请勿先移除扩展，也不要更换文件夹位置，否则设置、术语表与已缓存的本地模型权重会丢失。

## 功能

| 模块 | 内容 |
| --- | --- |
| 网页双语对照 | 视口优先懒加载与无限滚动动态追踪；内置 X、GitHub、Reddit、Hacker News、Medium/Substack、arXiv 精选排版规则；支持鼠标悬停 + `Option / Alt` 单段快翻、译文置于原文上方或下方、**学外语译文模糊遮罩**（悬停或点击揭晓）、同步翻译标签页 `<title>`、按域名设置「始终自动 / 永不自动」与站内跳转自动续翻，一键无损还原原文 DOM |
| 本地 PDF 双语阅读器 | 内置离线 PDF.js 渲染器，拖拽本地 PDF 即可左右分栏对照阅读（左侧高分原版页面、右侧自动还原自然段落并逐页/全文本地翻译），支持双语 / 仅译文 / 模糊遮罩切换、点击段落回指原文位置、一键收藏生词与导出双语 Markdown |
| 划词胶囊与本地生词本 | Shadow DOM 样式隔离，选中文本即弹出横向圆角工具条：快翻、本地大模型精翻、Kokoro-82M 离线朗读、一键复制与按网站隐藏；译文卡片支持**一键收藏生词**（自动附带原句语境与来源链接），在设置中心可检索、朗读并导出标准 **Anki `.tsv`** 牌组 |
| 输入框原地翻译 | 支持 `<input>`、`<textarea>` 与 `contenteditable`（适配 X、GitHub 等富文本编辑器），支持 `Alt+E` 或快速连按三次空格原地替换，并自动匹配当前网页语言（日文站敲中文自动变日文、英文站自动变英文） |
| 视频双语字幕与导出 | YouTube 端被动截获播放器 `timedtext` 字幕轨，自动合并 ASR 碎词为完整句子并按播放进度提前预翻（播放器内嵌「墨」字开关 + DOM 实时兜底）；其他网站接管标准 HTML5 `<video>` `<track>` 字幕，支持双语 / 仅译文、三档字号、全屏显示，以及一键导出双语 **`.srt` 字幕与 Markdown 笔记** |
| 本地模型与回环服务 | 除浏览器内置三档 WebGPU 模型与三态管理外，新增**本机 OpenAI 兼容服务（Ollama / LM Studio / oMLX）**，支持一键检测本机模型并接入全场景编排（仅限 `127.0.0.1` / `localhost` / `[::1]` 回环地址，按需申请权限）；本地大模型支持**四档译文风格**（通用 / 技术文档 / 学术论文 / 社媒口语）与页面标题语境提示 |
| 术语表、备份与设置中心 | 网页端保留极简右侧悬浮签与可拖拽轻量浮窗；设置中心支持**术语表多格式批量导入**（`=` / `->` / CSV / TSV）与 CSV 导出，以及**单文件 JSON 全量备份与恢复**（覆盖 / 合并模式），换电脑或重装浏览器一键迁移 |

| 本地双语 PDF 阅读器（100% 离线） | 多模型与本机回环服务（Ollama / oMLX） |
| --- | --- |
| ![本地双语 PDF 阅读器](store/6-pdf.png) | ![模型与本机回环服务](store/2-models.png) |

| 批量术语表 · 生词本 Anki · JSON 备份 | 划词多工具胶囊 |
| --- | --- |
| ![数据与生词本](store/7-data.png) | ![划词多工具胶囊](store/4-selection.png) |

## 本地模型选型

所有模型权重**不打包进扩展安装包**，从自选源（`Hugging Face` 或中国大陆加速源 `HF Mirror`）按需下载并缓存在浏览器本地 `CacheStorage`，下载完成后断网可用。翻译模型不会在后台自动下载，仅在你于「模型与语音库」下载、启用或主动选用某个本地模型翻译时才下载；Kokoro 语音模型（约 88 MB）除可在设置中下载外，首次使用 Kokoro 朗读时也会自动下载。

| 模型 / 语音 | 下载体量 | 显存 / 硬件建议 | 速度表现 | 最适合的场景 |
| --- | --- | --- | --- | --- |
| **Chrome 原生端侧翻译**（默认） | 0 MB 扩展增重 | 任意桌面电脑（Chrome 138+，CPU 可跑） | 极速（约 8–20 ms / 句） | 整页双语快刷、直播 / 快语速字幕、低配本主力 |
| **Qwen3 0.6B**（轻量） | 543 MB (`q4f16`) | 约 1.0–1.5 GB 内存，8–16GB 核显本 / M1 起 | 极快（约 120+ tok/s） | 低配电脑整页离线翻译、快速划词、轻量输入框 |
| **腾讯混元 HY-MT1.5 1.8B**（均衡主力） | 1.14 GB (`q4f16`) | 约 2.2–3.0 GB 显存，16GB+ Apple Silicon 或 4GB+ 独显 | 快（M5 Pro 实测 63–98 tok/s） | 中英划词精翻、发帖回复、视频预翻字幕、术语表文档 |
| **Google TranslateGemma 4B**（旗舰） | 2.53 GB (`q4f16`) | 约 4.5–5.5 GB 显存，24GB+ M Pro/Max 或 8GB+ 独显 | 中快（约 25–45 tok/s） | 学术论文与技术长文精读、浮窗长文对照、100+ 欧洲与小语种 |
| **Kokoro-82M 本地神经语音**（划词朗读） | 约 88 MB (`q8`) + 0.5 MB / 音色 | 任意现代桌面浏览器（WASM 独立 Worker） | 离线实时 24 kHz | 10 款美 / 英广播级英文朗读，非英文自动回退系统语音（仅使用本机本地音色） |

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Alt + Shift + T` | 开启 / 还原当前网页双语对照翻译 |
| `Alt + Shift + I` | 打开 / 收起当前网页翻译浮窗 |
| 鼠标悬停段落 + 轻按 `Option / Alt` | 仅翻译（或还原）光标所在单段 |
| `Alt + E` 或快速连按三次空格 | 原地翻译当前输入框内容 |
| `⌘ / Ctrl + Enter` | 在浮窗工作台立即翻译 |

## 使用须知

- **Chrome 原生端侧翻译**依赖桌面版 Chrome 138+ 内置的 `Translator` 与 `LanguageDetector` API，首次翻译某语言对时由 Chrome 自动下载对应几十 MB 的端侧语言包。
- **本地 WebGPU 模型**在 Offscreen Web Worker 中运行，所有 ONNX Runtime WASM 文件均随扩展本地打包，不执行任何远程脚本。
- **三态管理**：已下载模型点「启用（常驻）」后加载进显存并保持常驻；点「卸载」会立刻释放显存/内存且保留磁盘缓存，不再占用运行内存；点「删除」经二次确认后会彻底清除该模型的本地缓存文件。
- **Chrome 重启恢复**：默认开启「Chrome 重启时自动重新加载已启用的模型」，仅恢复本地已缓存模型，绝不在启动时自动联网下载未下载模型，可在设置中心关闭。

## 隐私

翻译文本、术语表、历史记录和偏好设置全部保存在你的本地浏览器中，不上传至任何云端翻译服务或开发者服务器。详见[隐私政策](PRIVACY.md)。

## 反馈

遇到问题或有建议，请[提交 Issue](https://github.com/lqqk7/inktrans/issues)，或发送邮件至 [mail@liqq.me](mailto:mail@liqq.me)。

## 赞赏

工具永久免费使用，赞赏随缘。

赏口猫粮，随缘就好：

<img src="public/assets/reward.png" alt="微信赞赏码" width="240">

## 开发

开发需要 Node.js 20+ 和 pnpm（推荐 12）。端到端测试还需要桌面版 Chrome 138+。

请用 pnpm 安装依赖。`pnpm-workspace.yaml` 会跳过 Transformers.js 的多平台原生包 `onnxruntime-node`，扩展使用的 `onnxruntime-web` 和 WebAssembly 文件仍会随扩展打包。

```bash
pnpm install        # 安装依赖
pnpm typecheck      # TypeScript 类型检查
pnpm test           # 单元测试
pnpm build          # 构建扩展至 dist/
pnpm zip            # 生成 release/inktrans-<版本>.zip 及 SHA-256
pnpm test:e2e       # 真实 Chrome 端到端测试（17 项）
```

| 路径 | 内容 |
| --- | --- |
| `src/background/` | MV3 Service Worker：多模型与本机回环服务调度、LRU 缓存、流式 Port 中继、生词本与备份恢复、重启自动恢复常驻、右键菜单 |
| `src/content/` | 网页内容脚本：轻量可拖拽浮窗与悬浮签、整页双语对照（含模糊遮罩）、视频字幕与导出、Shadow DOM 划词胶囊、输入框翻译 |
| `src/engines/` | Chrome 原生 `Translator` / `LanguageDetector` 封装与本机回环 OpenAI 兼容推理引擎 |
| `src/pdf/` | 100% 本地双语 PDF 阅读器（离线 PDF.js 渲染、段落还原、逐页/全文翻译与 Markdown 导出） |
| `src/offscreen/` | Offscreen Document + 多模型 WebGPU 并发 Worker + Kokoro-82M 语音 Worker |
| `src/options/` | 宽屏左侧栏设置中心（模型与语音库、本机回环服务、场景编排、全量偏好、术语表/生词本/备份恢复、关于与赞赏） |
| `src/workbench/` | 网页浮窗内嵌工作台 UI（译文、本页快捷与字幕导出、历史） |
| `src/shared/` | 公共类型、三档模型规格、多模型 Prompt 与风格模板、PDF 段落还原、备份与 Anki/CSV/SRT 导出、规则与存储 |
| `store/` | Chrome 应用商店截图、宣传图块与提审填写材料（`store/listing.md`） |

## 许可

代码以 [MIT 许可证](LICENSE)开源。赞赏码图片不在许可范围内，分发修改版时请移除 `public/assets/reward.png`；移除后，设置页不再显示赞赏区域。本地翻译模型与语音模型权重遵循各自上游开源许可协议。
