# 墨译 InkTrans 0.5.1 · Chrome 应用商店发布材料

**已上架**　[从 Chrome 应用商店安装墨译](https://chromewebstore.google.com/detail/nfliboaeadadophfcmldafkhhefpninb)

扩展 ID 为 `nfliboaeadadophfcmldafkhhefpninb`。2026 年 12 月 31 日提交 0.5.1 时，商店后台显示公开版为 0.5.0，0.5.1 待审核，已勾选审核通过后自动发布。

## 0.4.0 提审记录

首次审核因中英文商品说明列举多个网站名称被拒（Yellow Argon）。修订时移除了站点清单，改用实际使用场景介绍功能。后续更新时需分别预览两个语言版本，避免重复堆砌关键词。参见 [Chrome 应用商店违规排查指南](https://developer.chrome.com/docs/webstore/troubleshooting)。

## 一、商品详情

### 详细说明（简体中文）

```text
不传云端，本地直译。

墨译是一款免费开源的 Chrome 翻译扩展。读外文资料时，先用浏览器内置翻译通读整页，遇到一句难懂的话，选中它，换本地大模型再译一次。两种引擎都在你的电脑上运行，原文无需发给云端翻译服务。

【双引擎与本机模型，按场景搭配】

默认使用 Chrome 内置翻译，无需安装额外软件或配置 API 密钥。首次使用某个语言组合时，浏览器可能需要下载语言包。

如果设备支持 WebGPU，还可以直接在浏览器里运行大模型；如果电脑本机已运行兼容 OpenAI 接口的本地推理服务，也可以仅通过本机回环地址直连复用更大参数的本地模型（按需授权，绝不连接任何云端地址）。网页、划词、输入框、字幕、PDF 阅读和浮窗都能单独指定引擎，本地模型还支持选择通用、技术文档、学术论文和口语四种译文风格，并可附带页面标题作为语境参考。

【三档浏览器内本地模型，按需下载】

• Qwen3 0.6B（约 543 MB）体积最小，适合内存有限的电脑和日常短句翻译。
• 混元 HY-MT1.5 1.8B（约 1.14 GB）适合中英互译。阅读技术文档时，可以把专业词汇和惯用译法加入术语表，支持批量粘贴导入与 CSV 导出。
• TranslateGemma 4B（约 2.53 GB）适合多语种阅读和长段落精读，对设备内存要求较高。

以上为常用量化版本的下载大小。模型缓存后可离线翻译。不用时可以卸载模型来释放内存，下次启用无需重新下载。想腾出磁盘空间，也可以直接删除缓存。

【从网页到 PDF，全部留在本地完成】

1. 网页双语对照与学外语模式
优先翻译眼前的段落，向下滚动时继续翻译新内容。译文可以放在原文上方或下方，可开启译文模糊遮罩（悬停或点击揭晓，适合精读外语），也能同步翻译标签页标题。按住 Alt（Mac 上为 Option）悬停即可只翻一段。常读的网站可以设为始终翻译或从不翻译。

2. 本地双语 PDF 阅读器
内置离线 PDF 渲染器，拖入本机 PDF 即可左右分栏对照阅读，保留原版图表与公式排版。支持逐页或全文本地翻译、双语/仅译文/模糊遮罩切换、点击译文回指原文位置、一键收藏生词及导出双语 Markdown 笔记。

3. 划词翻译、离线朗读与生词本
选中文字，直接在旁边的工具条上快翻、换模型精翻、复制、朗读或收藏进本地生词本（自动附带原句语境与来源标题）。下载 Kokoro-82M 英语语音模型后，可离线使用 10 种英美音色；也可调用本机离线系统音色朗读。生词本支持检索、朗读与一键导出标准 Anki 制表符文件。

4. 输入框原地翻译
在外语网页上用中文写好回复，按 Alt+E 或连按三次空格，墨译会根据网页语言把输入框里的文字替换为译文。检查后再自行发送，支持普通输入框和部分富文本编辑器。

5. 视频双语字幕与导出
利用视频已有的字幕轨，对部分自动生成的零碎字幕合并断句，提前翻译即将播放的内容。可切换双语或仅显示译文，支持三档字号和全屏观看，并可在浮窗中一键导出双语 SRT 字幕文件或带时间戳的 Markdown 笔记。

6. 浮窗工作台与单文件备份恢复
从网页右侧打开可拖动的浮窗，粘贴长段落、对照不同引擎的译文，或找回刚才翻过的句子。设置、术语表、生词本和翻译历史均保存在本机浏览器中，支持导出单文件 JSON 备份，换设备时按合并或覆盖模式一键恢复。

【隐私与费用】

全部翻译内容、术语表、生词本与历史记录仅保存在本机浏览器中，不上传至任何云端翻译服务。无需注册，无广告，无遥测，全部功能免费。设置页提供自愿赞赏入口。
```

### 详细说明（English）

```text
Read a whole page with Chrome’s built-in translator. When a sentence needs a closer look, select it and try a second translation with a local AI model. InkTrans runs both engines on your computer, without sending your text to a cloud translation service.

Choose an engine for each task

InkTrans is a free, open-source Chrome extension. Start with the built-in translator with no extra software or API key required. Chrome may download a language pack the first time you use a language pair.

On devices with WebGPU, you can also run translation models directly in the browser, or connect an optional local OpenAI-compatible inference server running on your own machine via loopback-only permissions (127.0.0.1 / localhost). Assign separate engines for webpages, selections, text fields, captions, PDF reading and the floating panel. Local models also support four tone styles (General, Technical, Academic, Conversational) and page title context.

Download only the models you need

• Qwen3 0.6B (about 543 MB) is the smallest option, useful for short passages and computers with limited memory.
• Hunyuan HY-MT1.5 1.8B (about 1.14 GB) is a good fit for Chinese and English. Manage technical terms with batch glossary import and CSV export.
• TranslateGemma 4B (about 2.53 GB) supports multilingual reading and longer passages on devices with more memory.

Sizes are approximate downloads for the listed models in a common quantized format. Once cached, models work offline. Unload a model to free memory without downloading it again next time, or delete its cache to reclaim disk space.

Six local workflows from webpages to PDFs

1. Bilingual webpages and blur learning mode
InkTrans translates visible paragraphs first and continues as you scroll. Place translations above or below the original, blur translations until hovered or clicked for language study, translate tab titles and set sites to always or never translate. Hold Alt (Option on Mac) and hover to translate a single paragraph.

2. Offline bilingual PDF reader
Drop any local PDF into the built-in offline PDF reader for side-by-side viewing that keeps original figures and formulas intact. Translate page by page or the whole document locally, switch between bilingual, translation-only or blur views, save terms to your vocabulary notebook and export bilingual Markdown.

3. Select text, listen and build a vocabulary notebook
Use the selection toolbar to translate, switch models, copy, hear text aloud or save words with their surrounding context sentence. Download Kokoro-82M for offline English speech with 10 US and UK voices, or use on-device system voices. Search saved words in Settings and export them to Anki TSV format.

4. Write in another language
Draft a reply in your own language. Press Alt+E or tap the space bar three times to translate it in place using the page language as the target. Review the result before sending. Works in standard text fields and supported rich text editors.

5. Bilingual video captions and export
InkTrans uses existing captions, joins fragmented automatic captions into sentences and translates upcoming lines ahead of playback. Show both languages or translations only, choose from three text sizes, watch in full screen and export captured captions as SRT or timestamped Markdown notes.

6. Floating panel and single-file JSON backup
Open the draggable panel from the right edge of the page to compare engines or check recent translations without resizing the page. Export settings, glossaries, vocabulary and history to a single local JSON file and restore with merge or replace mode whenever needed.

Privacy and pricing

Settings, glossary entries, vocabulary and translation history stay in your browser and are never uploaded to cloud translation APIs. No account, ads or telemetry. All features are free. Donations in Settings are optional.
```

### 安装包信息（仅供核对）

**名称**（取自安装包 `_locales/*/messages.json`，后台不可改）：
- 中文：`墨译 InkTrans — 纯本地双引擎翻译`
- English：`InkTrans — Local Dual-Engine Translator`

**摘要**（取自安装包 `_locales/*/messages.json`，后台不可改）：
- 中文：`免费开源、零云端上传的纯本地翻译扩展：Chrome 内置端侧翻译 + 多档 WebGPU 本地大模型（Qwen3 / 混元 1.8B / TranslateGemma 4B）+ Kokoro-82M 本地神经语音。`
- English：`Free, open-source, 100% local Chrome translator: Built-in Translator API + multi-model WebGPU LLMs (Qwen3 / Hunyuan 1.8B / TranslateGemma 4B) + Kokoro-82M neural TTS.`

**类别**：生产工具（Productivity）　**语言**：中文（简体）、English。

**主页网址**：`https://github.com/lqqk7/inktrans`

**支持网址**：`https://github.com/lqqk7/inktrans/issues`

**图片上传清单**

| 栏位 | 文件路径 | 规格 |
| --- | --- | --- |
| 商店图标 | `public/assets/icons/icon128.png` | 128×128 PNG（真透明 RGBA） |
| 屏幕截图 1 | `store/1-floating.png` | 1280×800 PNG（网页双语对照 + 轻量浮窗） |
| 屏幕截图 2 | `store/6-pdf.png` | 1280×800 PNG（100% 本地双语 PDF 阅读器） |
| 屏幕截图 3 | `store/2-models.png` | 1280×800 PNG（多模型三态管理 + 本机回环服务） |
| 屏幕截图 4 | `store/7-data.png` | 1280×800 PNG（批量术语表 + 本地生词本 Anki 导出 + JSON 备份） |
| 屏幕截图 5 | `store/4-selection.png` | 1280×800 PNG（划词多工具胶囊菜单条） |
| 小型宣传图块 | `store/promo-440x280.png` | 440×280 PNG（不区分语言，上传一张） |

---

## 二、隐私权规范

### 单一用途

下列各项按后台语言选用对应段落。

```text
墨译在本机浏览器中翻译网页文字，帮助用户对照阅读原文和译文。用户也可以翻译选中文字、输入内容和已有视频字幕，或朗读选中的文字。

InkTrans translates text in the browser so readers can compare the original and translated text. Users can also translate selections, text fields and existing video captions, or listen to selected text.
```

### 权限理由

`storage`

```text
在浏览器本地保存语言偏好、翻译引擎设置、网站规则、术语表和最近的翻译记录。

Stores language preferences, engine settings, site rules, glossary entries and recent translations in chrome.storage.local.
```

`offscreen`

```text
在后台文档中运行翻译和语音合成任务，使用工作线程加载本地模型并播放合成的语音。

Hosts translation and speech synthesis in an offscreen document, runs local models in workers and plays the resulting audio.
```

`contextMenus`

```text
在网页右键菜单中提供「开启/还原网页双语对照」「翻译选中文本」「打开网页翻译浮窗」「打开本地 PDF 双语阅读器」「打开设置中心」五个快捷入口。

Adds right-click context menu shortcuts to toggle bilingual page translation, translate selected text, toggle the floating panel, open the local bilingual PDF reader, and open the Settings Center.
```

可选本机回环主机权限 `http://127.0.0.1/*`、`http://localhost/*`、`http://[::1]/*`（`optional_host_permissions`，仅在用户启用本机回环模型服务时按需申请）

```text
仅当用户主动开启并连接自己电脑上运行的本地模型服务（如 Ollama / LM Studio / oMLX）时按需申请本机回环地址访问权限，默认不申请；代码中严格拒绝任何非本机回环地址。

Requested on demand only when the user explicitly enables and connects a local model server running on their own machine (such as Ollama, LM Studio, or oMLX). Not requested by default; non-loopback addresses are strictly blocked in code.
```

主机权限 `https://huggingface.co/*`、`https://*.hf.co/*`、`https://hf-mirror.com/*`、`https://*.hf-mirror.com/*`

```text
从用户选择的模型源及其文件分发域名下载翻译和朗读所需的模型、分词器、配置及语音文件，供浏览器本地缓存和使用。下载请求不包含待翻译文本。

Downloads models, tokenizers, configuration and voice files from the selected model host and its delivery domains for local caching and use. Download requests do not include text to translate.
```

网页内容脚本 `http://*/*`、`https://*/*`

```text
在用户访问的网页上提供划词工具、翻译浮窗、输入框翻译和字幕显示。根据用户操作或已保存的网站规则读取并翻译网页段落，在原文旁显示译文。

Provides selection tools, a floating panel, text field translation and captions across websites. Reads and translates page text in response to user actions or saved site preferences and displays translations alongside the original text.
```

播放器脚本 `https://www.youtube.com/*`、`https://m.youtube.com/*`

```text
在页面主环境中读取播放器已请求的字幕响应，提取字幕文字和时间信息以同步显示双语字幕。脚本不额外请求字幕。

Reads caption responses already requested by the player in the page’s main world. Caption text and timing are used to synchronize bilingual subtitles. The script does not issue additional caption requests.
```

### 远程代码

0.4.0 的脚本和 WebAssembly 运行时随包分发。后台远程代码项填写「否」。如需解释运行时和模型文件的区别，可使用以下说明。

```text
InkTrans bundles its JavaScript and WebAssembly runtime with the extension. The wasm-unsafe-eval directive allows the packaged WebAssembly modules to run locally. Optional downloads provide model weights, tokenizer data, configuration files and voice data. InkTrans does not fetch JavaScript or WebAssembly from the model hosts.
```

### 数据使用核对

| 项目 | 实际处理方式 |
| --- | --- |
| 网站内容 | 在本机处理网页段落、选区、输入文字和可读取的字幕。自动翻译也可由已保存的网站规则触发。 |
| 翻译历史 | 划词、输入框和浮窗翻译可保存原文与译文，最近记录去重后最多保留 200 条。整页翻译和字幕不写入此历史。用户可从浮窗清空历史。 |
| 本地配置 | 语言偏好、网站规则、术语表和模型设置保存在浏览器本地。下载的模型文件可在设置中删除。 |
| 朗读 | 可选本地英语语音模型，首次使用时从模型镜像下载约 88 MB。系统朗读仅使用本机离线音色，无本机音色时不朗读。 |
| 账号与统计 | 使用扩展无需登录。扩展不含广告或行为分析功能，赞赏为自愿操作。 |

按后台数据类型定义核对上述行为，尤其要区分本地翻译、保存历史与系统朗读。提交前确认隐私政策与实际处理方式一致，并逐项确认数据销售或转移、用途限制和信用评估相关声明。

**隐私政策网址**　`https://github.com/lqqk7/inktrans/blob/main/PRIVACY.md`

## 三、分发

沿用免费、公开、所有地区的分发计划。无应用内购买。经营者身份按开发者实际情况申报。

每次提审（含重新提交）时，**默认勾选「审核通过后自动发布」**，确认已勾选后再点击「提交审核」。仅在明确要求暂缓发布时取消勾选。

## 四、审核测试说明

### 英文完整版

```text
Use desktop Chrome 138 or later with the built-in translator available. No account, payment or optional WebGPU model is required. Chrome may prompt you to download a language pack. Allow the download to finish before testing.

1. Open https://example.com/ with the default target language set to Chinese. Use the InkTrans page translation control on the right edge or press Alt+Shift+T. Check that translated text appears next to the original. Toggle again to restore the page.
2. Select an English sentence and choose quick translation. A card should show the translation.
3. Open the floating panel with Alt+Shift+I. Translate a short sentence and open History (历史) to check the saved entry. Use Clear history (清空历史) to remove the records.
4. On an English webpage with a regular editable text area, enter 今天是星期几？ and press Alt+E or tap the space bar three times. With automatic target selection enabled, the text should change to English. Do not submit the form.
5. On a video with accessible English captions, enable captions and bilingual subtitles. Check that both languages appear during playback.
6. Click the extension icon in the Chrome toolbar to open Settings. Optional translation and voice models can be downloaded and managed there.
```

### 英文短版

```text
Use desktop Chrome 138+ with built-in translation available. Allow any requested language pack download. Open https://example.com/ with Chinese as the target. Press Alt+Shift+T to show bilingual text and again to restore the page. Select a sentence for quick translation. Press Alt+Shift+I to open the floating panel. The toolbar icon opens Settings. No login, payment or optional model is required.
```

## 五、发布记录与后续事项

| 事项 | 状态 | 核对内容 |
| --- | --- | --- |
| [GitHub v0.4.0](https://github.com/lqqk7/inktrans/releases/tag/v0.4.0) | 已发布 | 安装包 `release/inktrans-0.4.0.zip` |
| Chrome 商店首次提审 | 已拒审 | Yellow Argon，涉及简体中文和英文详细说明 |
| 再次提审 | 已通过 | 中英文商品页均可公开访问 |
| 商店公开发布 | 已上架 | [Chrome 应用商店](https://chromewebstore.google.com/detail/nfliboaeadadophfcmldafkhhefpninb) · 0.4.0 |
| 安装入口 | 已更新 | 中英文 README 已添加商店徽章和安装链接，[v0.4.0 发布说明](https://github.com/lqqk7/inktrans/releases/tag/v0.4.0) 已同步提供商店及手动安装方式 |
| [GitHub v0.4.3](https://github.com/lqqk7/inktrans/releases/tag/v0.4.3) | 已发布 | 安装包 `release/inktrans-0.4.3.zip` |
| [GitHub v0.5.0](https://github.com/lqqk7/inktrans/releases/tag/v0.5.0) | 已发布 | 安装包 `release/inktrans-0.5.0.zip`（新增本地双语 PDF 阅读器、本机回环模型服务、生词本 Anki 导出、字幕 SRT/MD 导出、模糊遮罩与风格语境、JSON 备份恢复与批量术语表） |
| Chrome 商店 0.5.0 | 已上架 | [中文商品页](https://chromewebstore.google.com/detail/nfliboaeadadophfcmldafkhhefpninb?hl=zh-CN)和[英文商品页](https://chromewebstore.google.com/detail/nfliboaeadadophfcmldafkhhefpninb?hl=en)均显示版本 0.5.0，更新日期为 2026 年 12 月 25 日 |
| [GitHub v0.5.1](https://github.com/lqqk7/inktrans/releases/tag/v0.5.1) | 已发布 | 安装包 `release/inktrans-0.5.1.zip`。本地模型异常时自动重载并重试一次，整页翻译显示加载进度和失败原因，支持重试或切换引擎继续翻译。 |
| Chrome 商店 0.5.1 | 待审核 | 2026 年 12 月 31 日使用与 GitHub Release 一致的 ZIP 提审，已勾选「审核通过后自动发布」。后台回执为「已将您的扩展程序提交送审」。 |
