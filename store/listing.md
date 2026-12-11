# Chrome 应用商店发包与提审材料

适用版本：0.4.0。各段可直接粘贴到 Chrome 应用商店开发者信息中心（Chrome Web Store Developer Dashboard）的对应栏位。

> 当前状态：首次提审准备阶段。审核通过后，请将生成的商店链接与扩展 ID 补入本文件顶部、`README.md`、`README.en.md` 以及 GitHub Release 说明。

## 提交步骤

1. 打开 https://chrome.google.com/webstore/devconsole 。确认 Google 账号已开启两步验证，账号设置中的联系邮箱已验证。
2. 点击「新增内容（New Item）」，上传安装包 `release/inktrans-0.4.0.zip`（运行 `pnpm build && pnpm zip` 生成）。
3. 填写「商品详情」（第一节）。扩展安装包内置 `zh_CN` 与 `en` 两种语言，后台可切换语言分别填写中文与英文说明并上传截图。
4. 填写「隐私权规范」（第二节）。
5. 填写「分发」（第三节）和「审核测试说明」（第四节）。
6. 提交审核。建议在提交确认框中**取消勾选「审核通过后自动发布」**，待审核通过后核对无误再手动点击发布（审核通过后有 30 天手动发布窗口）。
7. 正式发布后，将商店链接与徽章补入 `README.md` 与 `README.en.md` 并推送更新。

图片素材均已按商店尺寸规范放入仓库 `store/` 目录：
- 商店图标 128×128：`public/assets/icons/icon128.png`
- 5 张屏幕截图 1280×800：`store/1-floating.png`、`store/2-models.png`、`store/3-scenes.png`、`store/4-selection.png`、`store/5-about.png`
- 小型宣传图块 440×280：`store/promo-440x280.png`

---

## 一、商品详情

**名称**（取自安装包 `_locales/*/messages.json`，后台不可改）：
- 中文：`墨译 InkTrans — 纯本地双引擎翻译`
- English：`InkTrans — Local Dual-Engine Translator`

**摘要**（取自安装包 `_locales/*/messages.json`，后台不可改）：
- 中文：`免费开源、零云端上传的纯本地翻译扩展：Chrome 内置端侧翻译 + 多档 WebGPU 本地大模型（Qwen3 / 混元 1.8B / TranslateGemma 4B）+ Kokoro-82M 本地神经语音。`
- English：`Free, open-source, 100% local Chrome translator: Built-in Translator API + multi-model WebGPU LLMs (Qwen3 / Hunyuan 1.8B / TranslateGemma 4B) + Kokoro-82M neural TTS.`

**类别**：生产工具（Productivity）　**语言**：中文（简体）、English。

**详细说明（简体中文）**：

```text
墨译（InkTrans）是一款免费、开源、100% 在本机浏览器内运行的翻译扩展。无需云端翻译 API，无需安装 Ollama 等本地服务，不上传任何待翻译文本。

【浏览器原生 + 多档 WebGPU 本地大模型】
• 默认使用 Chrome 138+ 内置端侧 Translator API，零下载、毫秒级响应、不吃显卡。
• 可按需启用并混搭三档开源本地翻译大模型（在浏览器 WebGPU 内离线运行，下载缓存后断网可用）：
  - Qwen3 0.6B（543 MB）：轻量极速，适合 8–16GB 轻薄本。
  - 腾讯混元 HY-MT1.5 1.8B（1.14 GB）：均衡主力，中英语感自然，懂技术缩写与网络语境，原生支持术语表精准干预。
  - Google TranslateGemma 4B（2.53 GB）：旗舰质量，覆盖 100+ 语种，适合论文与长文精读。
• 支持同时启用多个模型，按场景独立指派不同模型（例如整页双语走 Chrome 原生极速，划词、输入框与字幕走混元 1.8B，浮窗长文走 TranslateGemma 4B）。
• 已下载模型提供清晰的三态管理：启用（常驻显存，支持重启自动恢复）、卸载（释放显存/内存且保留本地缓存）、删除（二次确认彻底清理本地权重）。

【五大高频翻译场景】
1. 网页双语对照与悬停单段翻译：视口优先懒加载与无限滚动追踪；针对 X、GitHub、Reddit、Hacker News、Medium/Substack、arXiv 精选排版适配；支持鼠标悬停 + Option/Alt 仅翻单段、译文置于原文上方或下方、同步翻译标签页标题、按域名设置始终/永不自动翻译，一键无损还原原页。
2. 划词多工具胶囊条与离线神经语音：选中文本弹出 Shadow DOM 样式隔离的工具胶囊（快翻、本地大模型精翻、朗读、复制、隐藏），支持流式出字；内置可选 Kokoro-82M 本地神经语音（~88 MB，10 款自然英/美音色离线 24kHz 朗读，非英文自动回退本机高品质系统语音）。
3. 输入框原地翻译：支持普通输入框与 X、GitHub 等富文本编辑器，按 Alt+E 或连按三次空格原地替换，并自动匹配当前网页语言（日文站敲中文自动变日文、英文站自动变英文）。
4. 视频双语字幕：支持 YouTube 字幕轨自动合并 ASR 碎词断句与提前预翻（播放器内嵌开关），同时支持标准 HTML5 视频字幕与全屏显示。
5. 精简网页浮窗 + 宽屏设置中心：网页右侧保留极简悬浮签与可拖拽浮窗，不挤占页面宽度；点击工具栏图标直达宽屏左侧导航设置中心。

【数据与费用】
翻译文本、自定义术语表、本地历史与偏好设置全部留在本地浏览器，零云端上传，无账号注册，无广告，无遥测，全部功能永久免费并基于 MIT 开源。设置页「关于与赞赏」含有一张随缘赞赏码，是否赞赏不影响任何功能。
```

