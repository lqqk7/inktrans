import { localizeRuntimeText } from '../i18n/runtime.js';
import { contentLocale, engineName, langName, t } from '../i18n/content.js';
import {
  heuristicDetectLanguage,
  LANGUAGES,
  shouldSkipTranslation,
} from '../shared/languages.js';
import type { StreamPortClientMessage, StreamPortServerMessage } from '../shared/messages.js';
import {
  isLocalModelId,
  LOCAL_TRANSLATION_MODELS,
} from '../shared/models.js';
import {
  domainMatchesPattern,
  normalizeDomain,
  resolveEngineForScene,
} from '../shared/rules.js';
import type { EngineId, InkTransSettings, LocalTranslationModelId } from '../shared/types.js';

const HOST_ID = 'inktrans-shadow-host';

const TTS_LANG_MAP: Record<string, string> = {
  zh: 'zh-CN',
  'zh-Hant': 'zh-TW',
  en: 'en-US',
  ja: 'ja-JP',
  ko: 'ko-KR',
  fr: 'fr-FR',
  de: 'de-DE',
  es: 'es-ES',
  pt: 'pt-BR',
  ru: 'ru-RU',
  it: 'it-IT',
  ar: 'ar-SA',
};

export interface SelectionPopupCallbacks {
  onTogglePageTranslate: () => void;
  onOpenFloatingPanel: () => void;
}

export class SelectionPopup {
  private settings: InkTransSettings;
  private callbacks: SelectionPopupCallbacks;
  private host: HTMLElement | null = null;
  private shadow: ShadowRoot | null = null;
  private bar: HTMLDivElement | null = null;
  private moreMenu: HTMLDivElement | null = null;
  private card: HTMLDivElement | null = null;
  private port: chrome.runtime.Port | null = null;

  private selectedText = '';
  private selectedContext = '';
  private lastTranslatedText = '';
  private lastDetectedSourceLang = 'auto';
  private activeRequestId: string | null = null;
  private currentEngine: EngineId;
  private currentTargetLang: string;
  private anchorRect = { left: 0, top: 0, bottom: 0, width: 0 };
  private isSpeaking = false;
  // 朗读令牌：停止或开始新朗读时递增，迟到的回调据此作废
  private speakToken = 0;
  private hintEl: HTMLDivElement | null = null;
  private hintTimer: ReturnType<typeof setTimeout> | null = null;
  private hintRender: (() => string) | null = null;
  private appliedLocale = contentLocale();
  // 卡片底栏与正文状态文案的渲染函数，界面语言变化时重新执行；正文为译文时为 null
  private metaRender: (() => string) | null = null;
  private bodyRender: (() => string) | null = null;

  constructor(settings: InkTransSettings, callbacks: SelectionPopupCallbacks) {
    this.settings = settings;
    this.callbacks = callbacks;
    this.currentEngine = resolveEngineForScene(settings, 'selection');
    this.currentTargetLang = settings.targetLang;
    this.bindGlobalListeners();
  }

  public updateSettings(next: InkTransSettings) {
    this.settings = next;
    this.currentEngine = resolveEngineForScene(next, 'selection');
    this.currentTargetLang = next.targetLang;
    if (!this.isSelectionEnabledHere()) {
      this.hideAll();
    }
    if (this.appliedLocale !== contentLocale()) this.applyLocale();
  }

  // 界面语言变化时逐项刷新已构建界面的文案，不中断进行中的翻译与朗读
  private applyLocale() {
    this.appliedLocale = contentLocale();
    // 短暂提示显示期间也按新语言重绘
    if (this.hintRender && this.hintEl?.style.display === 'block') {
      this.hintEl.textContent = this.hintRender();
    }
    if (!this.bar || !this.moreMenu || !this.card) return;
    const setTitle = (root: ParentNode, selector: string, text: string) => {
      const el = root.querySelector<HTMLElement>(selector);
      if (el) el.title = text;
    };
    const setText = (root: ParentNode, selector: string, text: string) => {
      const el = root.querySelector<HTMLElement>(selector);
      if (el) el.textContent = text;
    };
    setTitle(this.bar, '.btn-translate-fast', t('bar.fast'));
    this.bar.querySelector<HTMLImageElement>('.btn-translate-fast img')?.setAttribute('alt', t('brand.name'));
    setTitle(this.bar, '.btn-translate-main', t('bar.translate'));
    setTitle(this.bar, '.btn-translate-hymt', t('bar.localModel'));
    setTitle(this.bar, '.btn-speak', t('bar.speak'));
    setTitle(this.bar, '.btn-copy-src', t('bar.copy'));
    setTitle(this.bar, '.btn-more', t('bar.more'));

    setText(this.moreMenu, '.item-chrome', t('menu.chrome'));
    setText(this.moreMenu, '.item-hymt', t('menu.localModel'));
    setText(this.moreMenu, '.item-page', t('menu.togglePage'));
    setText(this.moreMenu, '.item-panel', t('menu.openPanel'));
    setText(this.moreMenu, '.item-open-pdf', t('menu.openPdf'));
    setText(this.moreMenu, '.item-options', t('menu.openOptions'));
    setText(this.moreMenu, '.item-disable-site', t('menu.hideOnSite'));

    const brand = this.card.querySelector<HTMLElement>('.brand-tag');
    if (brand?.lastChild) brand.lastChild.textContent = t('brand.name');
    brand?.querySelector('img')?.setAttribute('alt', t('brand.name'));
    setTitle(this.card, '.close-btn', t('card.close'));
    setText(this.card, '.btn-open-settings', t('card.openSettings'));
    setText(this.card, '.btn-save-vocab', t('card.saveVocab'));
    setText(this.card, '.btn-retry', t('card.retry'));
    setText(this.card, '.btn-copy', t('card.copy'));
    this.card.querySelectorAll<HTMLOptionElement>('.sel-engine option').forEach((opt) => {
      opt.textContent = engineName(opt.value);
    });
    this.card.querySelectorAll<HTMLOptionElement>('.sel-lang option').forEach((opt) => {
      opt.textContent = langName(opt.value);
    });
    this.setSpeakingUi(this.isSpeaking);
    const meta = this.card.querySelector('.meta');
    if (meta && this.metaRender) meta.textContent = this.metaRender();
    const body = this.card.querySelector('.result-body');
    if (body && this.bodyRender) body.textContent = this.bodyRender();
  }

