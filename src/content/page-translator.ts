import { localizeRuntimeText } from '../i18n/runtime.js';
import { contentLocale, engineName, t } from '../i18n/content.js';
import { shouldSkipTranslation } from '../shared/languages.js';
import { translationFailure, type PageModelProgress, type TranslationFailure } from '../shared/messages.js';
import { isLocalModelId } from '../shared/models.js';
import {
  matchCuratedSiteRule,
  resolveEngineForScene,
  type SiteRule,
} from '../shared/rules.js';
import type { BilingualStyle, EngineId, InkTransSettings, TranslateResult } from '../shared/types.js';

const STYLE_ID = 'inktrans-page-styles';
const ATTR_MARKED = 'data-inktrans-marked';
const ATTR_STATE = 'data-inktrans-state'; // pending | loading | done | error | skipped
const ATTR_HOVER_ONLY = 'data-inktrans-hover';
const WRAP_TAG = 'inktrans-bilingual';

const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'SVG',
  'CANVAS',
  'MATH',
  'CODE',
  'PRE',
  'KBD',
  'SAMP',
  'VAR',
  'TEXTAREA',
  'INPUT',
  'SELECT',
  'OPTION',
  'BUTTON',
  'AUDIO',
  'VIDEO',
  'IMG',
  'BR',
  'HR',
  'HEAD',
  'META',
  'LINK',
  'TITLE',
  WRAP_TAG.toUpperCase(),
]);

const GENERIC_SELECTOR = [
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'blockquote',
  'figcaption',
  'dd',
  'dt',
  'td',
  'th',
  'summary',
  '[data-testid="tweetText"]',
  '[data-testid="comment"]',
].join(',');

const RECHECK_QUIET_MS = 800;
const RETRANSLATE_WINDOW_MS = 60_000;
const RETRANSLATE_MAX = 3;

type PageResponse = { ok: true; data: TranslateResult } | TranslationFailure;
type ProgressHandler = (stage: PageModelProgress['stage']) => void;

function failureText(engine: EngineId, response: TranslationFailure): string {
  const reason = response.error?.trim() ?? '';
  if (response.modelFailure && isLocalModelId(engine)) {
    const failure = t(`page.failure.${response.modelFailure}`, { engine: engineName(engine) });
    return t(response.retried ? 'page.modelRetried' : 'page.modelError', {
      failure,
      error: localizeRuntimeText(reason, contentLocale()) || t('page.noReason'),
    });
  }
  if (/Extension context invalidated/i.test(reason)) return t('common.extensionUpdatedRetry');
  const disconnected = /receiving end does not exist|message (?:channel|port) closed/i.test(reason);
  const error = !reason || disconnected ? t('page.noResponse') : localizeRuntimeText(reason, contentLocale());
  return t('page.errorRetry', { error });
}

export class PageTranslator {
  private active = false;
  private settings: InkTransSettings;
  private siteRule: SiteRule | null;
  private candidateSelector: string;
  private intersectionObserver: IntersectionObserver | null = null;
  private mutationObserver: MutationObserver | null = null;
  private translatedCount = 0;
  private activeRequests = 0;
  private pendingQueue: (HTMLElement | 'title')[] = [];
  private pausedModel: { failure: TranslationFailure; wrap: HTMLElement; target: HTMLElement | 'title' } | null = null;
  private progressHandlers = new Map<string, ProgressHandler | undefined>();
  private generation = 0;
  private originalTitle: string | null = null;
  private translatedTitle: string | null = null;
  // 记录每个元素送译时的原文，用于检测 SPA 复用节点后的文本变化
  private sourceTexts = new WeakMap<HTMLElement, string>();
  // 每个元素的请求令牌，移除/重置后旧响应作废
  private elementTokens = new WeakMap<HTMLElement, number>();
  private recheckSet = new Set<HTMLElement>();
  private recheckTimer: ReturnType<typeof setTimeout> | null = null;
  // 每个元素因原文变化被重译的时间戳，用于限流（如流式输出、相对时间、行情）
  private retranslateLog = new WeakMap<HTMLElement, number[]>();
  // 保留原始阶段与错误，切换语言时重新本地化。
  private statusText = new WeakMap<HTMLElement, () => string>();
  private appliedLocale = contentLocale();

  // Hover single-paragraph translation state
  private pointerPos = { x: -1, y: -1 };
  private hoverModifierDown = false;
  private hoverChordDirty = false;