**详细说明（English）**：

```text
InkTrans is a free, open-source, 100% local Chrome translation extension. No cloud translation APIs, no external Ollama daemon, and zero text uploads.

BUILT-IN TRANSLATOR + MULTI-MODEL WEBGPU LLMS
• Uses Chrome 138+ built-in Translator & LanguageDetector API by default — zero extra downloads, millisecond latency, works on any desktop.
• Optionally download and run up to three open-source ONNX translation models directly inside Chrome via WebGPU (cached locally for offline use):
  - Qwen3 0.6B (543 MB): Ultra-lightweight for 8–16 GB laptops.
  - Tencent Hunyuan HY-MT1.5 1.8B (1.14 GB): Balanced workhorse with natural phrasing and native custom glossary support.
  - Google TranslateGemma 4B (2.53 GB): Flagship quality across 100+ languages for papers and long-form reading.
• Enable multiple models simultaneously and assign different models to different scenes (e.g., Chrome Built-in for full webpages, Hunyuan 1.8B for selections/inputs/subtitles, TranslateGemma 4B for long-form workbench reading).
• Clear 3-state model management: Enable (keep resident in VRAM with optional auto-restore on Chrome startup), Unload (free RAM/VRAM while keeping cached weights on disk), and Delete (remove cached files).

FIVE CORE WORKFLOWS
1. Bilingual Webpages & Hover Paragraph Toggle: Viewport-first lazy translation with dynamic feed support, curated selectors for X, GitHub, Reddit, Hacker News, Medium/Substack, and arXiv, hover + Option/Alt single-paragraph toggle, translation above or below original, page title translation, per-domain rules, and lossless restore.
2. Selection Pill & Local Neural Read-Aloud: Style-isolated Shadow DOM pill bar with instant translate, local LLM refine, read-aloud, copy, and per-site hide. Includes optional Kokoro-82M local neural TTS (~88 MB, 10 natural US/UK English voices at 24 kHz, with automatic OS voice fallback for other languages).
3. In-Place Input Translator: Press Alt+E or triple-space inside <input>, <textarea>, or contenteditable editors (X, GitHub, etc.), automatically matching the host page's language.
4. Bilingual Video Subtitles: Merges fragmented YouTube ASR captions into complete sentences with prefetch translation and an inline player toggle, plus standard HTML5 <video> <track> support including fullscreen.
5. Slim Floating Workbench & Wide Settings Center: Draggable webpage floating panel without squeezing page width; click the toolbar icon for the full sidebar-navigated Settings & Model Center.

PRIVACY & PRICE
All text, settings, glossaries, and history remain in your local browser. Zero cloud text uploads, no sign-up, no ads, no telemetry, MIT open-source and free forever. An optional WeChat tip QR image is placed in Settings > About and does not affect any feature.
```

**主页网址**：`https://github.com/lqqk7/inktrans`

