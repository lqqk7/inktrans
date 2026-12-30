import type { Messages } from '../shared/i18n.js';

/**
 * 工作台（workbench.html，独立页与浮窗 iframe）界面文案。
 * 键为点分命名；{name} 形式的占位符由 createTranslator 替换。
 */
export const WORKBENCH_MESSAGES = {
  // 页面与品牌
  'doc.title': { zh: '墨译 InkTrans · 翻译浮窗', en: 'InkTrans · Translator' },
  'brand.nameHtml': {
    zh: '墨译 <span class="brand-en">INKTRANS</span>',
    en: 'InkTrans',
  },

  // 顶栏
  'top.togglePage': { zh: '翻译本页', en: 'Translate page' },
  'top.restorePage': { zh: '还原原文', en: 'Show original' },
  'top.togglePageTitle': {
    zh: '翻译或还原当前网页 (Alt+Shift+T)',
    en: 'Translate or restore this page (Alt+Shift+T)',
  },
  'top.settings': { zh: '设置', en: 'Settings' },
  'top.settingsTitle': { zh: '打开设置与模型中心', en: 'Open settings and model center' },

  // 模型选择条
  'engine.label': { zh: '翻译模型', en: 'Model' },
  'engine.manage': { zh: '管理模型', en: 'Manage' },
  'engine.manageTitle': { zh: '管理多模型与本地语音', en: 'Manage models and local voices' },
  'engine.chrome': { zh: 'Chrome 原生', en: 'Chrome built-in' },
  'engine.chromeTag': { zh: '（极速 · 0 MB）', en: ' (fast · 0 MB)' },
  'engine.state.ready': { zh: '（已加载）', en: ' (loaded)' },
  'engine.state.error': { zh: '（模型异常）', en: ' (model error)' },
  'engine.state.loading': { zh: '（加载中）', en: ' (loading)' },
  'engine.state.downloading': { zh: '（下载中）', en: ' (downloading)' },
  'engine.state.cached': { zh: '（未加载）', en: ' (not loaded)' },
  'engine.state.missing': { zh: '（未下载）', en: ' (not downloaded)' },

  // 标签页
  'tab.translate': { zh: '译文工作台', en: 'Translate' },
  'tab.quick': { zh: '本页快捷', en: 'This page' },
  'tab.history': { zh: '历史', en: 'History' },

  // 翻译面板
  'lang.source': { zh: '源语言', en: 'Source language' },
  'lang.target': { zh: '目标语言', en: 'Target language' },
  'lang.swap': { zh: '交换语言', en: 'Swap languages' },
  'lang.auto': { zh: '自动检测', en: 'Detect language' },
  'input.placeholder': {
    zh: '粘贴或输入要翻译的文本（⌘/Ctrl + Enter 立即翻译）...',
    en: 'Paste or type text to translate (⌘/Ctrl + Enter to translate)...',
  },
  'input.charCount': { zh: '{n} 字', en: '{n} chars' },
  'input.clear': { zh: '清空', en: 'Clear' },
  'input.translate': { zh: '翻译', en: 'Translate' },
  'input.stop': { zh: '停止', en: 'Stop' },
  'output.waiting': { zh: '等待输入', en: 'Waiting for input' },
  'output.placeholder': { zh: '译文将在此显示', en: 'Translation will appear here' },
  'output.copy': { zh: '复制', en: 'Copy' },
  'output.copied': { zh: '已复制', en: 'Copied' },
  'output.translating': { zh: '正在翻译...', en: 'Translating...' },
  'output.inferring': { zh: '{engine} 本地推理中...', en: 'Running {engine} locally...' },
  'output.generating': { zh: '正在本地生成...', en: 'Generating locally...' },
  'output.failed': { zh: '翻译失败：{error}', en: 'Translation failed: {error}' },
  'output.errorMeta': { zh: '发生错误', en: 'Error' },
  'output.historyMeta': { zh: '历史记录', en: 'History' },
  'output.pageFailedMeta': { zh: '无法翻译当前页', en: 'Cannot translate this page' },
  'output.initFailed': { zh: '初始化失败：{error}', en: 'Failed to initialize: {error}' },
  'output.initFailedMeta': { zh: '初始化异常', en: 'Initialization error' },

  // 多模型对比
  'bench.title': { zh: '多模型实测对比', en: 'Model comparison' },
  'bench.desc': {
    zh: '同一段英文对比 Chrome 原生与已启用本地模型',
    en: 'Translate one English sample with Chrome built-in and your enabled local models',
  },
  'bench.run': { zh: '运行对比', en: 'Run comparison' },
  'bench.running': {
    zh: '正在依次测试 {n} 个已就绪引擎...',
    en: 'Testing {n} ready engines one by one...',
  },
  'bench.skipped': {
    zh: '已跳过未下载的模型：{models}（可在设置中心下载后再对比）',
    en: 'Skipped models not downloaded: {models} (download them in Settings to compare)',
  },
  'bench.listSep': { zh: '、', en: ', ' },
  'bench.failed': { zh: '失败', en: 'Failed' },

  // 本页快捷
  'quick.siteRule': { zh: '当前网站规则', en: 'Site rule' },
  'quick.unsupported': {
    zh: '当前页面不支持域名规则',
    en: 'Site rules are not available on this page',
  },
  'quick.domainLabel': { zh: '{host}（{policy}{rule}）', en: '{host} ({policy}{rule})' },
  'quick.policy.always': { zh: '始终自动翻译', en: 'always translate' },
  'quick.policy.never': { zh: '永不自动翻译', en: 'never translate' },
  'quick.policy.default': { zh: '默认手动', en: 'manual by default' },
  'quick.matchedRule': { zh: ' · 命中「{name}」规则', en: ' · matches "{name}" rule' },
  'quick.always': { zh: '始终自动翻译', en: 'Always translate' },
  'quick.never': { zh: '永不自动', en: 'Never translate' },
  'quick.reset': { zh: '恢复默认', en: 'Reset' },
  'quick.toggles': { zh: '快捷开关', en: 'Quick toggles' },
  'quick.bilingualStyle': { zh: '双语样式', en: 'Bilingual style' },
  'quick.style.subtle': { zh: '柔和墨韵（左竖线）', en: 'Subtle (left bar)' },
  'quick.style.underline': { zh: '虚线下划线', en: 'Dashed underline' },
  'quick.style.card': { zh: '纸感浅底卡片', en: 'Paper card' },
  'quick.style.replace': { zh: '译文优先', en: 'Translation only' },
  'quick.subtitle': { zh: '视频双语字幕', en: 'Bilingual video subtitles' },
  'quick.subtitleDesc': { zh: 'YouTube & 通用 HTML5 视频', en: 'YouTube & HTML5 video' },
  'quick.hover': { zh: '悬停单段快翻', en: 'Hover to translate' },
  'quick.hoverDesc': { zh: '悬停段落轻按 Option/Alt', en: 'Hover a paragraph and press Option/Alt' },
  'quick.selection': { zh: '划词多工具胶囊', en: 'Selection toolbar' },
  'quick.selectionDesc': {
    zh: '选中文本弹出快捷菜单条',
    en: 'Show a quick action bar when text is selected',
  },
  'quick.blur': { zh: '译文模糊遮罩', en: 'Blur translations' },
  'quick.blurDesc': { zh: '悬停或点击才清晰显示译文', en: 'Hover or click to reveal clearly' },
  'quick.subExportTitle': { zh: '本页视频字幕导出', en: 'Export page video subtitles' },
  'quick.subExportNone': { zh: '当前页未检测到已加载的视频字幕轨', en: 'No loaded video subtitle tracks on this page' },
  'quick.subExportReady': {
    zh: '已捕获 {total} 条字幕（已译 {done} 条）',
    en: 'Captured {total} cues ({done} translated)',
  },
  'quick.exportSrt': { zh: '导出 .srt', en: 'Export .srt' },
  'quick.exportMd': { zh: '导出 Markdown', en: 'Export Markdown' },
  'quick.openPdf': { zh: 'PDF 双语阅读器', en: 'PDF Bilingual Reader' },
  'quick.more': { zh: '更多配置与多模型管理', en: 'More settings and models' },
  'quick.moreDesc': {
    zh: '在宽屏设置中心管理 Qwen3 / 混元 / TranslateGemma 多模型并行启用、Kokoro 神经语音与分场景编排。',
    en: 'Use the full settings page to enable Qwen3 / Hunyuan / TranslateGemma side by side, manage Kokoro neural voices, and assign engines per scene.',
  },
  'quick.openModels': { zh: '模型与语音库', en: 'Models & voices' },
  'quick.openScenes': { zh: '场景引擎编排', en: 'Engines by scene' },

  // 历史
  'history.count': { zh: '共 {n} 条本地记录', en: 'Local records: {n}' },
  'history.clear': { zh: '清空历史', en: 'Clear history' },
  'history.empty': { zh: '暂无翻译记录', en: 'No translation history yet' },

  // 错误
  'error.requestFailed': { zh: '请求失败', en: 'Request failed' },
} satisfies Messages;

export type WorkbenchMessageKey = keyof typeof WORKBENCH_MESSAGES;