  private setMeta(render: () => string) {
    this.metaRender = render;
    const meta = this.card?.querySelector('.meta');
    if (meta) meta.textContent = render();
  }

  private setBodyStatus(render: () => string, isError: boolean) {
    this.bodyRender = render;
    const body = this.card?.querySelector('.result-body');
    if (!body) return;
    body.classList.toggle('error', isError);
    body.textContent = render();
  }

  private setBodyResult(text: string) {
    this.bodyRender = null;
    const body = this.card?.querySelector('.result-body');
    if (!body) return;
    body.classList.remove('error');
    body.textContent = text;
  }

  // 扩展更新/重载后旧内容脚本的 chrome.runtime 失效
  private isContextValid(): boolean {
    try {
      return Boolean(chrome.runtime?.id);
    } catch {
      return false;
    }
  }

  // 同步异常（如 Extension context invalidated）统一转为 rejected Promise
  private sendRuntimeMessage<R = unknown>(message: unknown): Promise<R> {
    try {
      return chrome.runtime.sendMessage(message) as Promise<R>;
    } catch (err) {
      return Promise.reject(err);
    }
  }

  private isSelectionEnabledHere(): boolean {
    if (!this.settings.selectionPopupEnabled) return false;
    const disabled = this.settings.selectionDisabledDomains ?? [];
    if (disabled.some((d) => domainMatchesPattern(location.hostname, d))) {
      return false;
    }
    return true;
  }