  constructor(settings: InkTransSettings) {
    this.settings = settings;
    this.siteRule = matchCuratedSiteRule(location.hostname);
    this.candidateSelector = this.siteRule
      ? this.siteRule.selectors.join(',')
      : GENERIC_SELECTOR;
    this.bindHoverListeners();
  }

  public updateSettings(next: InkTransSettings) {
    const engineChanged = resolveEngineForScene(next, 'page') !== resolveEngineForScene(this.settings, 'page');
    const styleChanged = next.bilingualStyle !== this.settings.bilingualStyle;
    const posChanged = next.bilingualPosition !== this.settings.bilingualPosition;
    const blurChanged = Boolean(next.bilingualBlurMode) !== Boolean(this.settings.bilingualBlurMode);
    this.settings = next;
    if (engineChanged && this.pausedModel) this.resumePage();
    if (styleChanged) {
      this.applyStyleClass(next.bilingualStyle);
    }
    if (blurChanged) {
      this.applyBlurMode(Boolean(next.bilingualBlurMode));
    }
    if (posChanged) {
      this.repositionExistingWraps();
    }
    if (this.appliedLocale !== contentLocale()) {
      this.refreshStatusWraps();
    }
  }

  public onModelProgress({ requestId, stage }: PageModelProgress) {
    this.progressHandlers.get(requestId)?.(stage);
  }

  private async sendTranslation(
    kind: 'page' | 'title' | 'selection',
    engine: EngineId,
    text: string,
    onProgress?: ProgressHandler,
  ): Promise<PageResponse> {
    const requestId = `${kind}_${crypto.getRandomValues(new Uint32Array(3)).join('_')}`;
    const scene = kind === 'title' ? 'page' : kind;
    if (scene === 'page' && isLocalModelId(engine)) this.progressHandlers.set(requestId, onProgress);
    try {
      return (await chrome.runtime.sendMessage({
        type: 'TRANSLATE',
        payload: {
          requestId,
          text,
          sourceLang: this.settings.sourceLang,
          targetLang: this.settings.targetLang,
          engine,
          scene,
          stream: false,
          saveHistory: false,
          useGlossary: true,
          contextHint: kind === 'title' ? undefined : this.originalTitle || document.title || undefined,
        },
      })) ?? { ok: false, error: '' };
    } catch (err) {
      return translationFailure(err);
    } finally {
      this.progressHandlers.delete(requestId);
    }
  }

  private showStatus(wrap: HTMLElement, render: () => string) {
    this.statusText.set(wrap, render);
    wrap.textContent = render();
  }

  // 界面语言变化时只刷新加载中与失败的占位文案，已完成的译文不动
  private refreshStatusWraps() {
    this.appliedLocale = contentLocale();
    document.querySelectorAll<HTMLElement>(`${WRAP_TAG}:is([data-status="loading"], [data-status="error"])`).forEach((wrap) => {
      const render = this.statusText.get(wrap);
      if (render) wrap.textContent = render();
    });
  }

  public getState() {
    return {
      active: this.active,
      translatedCount: this.translatedCount,
      siteRuleName: this.siteRule?.name ?? null,
    };
  }

  public toggle(): { active: boolean; translatedCount: number } {
    if (this.active) {
      this.restore();
    } else {
      this.start();
    }
    return this.getState();
  }

  public start() {
    if (this.active) return;
    this.active = true;
    this.generation += 1;
    this.translatedCount = 0;
    this.pendingQueue = [];
    this.ensureStyles();
    this.applyStyleClass(this.settings.bilingualStyle);
    this.applyBlurMode(Boolean(this.settings.bilingualBlurMode));

    this.intersectionObserver = new IntersectionObserver(
      (entries) => {
        if (!this.active) return;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target as HTMLElement;
          this.intersectionObserver?.unobserve(el);
          if (el.getAttribute(ATTR_STATE) === 'pending') {
            this.enqueueElement(el);
          }
        }
      },
      { rootMargin: '420px 0px' },
    );

    const localPage = isLocalModelId(resolveEngineForScene(this.settings, 'page'));
    if (this.settings.translatePageTitle && !localPage) void this.translateDocumentTitle(this.generation);
    this.scanRoot(document.body);
    if (this.settings.translatePageTitle && localPage) {
      // 首屏正文先发起加载并展示进度。标题与正文共享并发限制和故障暂停。
      this.pendingQueue.push('title');
      void this.drainQueue();
    }

