# 墨译 InkTrans 0.4.0 · Chrome 应用商店发布材料

**已上架**　[从 Chrome 应用商店安装墨译](https://chromewebstore.google.com/detail/nfliboaeadadophfcmldafkhhefpninb)

扩展 ID 为 `nfliboaeadadophfcmldafkhhefpninb`。2026 年 12 月 14 日核验中英文公开页面，版本均为 0.4.0。

## 0.4.0 提审记录

首次审核因中英文商品说明列举多个网站名称被拒（Yellow Argon）。修订时移除了站点清单，改用实际使用场景介绍功能。后续更新时需分别预览两个语言版本，避免重复堆砌关键词。参见 [Chrome 应用商店违规排查指南](https://developer.chrome.com/docs/webstore/troubleshooting)。

## 一、商品详情

### 详细说明（简体中文）

```text
不传云端，本地直译。

墨译是一款免费开源的 Chrome 翻译扩展。读外文资料时，先用浏览器内置翻译通读整页，遇到一句难懂的话，选中它，换本地大模型再译一次。两种引擎都在你的电脑上运行，原文无需发给云端翻译服务。

【双引擎，按场景搭配】

默认使用 Chrome 内置翻译，无需安装额外软件或配置 API 密钥。首次使用某个语言组合时，浏览器可能需要下载语言包。

如果设备支持 WebGPU，还可以直接在浏览器里运行大模型。网页、划词、输入框、字幕和浮窗都能单独指定引擎。比如，整页阅读用内置翻译，划词和写回复用混元，读论文时把长段落放进浮窗交给 TranslateGemma。

【三档本地模型，按需下载】

• Qwen3 0.6B（约 543 MB）体积最小，适合内存有限的电脑和日常短句翻译。
• 混元 HY-MT1.5 1.8B（约 1.14 GB）适合中英互译。阅读技术文档时，可以把专业词汇和惯用译法加入术语表，供模型翻译时参考。
• TranslateGemma 4B（约 2.53 GB）适合多语种阅读和长段落精读，对设备内存要求较高。

以上为常用量化版本的下载大小。模型缓存后可离线翻译。不用时可以卸载模型来释放内存，下次启用无需重新下载。想腾出磁盘空间，也可以直接删除缓存。

【从阅读到写作，留在当前网页就能完成】

1. 网页双语对照
优先翻译眼前的段落，向下滚动时继续翻译新内容。译文可以放在原文上方或下方，也能同步翻译标签页标题。按住 Alt（Mac 上为 Option）悬停即可只翻一段。常读的网站可以设为始终翻译或从不翻译。

2. 划词翻译与朗读
选中文字，直接在旁边的工具条上快翻、换模型精翻、复制或朗读。下载 Kokoro-82M 英语语音模型后，可离线使用 10 种英美音色。也可调用系统语音，是否联网取决于所选音色。

3. 输入框原地翻译
在外语网页上用中文写好回复，按 Alt+E 或连按三次空格，墨译会根据网页语言把输入框里的文字替换为译文。检查后再自行发送，支持普通输入框和部分富文本编辑器。

4. 视频双语字幕
利用视频已有的字幕轨，对部分自动生成的零碎字幕合并断句，提前翻译即将播放的内容。可切换双语或仅显示译文，支持三档字号和全屏观看。

5. 浮窗翻译工作台
从网页右侧打开可拖动的浮窗，粘贴长段落、对照不同引擎的译文，或找回刚才翻过的句子。浮窗不挤占网页宽度。

【隐私与费用】

设置、术语表和翻译历史保存在本机浏览器中。划词、输入框和浮窗的翻译记录可随时清空。无需注册，无广告，无遥测，全部功能免费。设置页提供自愿赞赏入口。
```

### 详细说明（English）

```text
Read a whole page with Chrome’s built-in translator. When a sentence needs a closer look, select it and try a second translation with a local AI model. InkTrans runs both engines on your computer, without sending your text to a cloud translation service.

Choose an engine for each task

InkTrans is a free, open-source Chrome extension. Start with the built-in translator. No extra software or API key is needed. Chrome may download a language pack the first time you use a language pair.

On devices with WebGPU, you can also run translation models directly in the browser. Choose separate engines for webpages, selections, text fields, captions and the floating panel. For example, use built-in translation for entire pages, Hunyuan for selected sentences and replies, and TranslateGemma for longer passages in the panel.

Download only the models you need

• Qwen3 0.6B (about 543 MB) is the smallest option, useful for short passages and computers with limited memory.
• Hunyuan HY-MT1.5 1.8B (about 1.14 GB) is a good fit for Chinese and English. Add technical terms and your preferred translations to the glossary to guide the model.
• TranslateGemma 4B (about 2.53 GB) supports multilingual reading and longer passages on devices with more memory.

Sizes are approximate downloads for the listed models in a common quantized format. Once cached, models work offline. Unload a model to free memory without downloading it again next time, or delete its cache to reclaim disk space.

Five ways to translate without leaving the page

1. Read bilingual webpages
InkTrans translates visible paragraphs first and continues as you scroll. Place the translation above or below the original, translate tab titles and set sites to always or never translate. Hold Alt (Option on Mac) and hover to translate just one paragraph.

2. Select text and listen
Use the selection toolbar to get a quick translation, try a different model, copy text or hear it aloud. Download Kokoro-82M for offline English speech with 10 US and UK voices. System voices are also available and may require an internet connection.

3. Write in another language
Draft a reply in your own language. Press Alt+E or tap the space bar three times to translate it in place using the page language as the target. Review the result before sending. Works in standard text fields and supported rich text editors.

4. Follow video captions
InkTrans uses existing captions. On supported players, it joins fragmented automatic captions into sentences and translates upcoming lines ahead of playback. Show both languages or translations only, choose from three text sizes and watch in full screen.

5. Compare translations in a floating panel
Open the draggable panel from the right edge of the page. Paste a longer passage, compare results from different engines or look up a previous translation without resizing the page.

Privacy and pricing

Settings, glossary entries and translation history stay in your browser. Clear saved translations from selections, text fields and the floating panel at any time. No account, ads or telemetry. All features are free. Donations in Settings are optional.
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
| 屏幕截图 2 | `store/2-models.png` | 1280×800 PNG（宽屏设置中心 · 多模型与语音库） |
| 屏幕截图 3 | `store/3-scenes.png` | 1280×800 PNG（场景引擎编排与硬件预设） |
| 屏幕截图 4 | `store/4-selection.png` | 1280×800 PNG（划词多工具胶囊菜单条） |
| 屏幕截图 5 | `store/5-about.png` | 1280×800 PNG（关于与赞赏 / 零云端上传） |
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
| 朗读 | 可选本地英语语音模型。系统朗读调用浏览器语音接口，未强制限定离线音色。 |
| 账号与统计 | 使用扩展无需登录。扩展不含广告或行为分析功能，赞赏为自愿操作。 |

按后台数据类型定义核对上述行为，尤其要区分本地翻译、保存历史与系统朗读。提交前确认隐私政策与实际处理方式一致，并逐项确认数据销售或转移、用途限制和信用评估相关声明。

**隐私政策网址**　`https://github.com/lqqk7/inktrans/blob/main/PRIVACY.md`

## 三、分发

沿用免费、公开、所有地区的分发计划。无应用内购买。经营者身份按开发者实际情况申报。重新提交前核对后台现有选项，确认是否保留手动发布。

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
| 0.4.3 更新 | 待提审 | 缺陷与安全修复、界面中英双语；移除未使用的 `activeTab` 权限，工作台资源启用 `use_dynamic_url`；隐私说明补充 Kokoro 首次朗读下载与系统朗读仅用本机音色 |