**支持网址**：`https://github.com/lqqk7/inktrans/issues`

**图片上传清单**

| 栏位 | 文件路径 | 规格 |
| --- | --- | --- |
| 商店图标 | `public/assets/icons/icon128.png` | 128×128 PNG（真透明 RGBA） |
| 屏幕截图 1 | `store/1-floating.png` | 1280×800 PNG（网页双语对照 + 轻量浮窗） |
| 屏幕截图 2 | `store/2-models.png` | 1280×800 PNG（宽屏设置中心 · 多模型与语音库） |
| 屏幕截图 3 | `store/3-scenes.png` | 1280×800 PNG（场景引擎编排与硬件预设） |
| 屏幕截图 4 | `store/4-selection.png` | 1280×800 PNG（划词多工具胶囊菜单条） |
| 屏幕截图 5 | `store/5-about.png` | 1280×800 PNG（关于与赞赏 / 零云端上传） |
| 小型宣传图块 | `store/promo-440x280.png` | 440×280 PNG（不区分语言，上传一张） |

---

## 二、隐私权规范

**单一用途说明**

```text
为用户提供完全在本地浏览器中运行的网页、划词、输入框与视频字幕翻译及离线文本朗读功能，无需将任何待翻译文本上传至云端服务器。

Provides 100% local, in-browser translation (bilingual webpages, text selections, in-place input fields, and video subtitles) and offline text-to-speech without uploading any user text to cloud servers.
```

**权限理由**

`storage`

```text
在用户本地浏览器中保存偏好设置、分场景模型配置、域名规则、自定义术语表和本地翻译历史。

Stores user preferences, per-scene model routing, domain rules, custom glossaries, and local translation history in chrome.storage.local.
```

`offscreen`

```text
在 Manifest V3 后台创建 Offscreen Document，用于在独立的 Web Worker 中运行用户主动启用的本地 WebGPU ONNX 翻译模型及 Kokoro-82M 本地神经语音合成，并通过 Web Audio API 播放离线朗读音频。

Creates an MV3 Offscreen Document to host Dedicated Web Workers for user-enabled local WebGPU ONNX translation models and Kokoro-82M local neural TTS synthesis, and to play synthesized speech via the Web Audio API.
```

`contextMenus`

```text
在网页右键菜单中提供「开启/还原网页双语对照」「翻译选中文本」「打开网页翻译浮窗」「打开设置中心」四个快捷入口。

Adds right-click context menu shortcuts to toggle bilingual page translation, translate selected text, toggle the floating panel, and open the Settings Center.
```

`activeTab`

```text
在用户触发快捷键或右键菜单时，与当前活动标签页通信以切换网页双语翻译或呼出网页浮窗。

Communicates with the currently active tab when the user invokes a keyboard shortcut or context menu action to toggle bilingual page translation or the floating panel.
```

主机权限 `https://huggingface.co/*`、`https://*.hf.co/*`、`https://hf-mirror.com/*`、`https://*.hf-mirror.com/*`

```text
仅在用户主动选择下载开源本地翻译模型（Qwen3 0.6B / HY-MT1.5 1.8B / TranslateGemma 4B）或 Kokoro-82M 语音模型时，从用户自选的模型托管源（Hugging Face 官方源或 HF Mirror 镜像源）拉取静态 ONNX 模型权重与分词器文件并缓存到本地浏览器，解决镜像站跨域响应头限制。绝不发送任何用户文本或个人数据。

Used exclusively when the user explicitly chooses to download open-source static ONNX model weights, tokenizers, or voice files from Hugging Face or HF Mirror for local browser caching (required because mirror redirects do not send wildcard CORS headers). No user text or personal data is ever sent.
```

内容脚本匹配 `http://*/*`、`https://*/*` 及 `https://www.youtube.com/*`

```text
用于在用户浏览任意网页时按用户操作渲染双语对照段落、划词工具胶囊、输入框原地翻译、网页浮窗以及 HTML5/YouTube 视频双语字幕。YouTube 主世界脚本仅被动监听页面已请求的 timedtext 字幕轨，不修改网站账号数据或发送外部请求。

Enables user-triggered bilingual webpage layout, Shadow DOM selection translation pill, in-place input translation, draggable floating workbench, and HTML5/YouTube bilingual subtitles. The MAIN-world script on YouTube passively observes already-fetched timedtext subtitle tracks and never transmits data externally.
```