    this.mutationObserver = new MutationObserver((mutations) => {
      if (!this.active) return;
      for (const m of mutations) {
        // 忽略译文节点自身及其内部的变化，避免自触发
        if (this.isOwnMutation(m)) continue;
        this.collectChangedMarked(m.target);
        for (const node of m.addedNodes) {
          if (!(node instanceof HTMLElement)) continue;
          if (node.tagName === WRAP_TAG.toUpperCase()) continue;
          if (
            node.id === 'inktrans-shadow-host' ||
            node.id === 'inktrans-floating-host' ||
            node.id === 'inktrans-subtitle-host'
          ) {
            continue;
          }
          this.scanRoot(node);
        }
      }
      this.scheduleRecheck();
    });

    this.mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  private isOwnMutation(m: MutationRecord): boolean {
    const target = m.target instanceof Element ? m.target : m.target.parentElement;
    if (!target) return true;
    if (target.closest(WRAP_TAG)) return true;
    if (target.closest('#inktrans-shadow-host, #inktrans-floating-host, #inktrans-subtitle-host')) {
      return true;
    }
    if (m.type === 'childList') {
      const changed = [...Array.from(m.addedNodes), ...Array.from(m.removedNodes)];
      if (
        changed.length > 0 &&
        changed.every((n) => n instanceof HTMLElement && n.tagName === WRAP_TAG.toUpperCase())
      ) {
        return true;
      }
    }
    return false;
  }

  private collectChangedMarked(node: Node) {
    const start = node instanceof Element ? node : node.parentElement;
    const marked = start?.closest<HTMLElement>(`[${ATTR_MARKED}]`);
    if (marked && this.sourceTexts.has(marked)) {
      this.recheckSet.add(marked);
    }
  }

  private scheduleRecheck() {
    if (this.recheckSet.size === 0) return;
    // 静默期防抖：原文持续变化时（如流式输出）等它停下再重译
    if (this.recheckTimer) clearTimeout(this.recheckTimer);
    this.recheckTimer = setTimeout(() => {
      this.recheckTimer = null;
      const list = Array.from(this.recheckSet);
      this.recheckSet.clear();
      if (!this.active) return;
      for (const el of list) {
        if (!el.isConnected || !el.hasAttribute(ATTR_MARKED)) continue;
        const prev = this.sourceTexts.get(el);
        if (prev === undefined) continue;
        if (this.extractCleanText(el) === prev) continue;
        // 原文已变化：移除旧译文、重置标记
        this.resetMarkedElement(el);
        // 频繁变化的元素（60 秒内超过 3 次）不再重译，保留原文
        const now = Date.now();
        const log = (this.retranslateLog.get(el) ?? []).filter((t) => now - t < RETRANSLATE_WINDOW_MS);
        if (log.length >= RETRANSLATE_MAX) {
          el.setAttribute(ATTR_MARKED, '1');
          el.setAttribute(ATTR_STATE, 'skipped');
          continue;
        }
        log.push(now);
        this.retranslateLog.set(el, log);
        this.scanRoot(el);
      }
    }, RECHECK_QUIET_MS);
  }

  private resetMarkedElement(el: HTMLElement) {
    this.nextToken(el);
    this.sourceTexts.delete(el);
    el.querySelectorAll(`:scope > ${WRAP_TAG}`).forEach((w) => w.remove());
    el.removeAttribute(ATTR_MARKED);
    el.removeAttribute(ATTR_STATE);
    el.removeAttribute(ATTR_HOVER_ONLY);
    el.classList.remove('inktrans-origin-dim');
  }

  private nextToken(el: HTMLElement): number {
    const token = (this.elementTokens.get(el) ?? 0) + 1;
    this.elementTokens.set(el, token);
    return token;
  }