  public translateTextAtSelection(text: string, engineOverride?: EngineId) {
    const cleaned = text.trim();
    if (!cleaned) return;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      this.anchorRect = {
        left: rect.left + window.scrollX,
        top: rect.top + window.scrollY,
        bottom: rect.bottom + window.scrollY,
        width: rect.width,
      };
    } else {
      this.anchorRect = {
        left: window.scrollX + window.innerWidth / 2 - 160,
        top: window.scrollY + 100,
        bottom: window.scrollY + 120,
        width: 120,
      };
    }
    this.selectedText = cleaned;
    if (engineOverride) {
      this.currentEngine = engineOverride;
    }
    this.openCardAndTranslate();
  }

  private ensureShadowHost() {
    if (this.host && this.shadow) return;

    this.host = document.createElement('div');
    this.host.id = HOST_ID;
    this.host.style.cssText =
      'position:absolute;top:0;left:0;z-index:2147483647;pointer-events:none;';
    this.shadow = this.host.attachShadow({ mode: 'open' });

    const iconUrl = chrome.runtime.getURL('assets/icons/icon32.png');

    const style = document.createElement('style');
    style.textContent = `
      * {
        box-sizing: border-box;
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Segoe UI", sans-serif;
      }

      /* Multi-action pill toolbar */
      .bar {
        position: absolute;
        pointer-events: auto;
        display: none;
        align-items: center;
        height: 36px;
        padding: 3px 4px;
        border-radius: 10px;
        background: #1b1e24;
        border: 1px solid rgba(255, 255, 255, 0.13);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.34), 0 1px 3px rgba(0, 0, 0, 0.2);
        user-select: none;
        gap: 1px;
      }
      .bar-btn {
        height: 28px;
        min-width: 30px;
        padding: 0 7px;
        border: none;
        border-radius: 7px;
        background: transparent;
        color: #e8e6e1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        cursor: pointer;
        font-size: 12px;
        transition: background 0.12s ease, color 0.12s ease;
      }
      .bar-btn:hover {
        background: rgba(255, 255, 255, 0.11);
        color: #ffffff;
      }
      .bar-btn.active {
        background: rgba(201, 70, 46, 0.22);
        color: #ff7a61;
      }
      .bar-btn.brand-btn {
        padding: 0 6px;
      }
      .bar-btn.brand-btn img {
        width: 18px;
        height: 18px;
        display: block;
      }
      .bar-btn.hymt-btn {
        color: #f49b87;
      }
      .bar-btn.hymt-btn:hover {
        background: rgba(201, 70, 46, 0.24);
        color: #ffb4a3;
      }
      .bar-sep {
        width: 1px;
        height: 16px;
        background: rgba(255, 255, 255, 0.12);
        margin: 0 3px;
        flex-shrink: 0;
      }
      .bar-btn svg {
        width: 16px;
        height: 16px;
        display: block;
      }

      /* Overflow dropdown menu */
      .more-menu {
        position: absolute;
        pointer-events: auto;
        display: none;
        flex-direction: column;
        min-width: 176px;
        padding: 4px;
        border-radius: 10px;
        background: #1b1e24;
        border: 1px solid rgba(255, 255, 255, 0.13);
        box-shadow: 0 12px 28px rgba(0, 0, 0, 0.36);
        z-index: 2;
      }
      .menu-item {
        border: none;
        border-radius: 6px;
        background: transparent;
        color: #e8e6e1;
        font-size: 12px;
        text-align: left;
        padding: 7px 10px;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .menu-item:hover {
        background: rgba(255, 255, 255, 0.1);
        color: #ffffff;
      }
      .menu-item.danger {
        color: #f08672;
      }
      .menu-sep {
        height: 1px;
        background: rgba(255, 255, 255, 0.1);
        margin: 4px 2px;
      }

      /* Translation Result Card */
      .card {
        position: absolute;
        pointer-events: auto;
        display: none;
        width: 356px;
        max-width: calc(100vw - 24px);
        background: #1b1e24;
        color: #f0eee8;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 12px;
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.38);
        overflow: hidden;
        font-size: 13px;
        line-height: 1.55;
      }
      .card-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 8px 10px;
        background: #15171c;
        border-bottom: 1px solid rgba(255, 255, 255, 0.09);
      }
      .brand-tag {
        font-weight: 700;
        font-size: 12px;
        display: flex;
        align-items: center;
        gap: 6px;
        color: #faf8f3;
      }
      .brand-tag img {
        width: 16px;
        height: 16px;
      }
      .head-controls {
        display: flex;
        align-items: center;
        gap: 5px;
      }
      select {
        font-size: 11px;
        padding: 3px 6px;
        border-radius: 6px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: #232730;
        color: #f0eee8;
        outline: none;
      }
      .close-btn {
        border: none;
        background: transparent;
        color: #9ea3af;
        cursor: pointer;
        font-size: 14px;
        padding: 0 4px;
      }
      .close-btn:hover { color: #ffffff; }
      .src-preview {
        padding: 7px 11px;
        font-size: 11.5px;
        color: #9ea3af;
        border-bottom: 1px dashed rgba(255, 255, 255, 0.1);
        max-height: 54px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .result-body {
        padding: 11px 12px;
        min-height: 48px;
        max-height: 240px;
        overflow-y: auto;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .result-body.error { color: #f07b65; font-size: 12px; }
      .card-foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 7px 10px;
        border-top: 1px solid rgba(255, 255, 255, 0.09);
        background: #15171c;
        font-size: 11px;
      }
      .meta { color: #9ea3af; }
      .foot-actions { display: flex; gap: 5px; }
      .mini-btn {
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: #232730;
        color: #f0eee8;
        border-radius: 6px;
        padding: 3px 8px;
        font-size: 11px;
        cursor: pointer;
      }
      .mini-btn:hover {
        border-color: #c9462e;
        color: #ff9d8a;
      }

      .hint {
        position: absolute;
        pointer-events: none;
        display: none;
        padding: 5px 10px;
        border-radius: 8px;
        background: #1b1e24;
        color: #f0eee8;
        border: 1px solid rgba(255, 255, 255, 0.13);
        font-size: 12px;
        white-space: nowrap;
      }

      @media (prefers-color-scheme: light) {
        .bar, .more-menu {
          background: #faf8f3;
          border-color: #d8d2c6;
          box-shadow: 0 8px 24px rgba(21, 23, 28, 0.14), 0 1px 3px rgba(21, 23, 28, 0.08);
        }
        .bar-btn { color: #1d2026; }
        .bar-btn:hover { background: #ece8de; color: #15171c; }
        .bar-btn.active { background: rgba(201, 70, 46, 0.13); color: #c9462e; }
        .bar-btn.hymt-btn { color: #c9462e; }
        .bar-btn.hymt-btn:hover { background: rgba(201, 70, 46, 0.12); color: #a93520; }
        .bar-sep { background: #dfd9cc; }
        .menu-item { color: #1d2026; }
        .menu-item:hover { background: #ece8de; color: #15171c; }
        .menu-item.danger { color: #c9462e; }
        .menu-sep { background: #e5e0d5; }
        .card {
          background: #faf8f3;
          color: #15171c;
          border-color: #d4cec2;
          box-shadow: 0 14px 36px rgba(21, 23, 28, 0.18);
        }
        .card-head, .card-foot {
          background: #f2efe7;
          border-color: #e3ded2;
        }
        .brand-tag { color: #15171c; }
        select, .mini-btn {
          background: #ffffff;
          color: #15171c;
          border-color: #d6d0c4;
        }
        .src-preview {
          color: #666a73;
          border-color: #e3ded2;
        }
        .meta, .close-btn { color: #666a73; }
        .close-btn:hover { color: #15171c; }
      }
    `;

    // Build sleek horizontal multi-action pill bar
    this.bar = document.createElement('div');
    this.bar.className = 'bar trigger';
    this.bar.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    this.bar.innerHTML = `
      <button class="bar-btn brand-btn btn-translate-fast" type="button" title="${t('bar.fast')}">
        <img src="${iconUrl}" alt="${t('brand.name')}" />
      </button>
      <span class="bar-sep"></span>
      <button class="bar-btn btn-translate-main" type="button" title="${t('bar.translate')}">
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 5.5h8M7 3.5v2M9.5 5.5c-.6 3.1-2.7 5.7-5.8 7.2M4.8 8.3c1.1 1.6 2.6 3.1 4.6 4.2"/>
          <path d="M11.5 16.5l2.8-7.5 2.8 7.5M12.4 14.1h3.8"/>
        </svg>
      </button>
      <button class="bar-btn hymt-btn btn-translate-hymt" type="button" title="${t('bar.localModel')}">
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
          <path d="M10 2.6l1.7 4.4 4.4 1.7-4.4 1.7L10 14.8l-1.7-4.4-4.4-1.7 4.4-1.7L10 2.6z"/>
          <path d="M15.4 13.8l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8z"/>
        </svg>
      </button>
      <button class="bar-btn btn-speak" type="button" title="${t('bar.speak')}">
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3.5 8h3l4-3.5v11L6.5 12h-3a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/>
          <path d="M13.5 7.2a4 4 0 0 1 0 5.6M15.8 5a7 7 0 0 1 0 10"/>
        </svg>
      </button>
      <button class="bar-btn btn-copy-src" type="button" title="${t('bar.copy')}">
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
          <rect x="7" y="7" width="9.5" height="9.5" rx="2"/>
          <path d="M13 7V5.2A1.7 1.7 0 0 0 11.3 3.5H5.2A1.7 1.7 0 0 0 3.5 5.2v6.1A1.7 1.7 0 0 0 5.2 13H7"/>
        </svg>
      </button>
      <span class="bar-sep"></span>
      <button class="bar-btn btn-more" type="button" title="${t('bar.more')}">
        <svg viewBox="0 0 20 20" fill="currentColor">
          <circle cx="10" cy="4.8" r="1.4"/>
          <circle cx="10" cy="10" r="1.4"/>
          <circle cx="10" cy="15.2" r="1.4"/>
        </svg>
      </button>
    `;

    // Overflow dropdown menu
    this.moreMenu = document.createElement('div');
    this.moreMenu.className = 'more-menu';
    this.moreMenu.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    this.moreMenu.innerHTML = `
      <button class="menu-item item-chrome" type="button">${t('menu.chrome')}</button>
      <button class="menu-item item-hymt" type="button">${t('menu.localModel')}</button>
      <div class="menu-sep"></div>
      <button class="menu-item item-page" type="button">${t('menu.togglePage')}</button>
      <button class="menu-item item-panel" type="button">${t('menu.openPanel')}</button>
      <button class="menu-item item-open-pdf" type="button">${t('menu.openPdf')}</button>
      <button class="menu-item item-options" type="button">${t('menu.openOptions')}</button>
      <div class="menu-sep"></div>
      <button class="menu-item danger item-disable-site" type="button">${t('menu.hideOnSite')}</button>
    `;

    // Bind pill bar actions
    this.bar.querySelector('.btn-translate-fast')!.addEventListener('click', () => {
      this.currentEngine = resolveEngineForScene(this.settings, 'selection');
      this.openCardAndTranslate();
    });
    this.bar.querySelector('.btn-translate-main')!.addEventListener('click', () => {
      this.currentEngine = resolveEngineForScene(this.settings, 'selection');
      this.openCardAndTranslate();
    });
    this.bar.querySelector('.btn-translate-hymt')!.addEventListener('click', () => {
      this.translateWithLocalModel();
    });
    this.bar.querySelector('.btn-speak')!.addEventListener('click', () => {
      this.toggleSpeak(this.selectedText);
    });
    this.bar.querySelector('.btn-copy-src')!.addEventListener('click', async () => {
      if (!this.selectedText) return;
      try {
        await navigator.clipboard.writeText(this.selectedText);
      } catch {
        // fallback ignored
      }
      const btn = this.bar!.querySelector<HTMLButtonElement>('.btn-copy-src')!;
      const origHtml = btn.innerHTML;
      btn.classList.add('active');
      btn.innerHTML =
        '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 10.5l3.5 3.5 7.5-8"/></svg>';
      setTimeout(() => {
        btn.classList.remove('active');
        btn.innerHTML = origHtml;
      }, 900);
    });
    this.bar.querySelector('.btn-more')!.addEventListener('click', () => {
      this.toggleMoreMenu();
    });

    // Bind overflow menu actions
    this.moreMenu.querySelector('.item-chrome')!.addEventListener('click', () => {
      this.currentEngine = 'chrome';
      this.openCardAndTranslate();
    });
    this.moreMenu.querySelector('.item-hymt')!.addEventListener('click', () => {
      this.translateWithLocalModel('hy-mt-1.8b');
    });
    this.moreMenu.querySelector('.item-page')!.addEventListener('click', () => {
      this.hideAll();
      this.callbacks.onTogglePageTranslate();
    });
    this.moreMenu.querySelector('.item-panel')!.addEventListener('click', () => {
      this.hideAll();
      this.callbacks.onOpenFloatingPanel();
    });
    this.moreMenu.querySelector('.item-open-pdf')!.addEventListener('click', () => {
      this.hideAll();
      this.sendRuntimeMessage({ type: 'OPEN_PDF_READER' }).catch(() => {});
    });
    this.moreMenu.querySelector('.item-options')!.addEventListener('click', () => {
      this.hideAll();
      this.sendRuntimeMessage({ type: 'OPEN_OPTIONS_PAGE', section: 'models' }).catch(() => {});
    });
    this.moreMenu.querySelector('.item-disable-site')!.addEventListener('click', async () => {
      const host = normalizeDomain(location.hostname);
      if (host) {
        // 内容脚本只能经窄消息修改本站策略
        await this.sendRuntimeMessage({
          type: 'SET_DOMAIN_POLICY',
          domain: host,
          selectionDisabled: true,
        }).catch(() => {});
      }
      this.hideAll();
    });

    // Build translation result card
    this.card = document.createElement('div');
    this.card.className = 'card';
    this.card.addEventListener('mousedown', (e) => e.stopPropagation());

    const langOptions = LANGUAGES.map(
      (l) => `<option value="${l.code}">${langName(l.code)}</option>`,
    ).join('');

    this.card.innerHTML = `
      <div class="card-head">
        <span class="brand-tag"><img src="${iconUrl}" alt="${t('brand.name')}" />${t('brand.name')}</span>
        <div class="head-controls">
          <select class="sel-engine">
            <option value="chrome">${engineName('chrome')}</option>
            <option value="hy-mt">${engineName('hy-mt')}</option>
          </select>
          <select class="sel-lang">${langOptions}</select>
          <button class="close-btn" title="${t('card.close')}">✕</button>
        </div>
      </div>
      <div class="src-preview"></div>
      <div class="result-body"></div>
      <div class="card-foot">
        <span class="meta">${t('card.ready')}</span>
        <div class="foot-actions">
          <button class="mini-btn btn-open-settings" style="display:none">${t('card.openSettings')}</button>
          <button class="mini-btn btn-save-vocab">${t('card.saveVocab')}</button>
          <button class="mini-btn btn-card-speak">${t('card.speak')}</button>
          <button class="mini-btn btn-retry">${t('card.retry')}</button>
          <button class="mini-btn btn-copy">${t('card.copy')}</button>
        </div>
      </div>
    `;

    this.card.querySelector('.close-btn')!.addEventListener('click', () => this.hideAll());
    this.card.querySelector('.btn-retry')!.addEventListener('click', () => this.runStreamTranslate());
    this.card.querySelector('.btn-save-vocab')!.addEventListener('click', async () => {
      const btn = this.card?.querySelector<HTMLButtonElement>('.btn-save-vocab');
      const translated = this.lastTranslatedText.trim();
      const word = this.selectedText.trim();
      if (!btn || !word || !translated) return;
      try {
        const resp = (await this.sendRuntimeMessage<{ ok: boolean }>({
          type: 'VOCAB_ADD',
          item: {
            word,
            translation: translated,
            context: this.selectedContext,
            sourceLang: this.lastDetectedSourceLang || 'auto',
            targetLang: this.currentTargetLang,
            pageTitle: document.title || '',
            pageUrl: location.href,
          },
        })) as { ok: boolean } | undefined;
        btn.textContent = resp?.ok ? t('card.savedVocab') : t('card.saveFailed');
      } catch {
        btn.textContent = t('card.saveFailed');
      }
      setTimeout(() => {
        if (btn) btn.textContent = t('card.saveVocab');
      }, 1400);
    });
    this.card.querySelector('.btn-open-settings')!.addEventListener('click', () => {
      this.hideAll();
      this.sendRuntimeMessage({ type: 'OPEN_OPTIONS_PAGE', section: 'models' }).catch(() => {});
    });
    this.card.querySelector('.btn-card-speak')!.addEventListener('click', () => {
      this.toggleSpeak(this.selectedText);
    });
    this.card.querySelector('.btn-copy')!.addEventListener('click', async () => {
      const text = this.card?.querySelector('.result-body')?.textContent || '';
      if (!text) return;
      await navigator.clipboard.writeText(text);
      const btn = this.card!.querySelector('.btn-copy')!;
      btn.textContent = t('card.copied');
      setTimeout(() => {
        btn.textContent = t('card.copy');
      }, 1200);
    });

    const engineSel = this.card.querySelector<HTMLSelectElement>('.sel-engine')!;
    engineSel.addEventListener('change', () => {
      this.currentEngine = engineSel.value as EngineId;
      this.runStreamTranslate();
    });

    const langSel = this.card.querySelector<HTMLSelectElement>('.sel-lang')!;
    langSel.addEventListener('change', () => {
      this.currentTargetLang = langSel.value;
      this.runStreamTranslate();
    });

    this.shadow.appendChild(style);
    this.shadow.appendChild(this.bar);
    this.shadow.appendChild(this.moreMenu);
    this.hintEl = document.createElement('div');
    this.hintEl.className = 'hint';

    this.shadow.appendChild(this.card);
    this.shadow.appendChild(this.hintEl);
    document.documentElement.appendChild(this.host);
  }

  // 只选本地系统音色（localService），避免在线音色把文本发往服务器
  private async pickLocalSystemVoice(langTag: string): Promise<SpeechSynthesisVoice | null> {
    let voices = window.speechSynthesis.getVoices();
    if (!voices.length) {
      // Chrome 首次调用时音色列表可能尚未加载
      await new Promise<void>((resolve) => {
        const done = () => {
          window.speechSynthesis.removeEventListener('voiceschanged', done);
          resolve();
        };
        window.speechSynthesis.addEventListener('voiceschanged', done);
        setTimeout(done, 800);
      });
      voices = window.speechSynthesis.getVoices();
    }
    const prefix = langTag.toLowerCase().split('-')[0];
    const matched = voices.filter(
      (v) => v.localService === true && v.lang.toLowerCase().replace('_', '-').startsWith(prefix),
    );
    if (!matched.length) return null;
    const score = (v: SpeechSynthesisVoice) => {
      let s = 0;
      if (/premium|enhanced|siri/i.test(v.name)) s += 20;
      if (v.lang.toLowerCase() === langTag.toLowerCase()) s += 5;
      return s;
    };
    return matched.sort((a, b) => score(b) - score(a))[0] ?? null;
  }

  private setSpeakingUi(speaking: boolean) {
    this.isSpeaking = speaking;
    this.bar?.querySelector<HTMLButtonElement>('.btn-speak')?.classList.toggle('active', speaking);
    const cardBtn = this.card?.querySelector<HTMLButtonElement>('.btn-card-speak');
    if (cardBtn) cardBtn.textContent = speaking ? t('card.stopSpeak') : t('card.speak');
  }

  private stopSpeaking() {
    this.speakToken += 1;
    this.setSpeakingUi(false);
    this.sendRuntimeMessage({ type: 'KOKORO_STOP' }).catch(() => {});
    if (typeof window.speechSynthesis !== 'undefined') {
      window.speechSynthesis.cancel();
    }
  }

  private showHint(render: () => string) {
    // 卡片可见时写到卡片底栏，否则在划词条下方短暂提示
    if (this.card && this.card.style.display === 'block') {
      this.setMeta(render);
      return;
    }
    if (!this.hintEl || !this.bar) return;
    this.hintRender = render;
    this.hintEl.textContent = render();
    this.hintEl.style.left = this.bar.style.left;
    this.hintEl.style.top = `${(parseFloat(this.bar.style.top) || 0) + 42}px`;
    this.hintEl.style.display = 'block';
    if (this.hintTimer) clearTimeout(this.hintTimer);
    this.hintTimer = setTimeout(() => {
      if (this.hintEl) this.hintEl.style.display = 'none';
    }, 2000);
  }

  private async speakWithSystem(text: string, detected: string, token: number) {
    if (typeof window.speechSynthesis === 'undefined') {
      this.setSpeakingUi(false);
      return;
    }
    window.speechSynthesis.cancel();
    const langTag = TTS_LANG_MAP[detected] ?? 'en-US';
    const localVoice = await this.pickLocalSystemVoice(langTag);
    if (token !== this.speakToken) return;
    if (!localVoice) {
      this.setSpeakingUi(false);
      this.showHint(() => t('speak.noLocalVoice'));
      return;
    }

    const utter = new SpeechSynthesisUtterance(text.slice(0, 600));
    utter.lang = localVoice.lang || langTag;
    utter.voice = localVoice;
    utter.rate = Math.min(1.5, Math.max(0.7, this.settings.ttsSpeed || 1.0));
    utter.onstart = () => {
      if (token === this.speakToken) this.setSpeakingUi(true);
    };
    utter.onend = () => {
      if (token === this.speakToken) this.setSpeakingUi(false);
    };
    utter.onerror = () => {
      if (token === this.speakToken) this.setSpeakingUi(false);
    };
    this.setSpeakingUi(true);
    window.speechSynthesis.speak(utter);
  }

  private toggleSpeak(text: string) {
    if (!text) return;

    if (this.isSpeaking) {
      this.stopSpeaking();
      return;
    }

    const token = ++this.speakToken;
    const detected = heuristicDetectLanguage(text);
    const useKokoro = this.settings.ttsEngine !== 'system' && detected === 'en';

    if (useKokoro) {
      this.setSpeakingUi(true);
      // 后台在播放结束后才 resolve，因此成功返回即表示朗读已自然结束
      this.sendRuntimeMessage<{ ok?: boolean } | undefined>({
        type: 'KOKORO_SPEAK',
        text: text.slice(0, 600),
        voice: this.settings.kokoroVoice,
        speed: this.settings.ttsSpeed,
      })
        .then((resp) => {
          if (token !== this.speakToken) return;
          this.setSpeakingUi(false);
          if (!resp?.ok) {
            void this.speakWithSystem(text, detected, token);
          }
        })
        .catch(() => {
          if (token !== this.speakToken) return;
          this.setSpeakingUi(false);
          if (this.isContextValid()) {
            void this.speakWithSystem(text, detected, token);
          } else {
            this.showHint(() => t('common.extensionUpdated'));
          }
        });
      return;
    }

    void this.speakWithSystem(text, detected, token);
  }

  private toggleMoreMenu() {
    if (!this.bar || !this.moreMenu) return;
    const visible = this.moreMenu.style.display === 'flex';
    if (visible) {
      this.moreMenu.style.display = 'none';
      return;
    }
    const barLeft = parseFloat(this.bar.style.left) || 0;
    const barTop = parseFloat(this.bar.style.top) || 0;
    const barWidth = this.bar.offsetWidth || 210;
    const menuWidth = 180;
    const left = Math.min(
      window.scrollX + window.innerWidth - menuWidth - 10,
      Math.max(window.scrollX + 10, barLeft + barWidth - menuWidth),
    );
    this.moreMenu.style.left = `${left}px`;
    this.moreMenu.style.top = `${barTop + 42}px`;
    this.moreMenu.style.display = 'flex';
  }

  private bindGlobalListeners() {
    document.addEventListener('mouseup', (e) => {
      if (!this.isSelectionEnabledHere()) return;
      // 扩展已更新/重载，旧脚本不再显示划词条
      if (!this.isContextValid()) return;
      if (this.host && e.composedPath().includes(this.host)) return;

      setTimeout(() => {
        const sel = window.getSelection();
        const text = sel?.toString().trim() || '';
        if (!text || text.length < 2 || text.length > 2000 || shouldSkipTranslation(text)) {
          if (this.bar) this.bar.style.display = 'none';
          if (this.moreMenu) this.moreMenu.style.display = 'none';
          return;
        }
        const active = document.activeElement;
        if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
          return;
        }

        const range = sel!.rangeCount > 0 ? sel!.getRangeAt(0) : null;
        if (!range) return;
        const rect = range.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return;

        this.selectedText = text;
        this.selectedContext = this.extractSelectionContext(range, text);
        this.anchorRect = {
          left: rect.left + window.scrollX,
          top: rect.top + window.scrollY,
          bottom: rect.bottom + window.scrollY,
          width: rect.width,
        };
        this.showToolbar();
      }, 10);
    });

    document.addEventListener('mousedown', (e) => {
      if (this.host && e.composedPath().includes(this.host)) return;
      this.hideAll();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.hideAll();
      }
    });
  }

  private showToolbar() {
    this.ensureShadowHost();
    if (!this.bar || !this.card || !this.moreMenu) return;
    this.card.style.display = 'none';
    this.moreMenu.style.display = 'none';

    const estimatedWidth = 220;
    const left = Math.min(
      window.scrollX + window.innerWidth - estimatedWidth - 12,
      Math.max(window.scrollX + 10, this.anchorRect.left),
    );
    const top = this.anchorRect.bottom + 8;
    this.bar.style.left = `${left}px`;
    this.bar.style.top = `${top}px`;
    this.bar.style.display = 'inline-flex';
  }

  // 只使用已启用的本地模型；未启用任何本地模型时不发起翻译（避免静默触发大模型下载）
  private translateWithLocalModel(preferred?: LocalTranslationModelId) {
    const enabled = (this.settings.enabledLocalModels ?? []).filter((id) => isLocalModelId(id));
    const model = preferred && enabled.includes(preferred) ? preferred : enabled[0];
    if (!model) {
      this.abortActiveRequest();
      this.openCardAndTranslate(false);
      this.showCardError(() => t('card.noLocalModel'));
      this.setOpenSettingsVisible(true);
      return;
    }
    this.currentEngine = model;
    this.openCardAndTranslate();
  }

  private abortActiveRequest() {
    if (this.activeRequestId && this.port) {
      try {
        this.port.postMessage({
          type: 'STREAM_ABORT',
          requestId: this.activeRequestId,
        } satisfies StreamPortClientMessage);
      } catch {
        // ignore
      }
    }
    this.activeRequestId = null;
  }

  private setOpenSettingsVisible(visible: boolean) {
    const btn = this.card?.querySelector<HTMLButtonElement>('.btn-open-settings');
    if (btn) btn.style.display = visible ? '' : 'none';
  }

  private openCardAndTranslate(translate = true) {
    // 宿主未创建且上下文失效时无法构建卡片（getURL 会抛错）
    if (!this.host && !this.isContextValid()) return;
    this.ensureShadowHost();
    if (!this.card || !this.bar || !this.moreMenu) return;

    this.bar.style.display = 'none';
    this.moreMenu.style.display = 'none';

    const engineSel = this.card.querySelector<HTMLSelectElement>('.sel-engine')!;
    const langSel = this.card.querySelector<HTMLSelectElement>('.sel-lang')!;
    const enabled = new Set<string>(this.settings.enabledLocalModels ?? []);
    const engineOpts: string[] = [`<option value="chrome">${engineName('chrome')}</option>`];
    for (const m of LOCAL_TRANSLATION_MODELS) {
      if (enabled.has(m.id) || this.currentEngine === m.id) {
        engineOpts.push(`<option value="${m.id}">${engineName(m.id)}</option>`);
      }
    }
    if (this.settings.localOpenAi?.enabled || this.currentEngine === 'local-openai') {
      engineOpts.push(`<option value="local-openai">${engineName('local-openai')}</option>`);
    }
    engineSel.innerHTML = engineOpts.join('');
    engineSel.value = this.currentEngine;
    langSel.value = this.currentTargetLang;

    this.card.querySelector('.src-preview')!.textContent = this.selectedText;

    const cardWidth = 356;
    const left = Math.min(
      window.scrollX + window.innerWidth - cardWidth - 12,
      Math.max(window.scrollX + 12, this.anchorRect.left),
    );
    const top = this.anchorRect.bottom + 10;
    this.card.style.left = `${left}px`;
    this.card.style.top = `${top}px`;
    this.card.style.display = 'block';

    if (translate) this.runStreamTranslate();
  }

  private showCardError(render: () => string) {
    if (!this.card) return;
    this.setBodyStatus(render, true);
    this.setMeta(() => t('card.error'));
  }

  private ensurePort(): chrome.runtime.Port {
    if (this.port) return this.port;
    const port = chrome.runtime.connect({ name: 'inktrans-stream' });
    this.port = port;
    port.onMessage.addListener((msg: StreamPortServerMessage) => {
      // 已完成的 requestId 会被置空，重复到达的 STREAM_DONE 在此被忽略（幂等）
      if (!this.card || !('requestId' in msg) || msg.requestId !== this.activeRequestId) return;
      if (msg.type === 'STREAM_CHUNK') {
        this.setBodyResult(msg.accumulated);
        this.setMeta(() => t('card.generating'));
      } else if (msg.type === 'STREAM_DONE') {
        this.lastTranslatedText = msg.result.translatedText;
        this.lastDetectedSourceLang = msg.result.detectedSourceLang;
        this.setBodyResult(msg.result.translatedText);
        const { detectedSourceLang, targetLang, durationMs, tokensPerSec } = msg.result;
        const speed = tokensPerSec ? ` · ${tokensPerSec} tok/s` : '';
        this.setMeta(() => `${langName(detectedSourceLang)}→${langName(targetLang)} · ${durationMs}ms${speed}`);
        this.activeRequestId = null;
      } else if (msg.type === 'STREAM_ERROR') {
        const rawError = msg.error;
        this.showCardError(() =>
          t('common.translateFailedWith', { error: localizeRuntimeText(rawError, contentLocale()) }),
        );
        this.activeRequestId = null;
      }
    });
    port.onDisconnect.addListener(() => {
      try {
        void chrome.runtime.lastError;
      } catch {
        // 上下文失效时访问 lastError 也可能抛错
      }
      if (this.port === port) this.port = null;
      // 进行中的请求随连接断开而失败，卡片置为错误态，避免卡在“正在本地翻译...”
      if (this.activeRequestId) {
        this.activeRequestId = null;
        const key = this.isContextValid() ? 'card.disconnected' : 'common.extensionUpdatedRetry';
        this.showCardError(() => t(key));
      }
    });
    return port;
  }

  private runStreamTranslate() {
    if (!this.card || !this.selectedText) return;

    // 先清空旧结果，避免出现“新原文 + 旧译文”
    this.lastTranslatedText = '';
    this.setOpenSettingsVisible(false);
    this.setBodyStatus(() => t('card.translating'), false);
    const engine = this.currentEngine;
    this.setMeta(() =>
      isLocalModelId(engine) || engine === 'local-openai'
        ? t('card.inferring', { engine: engineName(engine) })
        : t('card.chromeOnDevice'),
    );

    const prevRequestId = this.activeRequestId;
    this.activeRequestId = null;

    if (!this.isContextValid()) {
      this.port = null;
      this.showCardError(() => t('common.extensionUpdatedRetry'));
      return;
    }

    const reqId = `sel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const payload = {
      requestId: reqId,
      text: this.selectedText,
      sourceLang: 'auto',
      targetLang: this.currentTargetLang,
      engine: this.currentEngine,
      scene: 'selection',
      stream: true,
      saveHistory: true,
      useGlossary: true,
      contextHint: document.title || undefined,
    } as const;

    // 端口可能已失效（后台重启），失败时重建一次
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const port = this.ensurePort();
        if (prevRequestId && attempt === 0) {
          port.postMessage({
            type: 'STREAM_ABORT',
            requestId: prevRequestId,
          } satisfies StreamPortClientMessage);
        }
        this.activeRequestId = reqId;
        port.postMessage({ type: 'STREAM_TRANSLATE', payload } satisfies StreamPortClientMessage);
        return;
      } catch {
        this.activeRequestId = null;
        this.port = null;
      }
    }
    const key = this.isContextValid() ? 'card.cannotConnect' : 'common.extensionUpdatedRetry';
    this.showCardError(() => t(key));
  }

  private extractSelectionContext(range: Range, selected: string): string {
    try {
      let node: Node | null = range.startContainer;
      if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
      const block =
        node instanceof HTMLElement
          ? node.closest('p, li, blockquote, dd, td, article, section, div')
          : null;
      const raw = (block?.textContent || '').replace(/\s+/g, ' ').trim();
      if (!raw || raw.length <= selected.length) return '';
      if (raw.length <= 280) return raw;
      const idx = raw.toLowerCase().indexOf(selected.toLowerCase());
      if (idx === -1) return raw.slice(0, 260);
      const start = Math.max(0, idx - 90);
      const end = Math.min(raw.length, idx + selected.length + 110);
      return `${start > 0 ? '…' : ''}${raw.slice(start, end).trim()}${end < raw.length ? '…' : ''}`;
    } catch {
      return '';
    }
  }

  private hideAll() {
    if (this.isSpeaking) {
      this.stopSpeaking();
    }
    this.abortActiveRequest();
    if (this.bar) this.bar.style.display = 'none';
    if (this.moreMenu) this.moreMenu.style.display = 'none';
    if (this.card) this.card.style.display = 'none';
    if (this.hintEl) this.hintEl.style.display = 'none';
  }
}
