import { createTranslator, resolveLocale, type Messages, type ResolvedLocale } from '../shared/i18n.js';
import { languageDisplayName } from '../shared/languages.js';
import { getEngineDisplayName, normalizeEngineId } from '../shared/models.js';
import type { EngineId, UILocale } from '../shared/types.js';

/**
 * 注入网页的扩展界面（划词条、翻译卡片、悬浮条与浮窗外壳、输入框 toast、字幕按钮、整页翻译占位）文案。
 * 键为点分命名；{name} 形式的占位符由 createTranslator 替换。
 */
export const CONTENT_MESSAGES = {
  // 品牌
  'brand.name': { zh: '墨译', en: 'InkTrans' },

  // 通用
  'common.translateFailed': { zh: '翻译失败', en: 'Translation failed' },
  'common.translateFailedWith': { zh: '翻译失败：{error}', en: 'Translation failed: {error}' },
  'common.extensionUpdated': {
    zh: '扩展已更新，请刷新页面',
    en: 'Extension updated. Please reload the page.',
  },
  'common.extensionUpdatedRetry': {
    zh: '扩展已更新，请刷新页面后重试',
    en: 'Extension updated. Reload the page and try again.',
  },

  // 划词条
  'bar.fast': { zh: '墨译快速翻译', en: 'Quick translate' },
  'bar.translate': { zh: '翻译选中文本', en: 'Translate selection' },
  'bar.localModel': { zh: '本地模型精翻 (WebGPU)', en: 'Refine with local model (WebGPU)' },
  'bar.speak': { zh: '离线朗读选中文本', en: 'Read selection aloud (offline)' },
  'bar.copy': { zh: '复制选中文本', en: 'Copy selection' },
  'bar.more': { zh: '更多操作', en: 'More actions' },

  // 更多菜单
  'menu.chrome': { zh: '用 Chrome 原生快翻', en: 'Quick translate with Chrome' },
  'menu.localModel': { zh: '用本地模型精翻', en: 'Refine with local model' },
  'menu.togglePage': { zh: '翻译 / 还原当前网页', en: 'Translate / restore this page' },
  'menu.openPanel': { zh: '打开墨译翻译浮窗', en: 'Open InkTrans panel' },
  'menu.openPdf': { zh: '打开 PDF 双语阅读器', en: 'Open PDF bilingual reader' },
  'menu.openOptions': { zh: '打开设置与模型中心', en: 'Open settings and model center' },
  'menu.hideOnSite': { zh: '在此网站隐藏划词条', en: 'Hide selection bar on this site' },

  // 翻译卡片
  'card.close': { zh: '关闭 (Esc)', en: 'Close (Esc)' },
  'card.ready': { zh: '就绪', en: 'Ready' },
  'card.openSettings': { zh: '打开设置', en: 'Open settings' },
  'card.speak': { zh: '朗读', en: 'Read aloud' },
  'card.stopSpeak': { zh: '停止', en: 'Stop' },
  'card.retry': { zh: '重译', en: 'Retry' },
  'card.saveVocab': { zh: '收藏', en: 'Save' },
  'card.savedVocab': { zh: '已收藏', en: 'Saved' },
  'card.saveFailed': { zh: '收藏失败', en: 'Save failed' },
  'card.copy': { zh: '复制', en: 'Copy' },
  'card.copied': { zh: '已复制', en: 'Copied' },
  'card.error': { zh: '出错', en: 'Error' },
  'card.generating': { zh: '生成中...', en: 'Generating...' },
  'card.translating': { zh: '正在本地翻译...', en: 'Translating locally...' },
  'card.inferring': { zh: '{engine} 推理中', en: '{engine} running' },
  'card.chromeOnDevice': { zh: 'Chrome 端侧翻译', en: 'Chrome on-device' },
  'card.noLocalModel': {
    zh: '未启用本地模型，请在设置中下载',
    en: 'No local model enabled. Download one in Settings.',
  },
  'card.disconnected': {
    zh: '翻译连接已断开，请点击“重译”重试',
    en: 'Connection lost. Click “Retry” to try again.',
  },
  'card.cannotConnect': {
    zh: '无法连接翻译服务，请稍后重试',
    en: 'Cannot reach the translation service. Try again later.',
  },
  'speak.noLocalVoice': {
    zh: '无本地系统音色，未朗读',
    en: 'No local system voice available; nothing was read.',
  },

  // 悬浮条与浮窗外壳
  'dock.drag': { zh: '拖动调整位置', en: 'Drag to move' },
  'dock.translatePage': { zh: '墨译：双语对照翻译本页', en: 'InkTrans: translate this page bilingually' },
  'dock.restorePage': { zh: '墨译：还原当前网页原文', en: 'InkTrans: show the original page' },
  'dock.togglePanel': {
    zh: '打开 / 收起墨译浮窗 (Alt+Shift+I)',
    en: 'Open / close InkTrans panel (Alt+Shift+I)',
  },
  'win.translatePage': { zh: '翻译本页', en: 'Translate page' },
  'win.restorePage': { zh: '还原原文', en: 'Show original' },
  'win.settings': { zh: '打开设置与模型中心', en: 'Open settings and model center' },
  'win.close': { zh: '收起浮窗 (Esc)', en: 'Close panel (Esc)' },

  // 输入框翻译
  'input.translatingMatched': {
    zh: '墨译（匹配页面语言）→ {lang}...',
    en: 'InkTrans (matching page language) → {lang}...',
  },
  'input.translating': { zh: '墨译 → {lang}...', en: 'InkTrans → {lang}...' },
  'input.contentChanged': { zh: '内容已变化，已放弃替换', en: 'Text changed; replacement skipped.' },
  'input.doneMatched': {
    zh: '已按页面语言译为{lang} ({stats})',
    en: 'Translated to {lang} to match the page ({stats})',
  },
  'input.done': { zh: '已译为{lang} ({stats})', en: 'Translated to {lang} ({stats})' },

  // 整页翻译
  'page.loading': { zh: '墨译中...', en: 'Translating...' },
  'page.model.loading': { zh: '正在加载 {engine}…', en: 'Loading {engine}…' },
  'page.model.downloading': { zh: '正在下载 {engine}…', en: 'Downloading {engine}…' },
  'page.model.retrying': {
    zh: '正在重新加载 {engine} 并重试一次…',
    en: 'Reloading {engine} for one retry…',
  },
  'page.model.translating': { zh: '{engine} 正在翻译…', en: 'Translating with {engine}…' },
  'page.failure.load': { zh: '{engine} 加载失败', en: 'Failed to load {engine}' },
  'page.failure.inference': { zh: '{engine} 推理失败', en: '{engine} inference failed' },
  'page.failure.worker': { zh: '{engine} 运行进程异常', en: '{engine} worker failed' },
  'page.modelError': {
    zh: '{failure}（点击重试）：{error}',
    en: '{failure} (click to retry): {error}',
  },
  'page.modelRetried': {
    zh: '{failure}（已重试 1 次，点击重试）：{error}',
    en: '{failure} (retried once, click to retry): {error}',
  },
  'page.noResponse': {
    zh: '翻译服务未返回结果，请刷新页面后重试',
    en: 'No response from the translation service. Reload the page and try again.',
  },
  'page.noReason': {
    zh: '未收到具体原因，请在墨译设置中检查模型状态',
    en: 'No reason was provided. Check the model status in InkTrans settings.',
  },
  'page.errorRetry': {
    zh: '翻译失败（点击重试）：{error}',
    en: 'Translation failed (click to retry): {error}',
  },

  // 字幕
  'subtitle.toggle': { zh: '墨译：开启 / 关闭双语字幕', en: 'InkTrans: toggle bilingual subtitles' },
  'subtitle.badge': { zh: '墨', en: 'Ink' },
} satisfies Messages;

export type ContentMessageKey = keyof typeof CONTENT_MESSAGES;

let currentLocale: ResolvedLocale = resolveLocale('auto');

/** 当前内容脚本界面语言。 */
export function contentLocale(): ResolvedLocale {
  return currentLocale;
}

/** 按设置更新界面语言；返回是否发生变化。 */
export function setContentLocale(pref: UILocale | undefined): boolean {
  const next = resolveLocale(pref);
  if (next === currentLocale) return false;
  currentLocale = next;
  return true;
}

export const t = createTranslator(CONTENT_MESSAGES, () => currentLocale);

/** 当前界面语言下的语言名。 */
export function langName(code: string): string {
  return languageDisplayName(code, currentLocale);
}

/** 当前界面语言下的引擎短名；兼容旧版 'hy-mt' 标识。 */
export function engineName(engine: EngineId | string): string {
  return getEngineDisplayName(normalizeEngineId(engine), currentLocale);
}
