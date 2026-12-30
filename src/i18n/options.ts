import type { Messages } from '../shared/i18n.js';

/**
 * 设置页文案表。键按区域点分命名；{name} 为占位符。
 * 带 HTML 的条目（如 models.intro、domains.hint）只经 data-i18n-html 使用，内容为常量。
 */
export const OPTIONS_MESSAGES = {
  'page.title': { zh: '墨译 InkTrans · 设置与模型中心', en: 'InkTrans · Settings & Model Center' },
  'brand.tagline': { zh: '纯本地开源', en: 'Local & open source' },

  // 侧边栏导航
  'nav.models': { zh: '模型与语音库', en: 'Models & Voices' },
  'nav.scenes': { zh: '场景引擎编排', en: 'Engine by Scene' },
  'nav.webpage': { zh: '网页与排版', en: 'Pages & Layout' },
  'nav.interaction': { zh: '划词与输入框', en: 'Selection & Input' },
  'nav.subtitle': { zh: '视频双语字幕', en: 'Video Subtitles' },
  'nav.data': { zh: '数据与生词本', en: 'Data & Vocabulary' },
  'nav.about': { zh: '关于与赞赏', en: 'About & Support' },
  'sidebar.openPdf': { zh: '打开 PDF 双语阅读器', en: 'Open Bilingual PDF Reader' },

  // 侧边栏底部
  'sidebar.uiLang': { zh: '界面语言', en: 'Interface language' },
  'sidebar.uiLangAuto': { zh: '跟随浏览器', en: 'Follow browser' },
  'sidebar.gpuLabel': { zh: '本机 WebGPU 状态', en: 'WebGPU on this device' },
  'sidebar.residentNone': { zh: '常驻显存：0 个', en: 'Resident in VRAM: 0' },
  'sidebar.resident': { zh: '常驻显存：{count} / {max} 个', en: 'Resident in VRAM: {count} / {max}' },
  'sidebar.unloadAll': { zh: '全部释放', en: 'Release all' },
  'sidebar.privacy': {
    zh: '零云端文本上传 · 零统计上报 · MIT 开源',
    en: 'No cloud uploads · No analytics · MIT licensed',
  },
  'sidebar.webgpuAvailable': { zh: 'WebGPU 可用', en: 'WebGPU available' },
  'sidebar.noWebgpu': {
    zh: '未检测到 WebGPU（仅 Chrome 原生可用）',
    en: 'WebGPU not detected (Chrome built-in only)',
  },

  // 通用
  'common.detecting': { zh: '检测中...', en: 'Detecting...' },
  'common.cancel': { zh: '取消', en: 'Cancel' },
  'common.requestFailed': { zh: '请求失败', en: 'Request failed' },
  'common.processing': { zh: '处理中...', en: 'Processing...' },
  'common.listSep': { zh: '、', en: ', ' },
  'lang.auto': { zh: '自动检测', en: 'Auto-detect' },

  // 模型与语音库
  'models.title': { zh: '模型与语音库', en: 'Models & Voices' },
  'models.intro': {
    zh: '所有模型均在本机离线运行。已下载模型可独立选择<strong>启用</strong>（加载常驻显存）、<strong>卸载</strong>（保留磁盘缓存，暂时不用不占内存）或<strong>删除</strong>（彻底移除本地权重）。',
    en: 'All models run offline on this device. Each downloaded model can be <strong>enabled</strong> (kept resident in VRAM), <strong>unloaded</strong> (cache kept on disk, no memory used) or <strong>deleted</strong> (local weights removed entirely).',
  },
  'models.mirror': { zh: '权重下载源（通用）', en: 'Model download source' },
  'models.mirror.hf': { zh: 'Hugging Face（官方源）', en: 'Hugging Face (official)' },
  'models.mirror.hfMirror': { zh: 'HF Mirror（中国大陆加速）', en: 'HF Mirror (faster in mainland China)' },
  'models.dtype': { zh: 'WebGPU 量化精度', en: 'WebGPU quantization' },
  'models.dtype.auto': { zh: '自动（FP16 可用时优先 q4f16）', en: 'Auto (prefer q4f16 when FP16 is available)' },
  'models.dtype.q4f16': { zh: 'q4f16（体积更小、速度更快）', en: 'q4f16 (smaller and faster)' },
  'models.dtype.q4': { zh: 'q4（高兼容回退）', en: 'q4 (most compatible fallback)' },
  'models.maxResident': { zh: '显存同时常驻模型上限', en: 'Max models resident in VRAM' },
  'models.maxResident.1': {
    zh: '最多 1 个（8–16GB 推荐 · 切换自动释放旧显存）',
    en: 'Up to 1 (8–16 GB · switching frees the previous model)',
  },
  'models.maxResident.2': {
    zh: '最多 2 个（16–32GB 推荐 · 双模型 0 秒切换）',
    en: 'Up to 2 (16–32 GB · instant switching between two)',
  },
  'models.maxResident.3': {
    zh: '最多 3 个（32GB+ 顶配 · 三模型同时常驻）',
    en: 'Up to 3 (32 GB+ · all three stay resident)',
  },
  'models.autoUnload': { zh: '空闲自动释放显存', en: 'Free VRAM when idle' },
  'models.autoUnload.0': {
    zh: '不自动释放（启用即常驻 · 推荐）',
    en: 'Never (stay resident once enabled · recommended)',
  },
  'models.autoUnload.5': { zh: '5 分钟无调用后自动卸载', en: 'Unload after 5 idle minutes' },
  'models.autoUnload.15': { zh: '15 分钟无调用后自动卸载', en: 'Unload after 15 idle minutes' },
  'models.autoUnload.30': { zh: '30 分钟无调用后自动卸载', en: 'Unload after 30 idle minutes' },
  'models.autoRestore.title': {
    zh: 'Chrome 重启时自动重新加载已启用的模型',
    en: 'Reload enabled models when Chrome restarts',
  },
  'models.autoRestore.desc': {
    zh: '重新打开浏览器后自动将「已启用且本地已缓存」的翻译/语音模型拉回常驻显存，绝不自动联网下载未下载模型',
    en: 'When the browser starts, enabled translation and voice models that are already cached are loaded back into memory. Models that were never downloaded are never fetched automatically.',
  },
  'models.builtinGroup': {
    zh: '浏览器内置引擎（零下载 · 即装即用）',
    en: 'Built-in browser engine (no download, ready to use)',
  },
  'models.localGroup': {
    zh: '本地 WebGPU 开源翻译大模型（可同时启用多个 · 按需下载缓存）',
    en: 'Local WebGPU translation models (enable several at once · downloaded on demand)',
  },
  'models.loopbackGroup': {
    zh: '本机兼容模型服务（Ollama / LM Studio / oMLX · 仅限本机回环地址）',
    en: 'Local OpenAI-compatible server (Ollama / LM Studio / oMLX · loopback only)',
  },
  'localApi.title': { zh: '本机模型服务（OpenAI 兼容接口）', en: 'Local Model Server (OpenAI-compatible)' },
  'localApi.tag': { zh: '仅限本机 · 零云端', en: 'Loopback only · Zero cloud' },
  'localApi.desc': {
    zh: '直接连接你本机已在运行的 Ollama、LM Studio 或 oMLX，复用更大参数本地模型。为守住零云端上传底线，仅允许 http://127.0.0.1 / localhost / [::1] 回环地址，并通过 Chrome 按需权限授权。',
    en: 'Connect directly to Ollama, LM Studio, or oMLX running on this machine. Only loopback http://127.0.0.1 / localhost / [::1] addresses are permitted via Chrome optional host permissions.',
  },
  'localApi.enable': { zh: '启用本机模型服务（作为可选翻译引擎）', en: 'Enable local model server as a translation engine' },
  'localApi.baseUrl': { zh: '服务基础地址（仅回环）', en: 'Server base URL (loopback only)' },
  'localApi.model': { zh: '模型名称', en: 'Model name' },
  'localApi.modelPlaceholder': { zh: '例如 qwen3:8b 或点右侧探测列表', en: 'e.g. qwen3:8b or detect models' },
  'localApi.apiKey': { zh: '本地访问令牌（选填，留空不发）', en: 'Local token (optional)' },
  'localApi.detect': { zh: '授权并探测模型', en: 'Authorize & detect models' },
  'localApi.detecting': { zh: '正在连接本机服务...', en: 'Connecting to local server...' },
  'localApi.detected': { zh: '连接成功，发现 {count} 个本机模型', en: 'Connected — found {count} local models' },
  'localApi.detectedEmpty': { zh: '连接成功，但服务未返回模型列表，可手动填写模型名', en: 'Connected, but no models were listed; enter a model name manually' },
  'localApi.permDenied': { zh: '未授予本机回环访问权限，已取消连接', en: 'Loopback host permission was not granted' },
  'localApi.presetOllama': { zh: '填入 Ollama (:11434)', en: 'Ollama (:11434)' },
  'localApi.presetLmStudio': { zh: '填入 LM Studio (:1234)', en: 'LM Studio (:1234)' },
  'localApi.presetOmlx': { zh: '填入 oMLX (:8000)', en: 'oMLX (:8000)' },
  'models.ttsGroup': { zh: '本地神经语音合成（划词朗读 TTS）', en: 'Local neural speech (read-aloud TTS)' },

  // 规格表通用标签
  'spec.device': { zh: '推荐设备', en: 'Recommended device' },
  'spec.bestFor': { zh: '适合场景', en: 'Best for' },
  'spec.downloadSize': { zh: '下载体量', en: 'Download size' },

  // Chrome 原生卡片
  'chrome.name': { zh: 'Chrome 原生端侧翻译', en: 'Chrome built-in on-device translation' },
  'chrome.tag': { zh: '零下载 · 极速', en: 'No download · Instant' },
  'chrome.desc': {
    zh: '谷歌浏览器内置端侧神经机翻，毫秒级响应、不吃显卡；适合整页快速浏览与快语速字幕，对技术缩写与俚语偏直白。',
    en: "Chrome's built-in on-device neural translation. It responds in milliseconds without using the GPU, which suits skimming whole pages and fast subtitles, but it is fairly literal with tech abbreviations and slang.",
  },
  'chrome.spec.sizeK': { zh: '体量与占用', en: 'Size & footprint' },
  'chrome.spec.sizeV': { zh: '0 MB 扩展增重 · CPU 可跑', en: '0 MB added to the extension · runs on CPU' },
  'chrome.spec.speedK': { zh: '速度表现', en: 'Speed' },
  'chrome.spec.speedV': { zh: '极速（约 8–20 ms / 句）', en: 'Instant (~8–20 ms per sentence)' },
  'chrome.spec.deviceV': { zh: '任意桌面电脑（Chrome ≥ 138）', en: 'Any desktop computer (Chrome 138+)' },
  'chrome.spec.sceneV': {
    zh: '整页双语快刷、实时字幕、低配本主力',
    en: 'Fast bilingual pages, live subtitles, low-end machines',
  },
  'chrome.detailDetecting': { zh: '检测状态中...', en: 'Checking status...' },
  'chrome.warmup': { zh: '预热当前语言对语言包', en: 'Warm up current language pack' },
  'chrome.avail.available': { zh: '端侧就绪', en: 'Ready on device' },
  'chrome.avail.downloadable': { zh: '按需下载语言包', en: 'Language pack on demand' },
  'chrome.avail.downloading': { zh: '语言包下载中', en: 'Downloading language pack' },
  'chrome.avail.unavailable': { zh: '当前语对暂不可用', en: 'Language pair unavailable' },
  'chrome.avail.unsupported': { zh: '需 Chrome 138+', en: 'Requires Chrome 138+' },
  'chrome.detail': {
    zh: 'Translator API 可用 · LanguageDetector {detector} · 当前默认语对状态：{pair}',
    en: 'Translator API available · LanguageDetector {detector} · Default pair status: {pair}',
  },
  'chrome.detectorOk': { zh: '可用', en: 'available' },
  'chrome.detectorFallback': { zh: '降级启发式', en: 'heuristic fallback' },
  'chrome.unsupported': {
    zh: '当前浏览器未检测到 Translator API，请升级桌面版 Chrome 138+ 或直接使用下方本地模型。',
    en: 'Translator API not detected. Update to desktop Chrome 138+ or use one of the local models below.',
  },
  'chrome.warmingUp': {
    zh: '正在请求 Chrome 下载 / 预热语言包...',
    en: 'Asking Chrome to download and warm up the language pack...',
  },
  'chrome.warmupOk': {
    zh: '预热成功（{src} → {tgt}，耗时 {ms} ms，样例：{sample}）',
    en: 'Warm-up done ({src} → {tgt}, {ms} ms, sample: {sample})',
  },
  'chrome.warmupFailed': { zh: '预热失败：{error}', en: 'Warm-up failed: {error}' },

  // 本地模型卡片
  'model.tag.glossary': { zh: '支持术语表', en: 'Glossary support' },
  'model.spec.vram': { zh: '显存 / 统一内存占用', en: 'VRAM / unified memory' },
  'model.spec.device': { zh: '推荐设备配置', en: 'Recommended hardware' },
  'model.spec.speed': { zh: '实测 / 预期速度', en: 'Measured / expected speed' },
  'model.bestFor': { zh: '适合场景：', en: 'Best for:' },
  'model.pill.notDownloaded': { zh: '未下载', en: 'Not downloaded' },
  'model.pill.resident': { zh: '已启用 · 常驻显存', en: 'Enabled · Resident in VRAM' },
  'model.pill.downloading': { zh: '下载中 {progress}%', en: 'Downloading {progress}%' },
  'model.pill.loadingPct': { zh: '加载中 {progress}%', en: 'Loading {progress}%' },
  'model.pill.loading': { zh: '加载中...', en: 'Loading...' },
  'model.pill.error': { zh: '加载异常', en: 'Load error' },
  'model.pill.fault': { zh: '模型异常', en: 'Model error' },
  'model.pill.cachedPending': { zh: '已缓存 · 待常驻', en: 'Cached · Not yet resident' },
  'model.pill.unloaded': { zh: '已卸载 · 不占内存', en: 'Unloaded · No memory used' },
  'model.cache.resident': { zh: '常驻显存中', en: 'Resident in VRAM' },
  'model.cache.residentSize': { zh: '常驻显存中 · 本地缓存 {size}', en: 'Resident in VRAM · {size} cached locally' },
  'model.cache.downloaded': { zh: '已下载至本地 · 当前不占内存', en: 'Downloaded · Not using memory' },
  'model.cache.downloadedSize': {
    zh: '已下载至本地 ({size}) · 当前不占内存',
    en: 'Downloaded ({size}) · Not using memory',
  },
  'model.cache.none': { zh: '尚未下载权重文件', en: 'Weights not downloaded yet' },
  'model.btn.downloading': { zh: '下载中...', en: 'Downloading...' },
  'model.btn.loading': { zh: '加载中...', en: 'Loading...' },
  'model.btn.downloadEnable': { zh: '下载并启用 ({size})', en: 'Download & enable ({size})' },
  'model.btn.enabled': { zh: '已启用（常驻）', en: 'Enabled (resident)' },
  'model.btn.enable': { zh: '启用（常驻）', en: 'Enable (resident)' },
  'model.btn.unload': { zh: '卸载', en: 'Unload' },
  'model.btn.unloaded': { zh: '已卸载', en: 'Unloaded' },
  'model.btn.delete': { zh: '删除', en: 'Delete' },
  'model.btn.confirmDelete': { zh: '确认删除？', en: 'Confirm delete?' },

  // Kokoro 语音卡片
  'kokoro.name': { zh: 'Kokoro-82M 本地神经语音', en: 'Kokoro-82M local neural voice' },
  'kokoro.tag': { zh: '~88 MB · 广播级英文', en: '~88 MB · Broadcast-quality English' },
  'kokoro.repo': {
    zh: 'onnx-community/Kokoro-82M-v1.0-ONNX · 独立 Offscreen Worker + Web Audio 24kHz',
    en: 'onnx-community/Kokoro-82M-v1.0-ONNX · Dedicated offscreen worker + Web Audio 24 kHz',
  },
  'kokoro.desc': {
    zh: '完全在浏览器本地离线合成真人质感英文语音，支持 10 款美音/英音精选声线；中文、日文等其他语种自动回退本机高品质系统语音（优先 macOS Enhanced / Siri）。',
    en: 'Synthesizes natural-sounding English speech entirely offline in your browser, with 10 curated American and British voices. Chinese, Japanese and other languages fall back to high-quality system voices (macOS Enhanced / Siri preferred).',
  },
  'kokoro.spec.sizeV': { zh: '约 88 MB (q8) + 0.5 MB / 音色', en: '~88 MB (q8) + 0.5 MB per voice' },
  'kokoro.spec.runK': { zh: '运行方式', en: 'Runtime' },
  'kokoro.spec.runV': { zh: 'WASM 独立 Worker（零 NaN 破音）', en: 'WASM in a dedicated worker (no NaN glitches)' },
  'kokoro.spec.deviceV': {
    zh: '任意现代桌面浏览器（无需高端显卡）',
    en: 'Any modern desktop browser (no high-end GPU needed)',
  },
  'kokoro.spec.sceneV': {
    zh: '英文划词精听、生词跟读、段落播报',
    en: 'Listening to selected English, shadowing new words, reading paragraphs aloud',
  },
  'kokoro.preparing': { zh: '准备中...', en: 'Preparing...' },
  'kokoro.ttsEngine': { zh: '划词朗读引擎', en: 'Read-aloud engine' },
  'kokoro.ttsEngine.kokoro': {
    zh: 'Kokoro-82M 神经语音（英文优先，其余自动系统音）',
    en: 'Kokoro-82M neural voice (English; system voice for other languages)',
  },
  'kokoro.ttsEngine.system': { zh: '仅使用系统语音', en: 'System voice only' },
  'kokoro.voice': { zh: 'Kokoro 音色', en: 'Kokoro voice' },
  'kokoro.speed': { zh: '朗读语速', en: 'Speaking rate' },
  'kokoro.speed.slow': { zh: '0.8x（慢速精听）', en: '0.8x (slow, for close listening)' },
  'kokoro.speed.normal': { zh: '1.0x（自然正常）', en: '1.0x (natural)' },
  'kokoro.speed.brisk': { zh: '1.15x（轻快）', en: '1.15x (brisk)' },
  'kokoro.speed.fast': { zh: '1.3x（快速）', en: '1.3x (fast)' },
  'kokoro.cacheDetecting': { zh: '缓存状态：检测中...', en: 'Cache status: checking...' },
  'kokoro.enable': { zh: '下载并启用 (~88 MB)', en: 'Download & enable (~88 MB)' },
  'kokoro.preview': { zh: '试听当前音色', en: 'Preview voice' },
  'kokoro.stop': { zh: '停止播放', en: 'Stop' },
  'kokoro.pill.speaking': { zh: '朗读中...', en: 'Speaking...' },
  'kokoro.pill.resident': { zh: '已启用 · 常驻内存', en: 'Enabled · Resident in memory' },
  'kokoro.cache.resident': { zh: '常驻内存中', en: 'Resident in memory' },
  'kokoro.cache.residentSize': {
    zh: '常驻内存中 · 本地缓存 {size}',
    en: 'Resident in memory · {size} cached locally',
  },
  'kokoro.cache.none': {
    zh: '尚未下载语音模型（点「下载并启用」或「试听」自动拉取）',
    en: 'Voice model not downloaded yet (click “Download & enable” or “Preview voice” to fetch it)',
  },

  // 场景引擎编排
  'scenes.title': { zh: '场景引擎编排', en: 'Engine by Scene' },
  'scenes.intro': {
    zh: '不同场景对速度和质量的要求天差地别——按需混搭多个已启用模型，兼顾极速浏览与精翻语感。',
    en: 'Each task trades speed against quality differently. Mix your enabled models per scene to get both fast browsing and careful translation.',
  },
  'scenes.presetsTitle': { zh: '一键推荐组合（按你的电脑配置）', en: 'Recommended presets (by your hardware)' },
  'preset.light.name': { zh: '轻薄本零压力（8GB 内存）', en: 'Thin & light (8 GB RAM)' },
  'preset.light.desc': {
    zh: '整页与字幕走 Chrome 原生；划词、输入框与浮窗走 Qwen3 0.6B（仅 543 MB）。',
    en: 'Pages and subtitles use Chrome built-in; selection, input and the floating panel use Qwen3 0.6B (only 543 MB).',
  },
  'preset.balanced.name': { zh: '均衡主力 · 推荐（16GB+）', en: 'Balanced · Recommended (16 GB+)' },
  'preset.balanced.desc': {
    zh: '整页走 Chrome 原生（10ms 极速）；划词、输入框、字幕、浮窗全部走混元 1.8B 吃好语感。',
    en: 'Pages use Chrome built-in (~10 ms); selection, input, subtitles and the floating panel all use HY-MT 1.8B for more natural results.',
  },
  'preset.pro.name': { zh: '顶配双模常驻（24GB+ / M Pro）', en: 'High-end, two resident models (24 GB+ / M Pro)' },
  'preset.pro.desc': {
    zh: '整页 Chrome 原生；划词/输入框/字幕用混元 1.8B；浮窗长文精读用 TranslateGemma 4B，2 模型同时常驻显存。',
    en: 'Pages use Chrome built-in; selection, input and subtitles use HY-MT 1.8B; long texts in the floating panel use TranslateGemma 4B. Both models stay resident in VRAM.',
  },
  'scenes.routingTitle': { zh: '默认引擎与各场景独立指派', en: 'Default engine and per-scene assignment' },
  'scenes.routingHint': {
    zh: '可为任意场景直接指定具体模型；选择尚未启用的本地模型时会自动将其启用。',
    en: "Pick a specific model for any scene. Choosing a local model that isn't enabled yet enables it automatically.",
  },
  'scenes.global.title': { zh: '全局默认引擎', en: 'Global default engine' },
  'scenes.global.desc': {
    zh: '当下方场景选为「跟随全局默认」时使用的主力模型',
    en: 'Used by any scene below that is set to “Use global default”',
  },
  'scenes.page.title': { zh: '网页双语对照（整页翻译）', en: 'Bilingual web pages (full-page translation)' },
  'scenes.page.desc': {
    zh: '一次要翻几十段，推荐 Chrome 原生（毫秒级）或 Qwen3 0.6B',
    en: 'Dozens of paragraphs at once; Chrome built-in (milliseconds) or Qwen3 0.6B recommended',
  },
  'scenes.selection.title': { zh: '划词弹窗 & 鼠标悬停单段', en: 'Selection popup & hover paragraph' },
  'scenes.selection.desc': {
    zh: '精读重点句子与技术缩写，推荐混元 1.8B 或 TranslateGemma 4B',
    en: 'Close reading of key sentences and tech abbreviations; HY-MT 1.8B or TranslateGemma 4B recommended',
  },
  'scenes.input.title': { zh: '输入框原地翻译（X / GitHub 发帖）', en: 'In-place input translation (posting on X / GitHub)' },
  'scenes.input.desc': { zh: '对地道表达要求高，推荐混元 1.8B', en: 'Needs idiomatic phrasing; HY-MT 1.8B recommended' },
  'scenes.subtitle.title': { zh: '视频双语字幕（YouTube / HTML5）', en: 'Bilingual video subtitles (YouTube / HTML5)' },
  'scenes.subtitle.desc': {
    zh: '支持提前预翻队列：追直播用 Chrome 原生，看演讲/教程推荐混元 1.8B',
    en: 'Translates ahead of playback: Chrome built-in for live streams, HY-MT 1.8B for talks and tutorials',
  },
  'scenes.panel.title': { zh: '网页浮窗长文工作台', en: 'Floating panel for long texts' },
  'scenes.panel.desc': {
    zh: '粘贴大段论文、合同或外语文章精翻，顶配设备可直接上 TranslateGemma 4B',
    en: 'Paste papers, contracts or long articles for careful translation; high-end machines can use TranslateGemma 4B',
  },
  'scenes.inherit': { zh: '跟随全局默认 ({name})', en: 'Use global default ({name})' },
  'engine.chromeOption': { zh: '{name} · 0 MB 极速', en: '{name} · 0 MB, instant' },
  'engine.state.ready': { zh: '（已加载）', en: ' (loaded)' },
  'engine.state.error': { zh: '（模型异常）', en: ' (model error)' },
  'engine.state.loading': { zh: '（加载中）', en: ' (loading)' },
  'engine.state.downloading': { zh: '（下载中）', en: ' (downloading)' },
  'engine.state.notLoaded': { zh: '（未加载）', en: ' (not loaded)' },
  'engine.state.notDownloaded': { zh: '（未下载）', en: ' (not downloaded)' },

  // 网页与排版
  'webpage.title': { zh: '网页与排版', en: 'Pages & Layout' },
  'webpage.intro': {
    zh: '控制双语对照样式、原译文顺序、悬停单段快翻以及按域名的自动化规则。',
    en: 'Control the bilingual style, the order of original and translation, hover-to-translate, and per-site automation rules.',
  },
  'webpage.langTitle': { zh: '默认翻译语言与双语排版', en: 'Default languages and bilingual layout' },
  'webpage.sourceLang': { zh: '默认源语言', en: 'Default source language' },
  'webpage.targetLang': { zh: '默认目标语言', en: 'Default target language' },
  'webpage.style': { zh: '双语对照样式', en: 'Bilingual style' },
  'webpage.style.subtle': { zh: '柔和墨韵（左竖线弱化）', en: 'Subtle ink (soft left rule)' },
  'webpage.style.underline': { zh: '虚线下划线', en: 'Dashed underline' },
  'webpage.style.card': { zh: '纸感浅底卡片', en: 'Paper card' },
  'webpage.style.replace': { zh: '译文优先（悬停看原文）', en: 'Translation first (hover for original)' },
  'webpage.position': { zh: '译文显示位置', en: 'Translation position' },
  'webpage.position.after': { zh: '译文在原文下方（默认）', en: 'Below the original (default)' },
  'webpage.position.before': { zh: '译文在原文上方', en: 'Above the original' },
  'webpage.titleSync.title': { zh: '同步翻译网页标签页标题', en: 'Translate the tab title' },
  'webpage.titleSync.desc': {
    zh: '开启整页翻译时同步更新 <title>，还原时无损恢复',
    en: 'Updates <title> during full-page translation and restores it exactly when you revert',
  },
  'webpage.continue.title': { zh: '站内跳转自动续翻', en: 'Keep translating within a site' },
  'webpage.continue.desc': {
    zh: '手动开启某站翻译后，同一域名内点击文章链接自动保持双语',
    en: 'After you translate a page manually, pages you open on the same site stay bilingual',
  },
  'webpage.dock.title': { zh: '显示网页右侧悬浮小签', en: 'Show the side tab on web pages' },
  'webpage.dock.desc': {
    zh: '贴右边缘的极简双按钮（一键翻译本页 + 展开轻量翻译浮窗）',
    en: 'Two small buttons on the right edge: translate this page, or open the floating panel',
  },
  'webpage.hover.title': { zh: '鼠标悬停单段翻译', en: 'Hover to translate a paragraph' },
  'webpage.hover.desc': {
    zh: '指针停在任意段落上轻按修饰键，只翻该段（再按还原）',
    en: 'Hover over a paragraph and tap the modifier key to translate just that paragraph (tap again to revert)',
  },
  'webpage.hoverKey': { zh: '悬停触发修饰键', en: 'Hover modifier key' },
  'webpage.hoverKey.alt': { zh: 'Option / Alt（推荐）', en: 'Option / Alt (recommended)' },
  'domains.title': { zh: '网站自动翻译与排除规则', en: 'Auto-translate and exclusion rules by site' },
  'domains.hint': {
    zh: '优先级：永不自动翻译 &gt; 始终自动翻译 &gt; 默认手动。每行一个域名（如 <code>news.ycombinator.com</code>、<code>x.com</code>），规则同时覆盖其子域；<code>*.example.com</code> 仅匹配子域。',
    en: 'Priority: Never translate &gt; Always translate &gt; Manual (default). One domain per line (e.g. <code>news.ycombinator.com</code>, <code>x.com</code>). Rules also cover subdomains; <code>*.example.com</code> matches subdomains only.',
  },
  'domains.always': { zh: '始终自动翻译的域名', en: 'Always translate these sites' },
  'domains.never': { zh: '永不自动翻译的域名', en: 'Never translate these sites' },
  'domains.save': { zh: '保存域名规则', en: 'Save site rules' },
  'domains.saveFailed': { zh: '保存失败：{error}', en: 'Save failed: {error}' },
  'domains.savedWithInvalid': {
    zh: '已保存；以下内容无法识别为域名，未保存：{list}',
    en: 'Saved. These lines are not valid domains and were skipped: {list}',
  },
  'domains.saved': { zh: '已保存', en: 'Saved' },
  'domains.noChanges': { zh: '没有未保存的修改', en: 'No unsaved changes' },

  // 划词与输入框
  'interaction.title': { zh: '划词与输入框', en: 'Selection & Input' },
  'interaction.intro': {
    zh: '配置横向划词多工具胶囊菜单、输入框语言自动识别和触发方式。',
    en: 'Configure the selection toolbar, automatic language matching in text boxes, and how input translation is triggered.',
  },
  'selection.cardTitle': { zh: '划词翻译胶囊', en: 'Selection toolbar' },
  'selection.enable.title': { zh: '启用划词多工具胶囊菜单', en: 'Enable the selection toolbar' },
  'selection.enable.desc': {
    zh: '选中文本后弹出轻量胶囊（快翻 / 本地模型精翻 / Kokoro 朗读 / 复制 / 更多）',
    en: 'Shows a compact toolbar when you select text (quick translate / local model / Kokoro read-aloud / copy / more)',
  },
  'selection.disabledDomains': { zh: '隐藏划词胶囊的域名（每行一个）', en: 'Hide the toolbar on these sites (one per line)' },
  'selection.saveDomains': { zh: '保存划词排除域名', en: 'Save excluded sites' },
  'input.cardTitle': {
    zh: '输入框原地翻译（适配 X / GitHub 等富文本编辑器）',
    en: 'In-place input translation (works with rich editors such as X and GitHub)',
  },
  'input.enable.title': { zh: '启用输入框翻译（快捷键 Alt+E）', en: 'Enable input translation (shortcut Alt+E)' },
  'input.enable.desc': {
    zh: '在网页输入框或评论区写母语一键转外语',
    en: 'Write in your own language in any text box or comment field and convert it in one step',
  },
  'input.autoLang.title': { zh: '自动匹配当前网页语言', en: "Match the page's language" },
  'input.autoLang.desc': {
    zh: '在日文站敲中文自动译为日文、英文站自动译为英文；同语种时走兜底语言',
    en: 'Text typed on a Japanese site becomes Japanese, on an English site English; if it is already in the page language, the fallback language is used',
  },
  'input.tripleSpace.title': { zh: '连按三次空格触发', en: 'Trigger with triple space' },
  'input.tripleSpace.desc': {
    zh: '输入完成后末尾快速连敲 3 下空格原地替换译文',
    en: 'Press space three times quickly at the end of your text to replace it with the translation',
  },
  'input.fallbackLang': { zh: '输入框兜底目标语言', en: 'Fallback target language' },

  // 视频字幕
  'subtitle.title': { zh: '视频双语字幕', en: 'Video Subtitles' },
  'subtitle.intro': {
    zh: 'YouTube 自动拦截字幕轨并合并 ASR 碎词提前预翻；通用网页 HTML5 <video> 自动接管 WebVTT 字幕轨并支持全屏。',
    en: 'On YouTube, caption tracks are picked up automatically and fragmented auto-captions are merged and translated ahead of time. On other sites, WebVTT tracks on HTML5 <video> are handled automatically, including in full screen.',
  },
  'subtitle.enable.title': { zh: '启用视频双语字幕', en: 'Enable bilingual video subtitles' },
  'subtitle.enable.desc': {
    zh: '在 YouTube 播放器右下角提供「墨」快捷开关，并在 HTML5 视频上自动显示双语字幕',
    en: 'Adds the “墨” toggle to the bottom-right of the YouTube player and shows bilingual subtitles on HTML5 videos automatically',
  },
  'subtitle.mode': { zh: '字幕显示模式', en: 'Display mode' },
  'subtitle.mode.bilingual': { zh: '双语对照（译文在上 + 原文在下）', en: 'Bilingual (translation above, original below)' },
  'subtitle.mode.targetOnly': { zh: '仅显示译文', en: 'Translation only' },
  'subtitle.size': { zh: '字幕字号', en: 'Font size' },
  'subtitle.size.sm': { zh: '紧凑（小）', en: 'Compact (small)' },
  'subtitle.size.md': { zh: '适中（默认）', en: 'Medium (default)' },
  'subtitle.size.lg': { zh: '醒目（大）', en: 'Large' },

  // 术语表与历史
  'data.title': { zh: '数据、生词本与备份', en: 'Data, Vocabulary & Backup' },
  'data.intro': {
    zh: '术语表在混元 1.8B 与 Qwen3 0.6B 翻译时自动按命中词条注入；全部记录仅保存在浏览器本地。',
    en: 'Matching glossary terms are applied automatically when translating with HY-MT 1.8B or Qwen3 0.6B. Everything is stored only in this browser.',
  },
  'glossary.title': { zh: '自定义术语表', en: 'Custom glossary' },
  'glossary.srcPlaceholder': { zh: '原文术语（如 race condition）', en: 'Source term (e.g. race condition)' },
  'glossary.tgtPlaceholder': { zh: '指定译文（如 竞态条件）', en: 'Preferred translation' },
  'glossary.add': { zh: '添加词条', en: 'Add term' },
  'glossary.delete': { zh: '删除', en: 'Delete' },
  'glossary.edit': { zh: '编辑', en: 'Edit' },
  'glossary.save': { zh: '保存', en: 'Save' },
  'glossary.cancel': { zh: '取消', en: 'Cancel' },
  'glossary.fieldsRequired': { zh: '原文和译文都不能为空。', en: 'Both the source term and the translation are required.' },
  'glossary.failed': { zh: '术语表保存失败：{error}', en: 'Could not save the glossary: {error}' },
  'glossary.empty': { zh: '暂无术语词条。', en: 'No glossary terms yet.' },
  'glossary.batchToggle': { zh: '批量导入', en: 'Batch import' },
  'glossary.exportCsv': { zh: '导出 CSV', en: 'Export CSV' },
  'glossary.batchPlaceholder': {
    zh: '每行一条，支持 原文=译文、原文 -> 译文、CSV 或制表符分隔，例如：\nrace condition = 竞态条件\nWebGPU -> WebGPU 图形计算',
    en: 'One term per line (source=target, source -> target, CSV or TSV), e.g.:\nrace condition = race condition\nWebGPU -> WebGPU compute',
  },
  'glossary.batchApply': { zh: '解析并合并导入', en: 'Import & merge' },
  'glossary.batchImported': { zh: '已导入 {count} 条术语。', en: 'Imported {count} terms.' },
  'glossary.batchEmpty': { zh: '未识别到有效词条，请检查分隔符。', en: 'No valid entries recognized.' },

  // 译文遮罩与翻译风格
  'webpage.blur.title': { zh: '译文模糊遮罩（学外语模式）', en: 'Blur translations (language learning mode)' },
  'webpage.blur.desc': {
    zh: '双语对照时译文默认轻度模糊，鼠标悬停或点击后清晰显示，强迫先读原文',
    en: 'Blurs translated text by default; hover or click to reveal clearly so you read the original first',
  },
  'webpage.styleHint': { zh: '本地模型翻译风格', en: 'Local LLM translation style' },
  'webpage.styleHint.general': { zh: '通用自然（默认）', en: 'General & natural (default)' },
  'webpage.styleHint.tech': { zh: '技术文档（保留代码与术语缩写）', en: 'Technical docs (preserve identifiers & acronyms)' },
  'webpage.styleHint.academic': { zh: '学术论文（严谨规范）', en: 'Academic papers (formal & precise)' },
  'webpage.styleHint.social': { zh: '社媒口语（自然地道不生硬）', en: 'Social & conversational (idiomatic)' },
  'webpage.context.title': { zh: '附带网页 / 文档标题作为轻量语境', en: 'Include page / document title as context' },
  'webpage.context.desc': {
    zh: '调用本地大模型或本机服务时自动附带页面标题，提升专业词汇消歧准确度',
    en: 'Passes the page or PDF title to local LLMs to disambiguate domain terms',
  },

  // 生词本
  'vocab.title': { zh: '本地生词本（支持 Anki 导出）', en: 'Local Vocabulary (Anki export)' },
  'vocab.countEmpty': { zh: '共 0 个生词', en: 'No saved words' },
  'vocab.count': { zh: '共 {count} 个生词', en: 'Saved words: {count}' },
  'vocab.searchPlaceholder': { zh: '搜索单词、译文或例句...', en: 'Search words, translations, or context...' },
  'vocab.exportAnki': { zh: '导出 Anki (.tsv)', en: 'Export Anki (.tsv)' },
  'vocab.clear': { zh: '清空生词本', en: 'Clear all' },
  'vocab.speak': { zh: '朗读', en: 'Speak' },
  'vocab.empty': {
    zh: '暂无生词。划词翻译或阅读 PDF 时点击「收藏」即可自动记录单词、译文与原句出处。',
    en: 'No words saved yet. Click “Save” in the selection card or PDF reader to collect words with context.',
  },

  // 备份与恢复
  'backup.title': { zh: '配置与数据备份 / 恢复', en: 'Backup & Restore' },
  'backup.desc': {
    zh: '导出单个 JSON 文件，包含所有设置、分场景模型配置、域名规则、术语表、生词本与历史记录；适合换电脑或从手动解压版迁移到商店版。',
    en: 'Exports a single JSON file with all settings, per-scene routing, domain rules, glossary, vocabulary, and history for migrating across devices or installs.',
  },
  'backup.export': { zh: '导出 JSON 备份', en: 'Export JSON backup' },
  'backup.importMerge': { zh: '导入并合并词表', en: 'Import (merge lists)' },
  'backup.importReplace': { zh: '导入并覆盖恢复', en: 'Import (replace all)' },
  'backup.done': {
    zh: '已恢复备份：术语 {gloss} 条、生词 {vocab} 条。',
    en: 'Backup restored: {gloss} glossary terms, {vocab} vocabulary items.',
  },
  'backup.failed': { zh: '导入失败：{error}', en: 'Import failed: {error}' },

  'history.title': { zh: '本地翻译历史', en: 'Local translation history' },
  'history.countEmpty': { zh: '共 0 条记录', en: 'No records' },
  'history.count': { zh: '共 {count} 条本地记录', en: 'Local records: {count}' },
  'history.clear': { zh: '清空全部历史', en: 'Clear all history' },
  'history.empty': { zh: '暂无翻译历史。', en: 'No translation history yet.' },

  // 关于
  'about.title': { zh: '关于与赞赏', en: 'About & Support' },
  'about.intro': {
    zh: '墨译（InkTrans）是一款免费、开源、100% 本地离线运行的浏览器翻译扩展。',
    en: 'InkTrans is a free, open-source browser translation extension that runs 100% locally and offline.',
  },
  'about.promiseTitle': { zh: '数据与开源承诺', en: 'Data and open-source commitment' },
  'about.promise': {
    zh: '所有网页、划词、输入框与视频字幕翻译均在本机浏览器内完成，零云端文本上传、零账号登录、零广告、零行为统计。代码基于 MIT 协议开源，全部功能永久免费使用。',
    en: 'All page, selection, input and subtitle translation happens in your browser on this device. No text is uploaded to the cloud, and there are no accounts, ads or usage analytics. The code is MIT-licensed and every feature is free, forever.',
  },
  'about.rewardTitle': {
    zh: '赞赏（工具永久免费使用，赞赏随缘）',
    en: 'Tip the author (InkTrans stays free; tips are optional)',
  },
  'about.rewardSub': { zh: '赏口猫粮，随缘就好', en: 'A little cat food is always welcome' },
  'about.rewardAlt': { zh: '作者的赞赏码，用手机扫码', en: "Author's tip QR code; scan it with your phone" },
  'about.feedbackTitle': { zh: '反馈与建议', en: 'Feedback & suggestions' },
  'about.feedbackText': {
    zh: '用着有问题，或者想要什么功能，可以发邮件给我或提交 Issue：',
    en: 'Found a problem or want a feature? Email me or open an issue:',
  },
  'about.openSourceTitle': { zh: '开源', en: 'Open source' },
  'about.openSourceText': {
    zh: '代码全部公开（MIT 许可证），怎么翻译、存了什么、有没有联网，都能自己查。用着顺手，欢迎点个 Star。',
    en: 'All code is public under the MIT license, so you can check how translation works, what is stored and whether anything goes online. If you find it useful, a Star is appreciated.',
  },
  'about.privacy': { zh: '隐私政策', en: 'Privacy policy' },
} satisfies Messages;

export type OptionsMessageKey = keyof typeof OPTIONS_MESSAGES;