  public restore() {
    if (this.recheckTimer) {
      clearTimeout(this.recheckTimer);
      this.recheckTimer = null;
    }
    this.recheckSet.clear();
    this.active = false;
    this.generation += 1;
    this.activeRequests = 0;
    for (const requestId of this.progressHandlers.keys()) {
      try {
        chrome.runtime.sendMessage({ type: 'PAGE_TRANSLATE_ABORT', requestId }).catch(() => {});
      } catch {
        // 扩展上下文失效时，仍然要还原原文。
      }
    }
    this.progressHandlers.clear();
    this.pausedModel = null;
    this.pendingQueue = [];
    this.intersectionObserver?.disconnect();
    this.intersectionObserver = null;
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    this.recheckSet.clear();
    this.sourceTexts = new WeakMap();
    this.elementTokens = new WeakMap();

    // 仅当标题仍是我们写入的译文时才还原，避免覆盖页面后续自行修改的标题
    if (this.originalTitle !== null && document.title === this.translatedTitle) {
      document.title = this.originalTitle;
    }
    this.originalTitle = null;
    this.translatedTitle = null;

    document.querySelectorAll(WRAP_TAG).forEach((el) => el.remove());
    document.querySelectorAll(`[${ATTR_MARKED}]`).forEach((el) => {
      el.removeAttribute(ATTR_MARKED);
      el.removeAttribute(ATTR_STATE);
      el.removeAttribute(ATTR_HOVER_ONLY);
      el.classList.remove('inktrans-origin-dim');
    });
    document.documentElement.removeAttribute('data-inktrans-style');
    this.translatedCount = 0;
  }

  private bindHoverListeners() {
    window.addEventListener(
      'mousemove',
      (e) => {
        this.pointerPos.x = e.clientX;
        this.pointerPos.y = e.clientY;
      },
      { passive: true },
    );

    document.addEventListener(
      'keydown',
      (e) => {
        if (!this.settings.hoverTranslateEnabled) return;
        const trigger = this.settings.hoverTriggerKey || 'Alt';
        if (e.key === trigger && !e.repeat) {
          this.hoverModifierDown = true;
          this.hoverChordDirty = false;
        } else if (this.hoverModifierDown) {
          // Any other key pressed (e.g. Alt+E, Alt+Shift+T) invalidates single-tap hover trigger
          this.hoverChordDirty = true;
        }
      },
      true,
    );

    document.addEventListener(
      'keyup',
      (e) => {
        const trigger = this.settings.hoverTriggerKey || 'Alt';
        if (e.key !== trigger) return;
        const shouldFire =
          this.settings.hoverTranslateEnabled &&
          this.hoverModifierDown &&
          !this.hoverChordDirty;
        this.hoverModifierDown = false;
        this.hoverChordDirty = false;

        if (!shouldFire) return;
        // Skip when focus is inside an editable field
        const activeEl = document.activeElement;
        if (
          activeEl instanceof HTMLElement &&
          (activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            activeEl.isContentEditable)
        ) {
          return;
        }
        this.toggleHoverBlockAtPointer();
      },
      true,
    );
  }

  public toggleHoverBlockAtPointer(): boolean {
    if (this.pointerPos.x < 0 || this.pointerPos.y < 0) return false;
    const hit = document.elementFromPoint(this.pointerPos.x, this.pointerPos.y);
    if (!(hit instanceof HTMLElement)) return false;

    // If pointer is directly over a translated bilingual block, toggle it off cleanly
    const hitWrap = hit.closest<HTMLElement>(WRAP_TAG);
    if (hitWrap && hitWrap.parentElement) {
      this.resetMarkedElement(hitWrap.parentElement);
      return true;
    }

    const block = this.findClosestTranslatableBlock(hit);
    if (!block) return false;

    const existingWrap = block.querySelector<HTMLElement>(`:scope > ${WRAP_TAG}`);
    if (existingWrap) {
      // 加载中再次触发也走这里，令牌作废后迟到的响应会被丢弃
      this.resetMarkedElement(block);
      return true;
    }

    this.ensureStyles();
    this.applyStyleClass(this.settings.bilingualStyle);
    this.applyBlurMode(Boolean(this.settings.bilingualBlurMode));
    this.applyBlurMode(Boolean(this.settings.bilingualBlurMode));
    block.setAttribute(ATTR_MARKED, '1');
    block.setAttribute(ATTR_HOVER_ONLY, '1');
    void this.translateElement(block, this.generation, true);
    return true;
  }