**远程代码**：选择「**否，我没有使用远程代码**」。

如审核员询问 `wasm-unsafe-eval` 或 ONNX 文件加载，可粘贴以下说明：

```text
All executable JavaScript and ONNX Runtime WebAssembly binaries (dist/assets/wasm/ort-wasm-simd-threaded.asyncify.mjs and .wasm, plus inline espeak-ng WASM) are bundled directly inside the extension package. The 'wasm-unsafe-eval' CSP directive is used strictly to instantiate these bundled local WebAssembly modules. Downloaded files from Hugging Face / HF Mirror are strictly static non-executable data files (ONNX tensor weights, JSON configs, and binary voice embeddings).
```

**数据使用**

| 数据类型 | 是否勾选 | 依据 |
| --- | --- | --- |
| 网站内容 | 是 | 仅在用户主动触发翻译时，于本机浏览器内存/WebGPU 中读取并翻译当前页面的选中文本、正文段落、输入框内容或视频字幕；除用户主动在浮窗工作台翻译保留本地历史外，不持久保存网页内容，也绝不上传至任何服务器 |
| 个人身份信息 | 否 | 不收集或存储 |
| 健康、财务、身份验证、位置、个人通信、网络记录、用户活动 | 否 | 不收集、不追踪、不监控 |

三项合规认证均可勾选：
- 不向第三方出售或传输用户数据（核准用途除外）。
- 不将用户数据用于与单一用途无关的目的。
- 不将用户数据用于判断信用或放贷。

**隐私政策网址**：`https://github.com/lqqk7/inktrans/blob/main/PRIVACY.md`

---

## 三、分发

- **付款**：免费，不含应用内购买。
- **公开范围**：公开（提交审核时取消勾选“审核通过后自动发布”）。
- **地区**：所有地区。
- **欧盟经营者声明**：按开发者个人实际情况自行申报（如实选择非经营者/经营者）。

---

## 四、审核测试说明

```text
1. Open any English webpage (for example https://example.com or a GitHub README) in Chrome 138+.
2. Click the right-edge floating dock icon (or press Alt+Shift+T) to toggle bilingual page translation; click again to restore the original DOM cleanly.
3. Select any English sentence on the page: a Shadow DOM pill bar appears with quick translate, local LLM refine, read-aloud, copy, and more options.
4. Click into any text box or textarea, type a short sentence, and press Alt+E (or triple-space) to translate in-place.
5. Click the InkTrans extension icon in the Chrome toolbar to open the full Settings & Model Center tab:
   - Default engine uses Chrome's built-in Translator API with zero downloads.
   - Optional local WebGPU models (Qwen3 0.6B / Hunyuan 1.8B / TranslateGemma 4B) and Kokoro-82M neural TTS can be downloaded on demand from Hugging Face and managed via Enable (resident) / Unload (free memory, keep cache) / Delete (remove cached files).
6. On YouTube or any HTML5 <video> with captions, bilingual subtitles display automatically and can be toggled from the player bar or Settings.

No account login, no backend server, and no paid features are required.
```

如后台提示超出字数，改用短版：

```text
1. Open any webpage in Chrome 138+ and press Alt+Shift+T (or click the right-edge dock) to toggle bilingual translation.
2. Select text to open the Shadow DOM translation pill; press Alt+E inside an input box to translate in-place.
3. Click the toolbar icon to open the Settings & Model Center (default uses Chrome Built-in Translator API; optional WebGPU models and Kokoro-82M TTS download on demand from Hugging Face).
No account, no backend, and no paid features.
```

---

## 五、审核通过后收尾清单

| 事项 | 状态 | 说明 |
| --- | --- | --- |
| 公开仓库与 GitHub Release | 待确认 | `https://github.com/lqqk7/inktrans` + `v0.4.0` Release 附 `inktrans-0.4.0.zip` 与 SHA-256 |
| Chrome 商店首次提交审核 | 待突突后台上传 | 上传 `release/inktrans-0.4.0.zip` 与 `store/` 图件，取消勾选自动发布 |
| 审核通过后补入商店链接 | 待审核通过 | 将商店 URL 与 `Chrome Web Store` 徽章补入 `README.md`、`README.en.md` 与 Release 说明 |
