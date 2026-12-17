import type { UILocale } from './types';

export type ResolvedLocale = 'zh' | 'en';

/** 一条界面文案的中英两版；{name} 形式的占位符由 format 替换。 */
export type Messages = Record<string, { zh: string; en: string }>;

function browserLanguage(): string {
  try {
    if (typeof chrome !== 'undefined' && chrome.i18n?.getUILanguage) {
      return chrome.i18n.getUILanguage();
    }
  } catch {
    // 扩展上下文失效时回退 navigator
  }
  return typeof navigator !== 'undefined' ? navigator.language : 'zh-CN';
}

/** auto 跟随浏览器界面语言：中文用 zh，其余一律 en。 */
export function resolveLocale(pref: UILocale | undefined, browserLang = browserLanguage()): ResolvedLocale {
  if (pref === 'zh' || pref === 'en') return pref;
  return /^zh\b/i.test(browserLang) ? 'zh' : 'en';
}

function format(text: string, params?: Record<string, string | number>): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

/**
 * 基于一份文案表创建翻译函数。locale 通过 getter 读取，设置变化后无需重建。
 * 缺失的键返回键名本身，便于测试发现。
 */
export function createTranslator<M extends Messages>(messages: M, getLocale: () => ResolvedLocale) {
  return (key: keyof M & string, params?: Record<string, string | number>): string => {
    const entry = messages[key];
    if (!entry) return key;
    return format(entry[getLocale()], params);
  };
}

/**
 * 按 data-i18n / data-i18n-title / data-i18n-placeholder / data-i18n-aria 属性
 * 刷新静态 HTML 中的文案。data-i18n 替换 textContent，data-i18n-html 替换 innerHTML（仅用于常量文案）。
 */
export function applyDomTranslations(
  root: ParentNode,
  t: (key: string) => string,
) {
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n!);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-html]').forEach((el) => {
    el.innerHTML = t(el.dataset.i18nHtml!);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
    el.title = t(el.dataset.i18nTitle!);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-placeholder]').forEach((el) => {
    (el as HTMLInputElement).placeholder = t(el.dataset.i18nPlaceholder!);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-aria]').forEach((el) => {
    el.setAttribute('aria-label', t(el.dataset.i18nAria!));
  });
}