  private findClosestTranslatableBlock(start: HTMLElement): HTMLElement | null {
    let cur: HTMLElement | null = start;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (this.isInsideSkippedAncestor(cur)) return null;
      if (cur.matches?.(this.candidateSelector) || cur.matches?.(GENERIC_SELECTOR)) {
        const text = this.extractCleanText(cur);
        if (text.length >= 4 && text.length <= 3500 && !shouldSkipTranslation(text)) {
          return cur;
        }
      }
      cur = cur.parentElement;
    }
    return null;
  }

  private async translateDocumentTitle(gen: number) {
    const titleAtStart = document.title;
    const raw = titleAtStart.trim();
    if (!raw || shouldSkipTranslation(raw)) return;

    const engine = resolveEngineForScene(this.settings, 'page');
    // 标题没有正文容器。仅在确实发生加载或模型故障时临时显示状态。
    let notice: HTMLElement | undefined;
    const showNotice = (state: 'loading' | 'error', render: () => string) => {
      if (!notice) {
        notice = document.createElement(WRAP_TAG);
        notice.setAttribute('translate', 'no');
        notice.setAttribute('data-title-status', '');
        notice.setAttribute('role', 'status');
        document.body.appendChild(notice);
      }
      notice.setAttribute('data-status', state);
      this.showStatus(notice, render);
      return notice;
    };
    const resp = await this.sendTranslation('title', engine, raw, (stage) => {
      if (this.active && gen === this.generation) {
        showNotice('loading', () => t(`page.model.${stage}`, { engine: engineName(engine) }));
      }
    });
    if (!this.active || gen !== this.generation) return;
    if (!resp.ok && resp.modelFailure && isLocalModelId(engine) && engine === resolveEngineForScene(this.settings, 'page')) {
      const wrap = showNotice('error', () => failureText(engine, resp));
      this.pausedModel = { failure: resp, wrap, target: 'title' };
      wrap.onclick = () => this.resumePage();
      return;
    }
    notice?.remove();
    if (!resp.ok) return;
    // 请求期间标题已被页面改动则放弃写入
    if (document.title !== titleAtStart) return;
    const translatedTitle = resp.data.translatedText.trim();
    if (translatedTitle && translatedTitle !== raw) {
      this.originalTitle = titleAtStart;
      this.translatedTitle = translatedTitle;
      document.title = translatedTitle;
    }
  }

  private ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      ${WRAP_TAG} {
        display: block;
        margin-top: 0.36em;
        margin-bottom: 0.18em;
        font-size: 0.94em;
        line-height: 1.62;
        word-break: break-word;
        font-weight: 400;
        color: inherit;
      }
      ${WRAP_TAG}[data-pos="before"] {
        margin-top: 0.1em;
        margin-bottom: 0.36em;
      }
      ${WRAP_TAG}[data-status="loading"] {
        opacity: 0.55;
        font-style: italic;
        font-size: 0.85em;
      }
      ${WRAP_TAG}[data-status="error"] {
        color: #c9462e;
        font-size: 0.82em;
        cursor: pointer;
        opacity: 0.9;
      }
      html[data-inktrans-style="subtle"] ${WRAP_TAG} {
        padding-left: 0.65em;
        border-left: 2px solid color-mix(in srgb, currentColor 28%, transparent);
        opacity: 0.84;
      }
      html[data-inktrans-style="underline"] ${WRAP_TAG} {
        text-decoration: underline dashed color-mix(in srgb, currentColor 30%, transparent);
        text-underline-offset: 4px;
        opacity: 0.9;
      }
      html[data-inktrans-style="card"] ${WRAP_TAG} {
        padding: 0.45em 0.7em;
        background: color-mix(in srgb, currentColor 6%, transparent);
        border: 1px solid color-mix(in srgb, currentColor 12%, transparent);
      }
      html[data-inktrans-style="replace"] .inktrans-origin-dim {
        color: color-mix(in srgb, currentColor 35%, transparent);
        font-size: 0.85em;
        transition: color 0.15s ease;
      }
      html[data-inktrans-style="replace"] .inktrans-origin-dim:hover {
        color: inherit;
      }
      html[data-inktrans-style="replace"] ${WRAP_TAG} {
        color: inherit;
        opacity: 1;
        font-size: 1.05em;
      }
      html[data-inktrans-blur="1"] ${WRAP_TAG}[data-status="done"] {
        filter: blur(5px);
        transition: filter 0.16s ease;
        cursor: pointer;
      }
      html[data-inktrans-blur="1"] ${WRAP_TAG}[data-status="done"]:hover,
      html[data-inktrans-blur="1"] ${WRAP_TAG}[data-status="done"].inktrans-revealed {
        filter: none;
      }
      html[data-inktrans-style] ${WRAP_TAG}[data-title-status] {
        position: fixed;
        right: 16px;
        bottom: 16px;
        z-index: 2147483646;
        max-width: min(380px, 80vw);
        padding: 10px 14px;
        border-radius: 8px;
        font: 14px/1.5 system-ui, sans-serif;
        opacity: 1;
        color-scheme: light dark;
        background: Canvas;
        color: CanvasText;
        box-shadow: 0 2px 14px #0003;
      }
    `;
    document.head.appendChild(style);
  }

  private applyStyleClass(style: BilingualStyle) {
    document.documentElement.setAttribute('data-inktrans-style', style);
  }

  private applyBlurMode(enabled: boolean) {
    if (enabled) {
      document.documentElement.setAttribute('data-inktrans-blur', '1');
    } else {
      document.documentElement.removeAttribute('data-inktrans-blur');
    }
  }

  private insertWrapAtPosition(el: HTMLElement, wrap: HTMLElement) {
    const pos = this.settings.bilingualPosition === 'before' ? 'before' : 'after';
    wrap.setAttribute('data-pos', pos);
    if (pos === 'before') {
      el.insertBefore(wrap, el.firstChild);
    } else {
      el.appendChild(wrap);
    }
  }

  private repositionExistingWraps() {
    document.querySelectorAll<HTMLElement>(WRAP_TAG).forEach((wrap) => {
      const parent = wrap.parentElement;
      if (parent) {
        this.insertWrapAtPosition(parent, wrap);
      }
    });
  }

  private isInsideSkippedAncestor(el: HTMLElement): boolean {
    if (this.siteRule?.excludeSelectors?.length) {
      const excludeSel = this.siteRule.excludeSelectors.join(',');
      if (el.closest(excludeSel)) return true;
    }

    let cur: HTMLElement | null = el;
    while (cur && cur !== document.body) {
      if (SKIP_TAGS.has(cur.tagName)) return true;
      if (cur.isContentEditable) return true;
      if (cur.getAttribute('translate') === 'no' || cur.classList.contains('notranslate')) {
        return true;
      }
      if (
        cur.id === 'inktrans-shadow-host' ||
        cur.id === 'inktrans-floating-host' ||
        cur.id === 'inktrans-subtitle-host'
      ) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  private extractCleanText(el: HTMLElement): string {
    const clone = el.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(`${WRAP_TAG}, script, style, noscript, svg`).forEach((n) => n.remove());
    return (clone.innerText || clone.textContent || '').replace(/\s+/g, ' ').trim();
  }

  private scanRoot(root: HTMLElement) {
    const candidates: HTMLElement[] = [];
    if (root.matches?.(this.candidateSelector)) {
      candidates.push(root);
    }
    root.querySelectorAll<HTMLElement>(this.candidateSelector).forEach((el) => candidates.push(el));

    // Fallback to generic selector if curated site page structure matched zero nodes
    if (this.siteRule && candidates.length === 0 && root === document.body) {
      root.querySelectorAll<HTMLElement>(GENERIC_SELECTOR).forEach((el) => candidates.push(el));
    }

    for (const el of candidates) {
      if (el.hasAttribute(ATTR_MARKED)) continue;
      if (this.isInsideSkippedAncestor(el)) continue;

      if (el.querySelector(this.candidateSelector)) {
        const directTextLen = Array.from(el.childNodes)
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => (n.textContent || '').trim())
          .join('').length;
        if (directTextLen < 12) continue;
      }

      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;

      const text = this.extractCleanText(el);
      if (text.length < 4 || text.length > 3500) continue;
      if (shouldSkipTranslation(text)) continue;

      el.setAttribute(ATTR_MARKED, '1');
      el.setAttribute(ATTR_STATE, 'pending');
      if (rect.top < window.innerHeight + 420 && rect.bottom > -420) {
        this.enqueueElement(el);
      } else {
        this.intersectionObserver?.observe(el);
      }
    }
  }

  private enqueueElement(el: HTMLElement) {
    this.pendingQueue.push(el);
    void this.drainQueue();
  }

  private resumePage() {
    if (!this.pausedModel) return;
    const { target, wrap } = this.pausedModel;
    this.pausedModel = null;
    if (target === 'title') {
      wrap.remove();
      this.pendingQueue.unshift('title');
    } else if (target.isConnected) {
      target.setAttribute(ATTR_STATE, 'pending');
      this.pendingQueue.unshift(target);
    }
    void this.drainQueue();
  }

  private async drainQueue() {
    const pageEngine = resolveEngineForScene(this.settings, 'page');
    const maxConcurrency = isLocalModelId(pageEngine) ? 1 : 4;
    while (this.active && this.activeRequests < maxConcurrency && this.pendingQueue.length > 0) {
      // 同一模型重载失败后只显示一个可点击的错误，避免每段都再重载一次。
      if (this.pausedModel?.wrap.isConnected) return;
      const el = this.pendingQueue.shift()!;
      if (el === 'title') {
        if (this.pausedModel) continue;
      } else if (!el.isConnected || el.getAttribute(ATTR_STATE) !== 'pending') continue;
      const gen = this.generation;
      this.activeRequests += 1;
      const task = el === 'title' ? this.translateDocumentTitle(gen) : this.translateElement(el, gen, false);
      task.finally(() => {
        if (gen !== this.generation) return;
        this.activeRequests -= 1;
        void this.drainQueue();
      });
    }
  }

  private async translateElement(el: HTMLElement, gen: number, isHoverSingle: boolean) {
    const text = this.extractCleanText(el);
    const token = this.nextToken(el);
    this.sourceTexts.set(el, text);
    if (!text || shouldSkipTranslation(text)) {
      el.setAttribute(ATTR_STATE, 'done');
      return;
    }

    el.setAttribute(ATTR_STATE, 'loading');
    let wrap = el.querySelector<HTMLElement>(`:scope > ${WRAP_TAG}`);
    if (!wrap) {
      wrap = document.createElement(WRAP_TAG);
      wrap.setAttribute('translate', 'no');
      this.insertWrapAtPosition(el, wrap);
    }
    wrap.setAttribute('data-status', 'loading');
    wrap.onclick = null;
    this.showStatus(wrap, () => t('page.loading'));

    const scene = isHoverSingle ? 'selection' : 'page';
    const engine = resolveEngineForScene(this.settings, scene);
    const isCurrent = () => this.isResultStillValid(el, wrap, token, gen, isHoverSingle);
    const paused = isHoverSingle ? null : this.pausedModel;
    const resp = paused?.failure ?? await this.sendTranslation(scene, engine, text, (stage) => {
      if (isCurrent()) this.showStatus(wrap, () => t(`page.model.${stage}`, { engine: engineName(engine) }));
    });
    if (!isCurrent()) return;

    if (!resp.ok) {
      el.setAttribute(ATTR_STATE, 'error');
      wrap.setAttribute('data-status', 'error');
      if (
        !isHoverSingle && resp.modelFailure && isLocalModelId(engine) &&
        engine === resolveEngineForScene(this.settings, 'page')
      ) {
        this.pausedModel = { failure: resp, wrap, target: el };
      }
      this.showStatus(wrap, () => failureText(engine, resp));
      wrap.onclick = (ev) => {
        ev.stopPropagation();
        if (!isCurrent()) return;
        if (isHoverSingle) {
          void this.translateElement(el, this.generation, true);
        } else if (this.pausedModel?.wrap === wrap) {
          this.resumePage();
        } else {
          el.setAttribute(ATTR_STATE, 'pending');
          this.enqueueElement(el);
        }
      };
      return;
    }

    this.statusText.delete(wrap);
    const translated = resp.data.translatedText.trim();
    if (!translated || translated === text) {
      wrap.remove();
      el.setAttribute(ATTR_STATE, 'done');
      return;
    }

    wrap.setAttribute('data-status', 'done');
    wrap.textContent = translated;
    wrap.onclick = () => {
      if (this.settings.bilingualBlurMode) {
        wrap!.classList.toggle('inktrans-revealed');
      }
    };
    el.classList.add('inktrans-origin-dim');
    el.setAttribute(ATTR_STATE, 'done');
    this.translatedCount += 1;
  }

  // 响应回来时元素、译文容器和请求令牌必须仍然对应，否则丢弃结果
  private isResultStillValid(
    el: HTMLElement,
    wrap: HTMLElement,
    token: number,
    gen: number,
    isHoverSingle: boolean,
  ): boolean {
    if (!isHoverSingle && (!this.active || gen !== this.generation)) return false;
    if (!el.isConnected || !wrap.isConnected || wrap.parentElement !== el) return false;
    return this.elementTokens.get(el) === token;
  }
}
