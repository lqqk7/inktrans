import { shouldSkipTranslation } from '../shared/languages.js';
import { isLocalModelId } from '../shared/models.js';
import {
  matchCuratedSiteRule,
  resolveEngineForScene,
  type SiteRule,
} from '../shared/rules.js';
import type { BilingualStyle, InkTransSettings, TranslateResult } from '../shared/types.js';

const STYLE_ID = 'inktrans-page-styles';
const ATTR_MARKED = 'data-inktrans-marked';
const ATTR_STATE = 'data-inktrans-state'; // pending | loading | done | error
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

export class PageTranslator {
  private active = false;
  private settings: InkTransSettings;
  private siteRule: SiteRule | null;
  private candidateSelector: string;
  private intersectionObserver: IntersectionObserver | null = null;
  private mutationObserver: MutationObserver | null = null;
  private translatedCount = 0;
  private activeRequests = 0;
  private pendingQueue: HTMLElement[] = [];
  private generation = 0;
  private originalTitle: string | null = null;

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
    const styleChanged = next.bilingualStyle !== this.settings.bilingualStyle;
    const posChanged = next.bilingualPosition !== this.settings.bilingualPosition;
    this.settings = next;
    if (styleChanged) {
      this.applyStyleClass(next.bilingualStyle);
    }
    if (posChanged) {
      this.repositionExistingWraps();
    }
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

    if (this.settings.translatePageTitle) {
      void this.translateDocumentTitle(this.generation);
    }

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

    this.scanRoot(document.body);

    this.mutationObserver = new MutationObserver((mutations) => {
      if (!this.active) return;
      for (const m of mutations) {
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
    });

    this.mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }

  public restore() {
    this.active = false;
    this.generation += 1;
    this.pendingQueue = [];
    this.intersectionObserver?.disconnect();
    this.intersectionObserver = null;
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;

    if (this.originalTitle !== null) {
      document.title = this.originalTitle;
      this.originalTitle = null;
    }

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
      const parent = hitWrap.parentElement;
      hitWrap.remove();
      parent.removeAttribute(ATTR_MARKED);
      parent.removeAttribute(ATTR_STATE);
      parent.removeAttribute(ATTR_HOVER_ONLY);
      parent.classList.remove('inktrans-origin-dim');
      return true;
    }

    const block = this.findClosestTranslatableBlock(hit);
    if (!block) return false;

    const existingWrap = block.querySelector<HTMLElement>(`:scope > ${WRAP_TAG}`);
    if (existingWrap) {
      existingWrap.remove();
      block.removeAttribute(ATTR_MARKED);
      block.removeAttribute(ATTR_STATE);
      block.removeAttribute(ATTR_HOVER_ONLY);
      block.classList.remove('inktrans-origin-dim');
      return true;
    }

    this.ensureStyles();
    this.applyStyleClass(this.settings.bilingualStyle);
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
    const raw = document.title.trim();
    if (!raw || shouldSkipTranslation(raw)) return;
    this.originalTitle = document.title;

    try {
      const engine = resolveEngineForScene(this.settings, 'page');
      const resp = (await chrome.runtime.sendMessage({
        type: 'TRANSLATE',
        payload: {
          requestId: `title_${Date.now()}`,
          text: raw,
          sourceLang: this.settings.sourceLang,
          targetLang: this.settings.targetLang,
          engine,
          scene: 'page',
          stream: false,
          saveHistory: false,
          useGlossary: true,
        },
      })) as { ok: true; data: TranslateResult } | { ok: false; error: string };

      if (!this.active || gen !== this.generation) return;
      if (resp?.ok && resp.data.translatedText.trim() && resp.data.translatedText.trim() !== raw) {
        document.title = resp.data.translatedText.trim();
      }
    } catch {
      // ignore title translation errors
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
        color: initial;
        opacity: 1;
        font-size: 1.05em;
      }
    `;
    document.head.appendChild(style);
  }

  private applyStyleClass(style: BilingualStyle) {
    document.documentElement.setAttribute('data-inktrans-style', style);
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

  private async drainQueue() {
    const pageEngine = resolveEngineForScene(this.settings, 'page');
    const maxConcurrency = isLocalModelId(pageEngine) ? 1 : 4;
    while (this.active && this.activeRequests < maxConcurrency && this.pendingQueue.length > 0) {
      const el = this.pendingQueue.shift()!;
      if (!el.isConnected || el.getAttribute(ATTR_STATE) !== 'pending') continue;
      this.activeRequests += 1;
      this.translateElement(el, this.generation, false).finally(() => {
        this.activeRequests -= 1;
        void this.drainQueue();
      });
    }
  }

  private async translateElement(el: HTMLElement, gen: number, isHoverSingle: boolean) {
    const text = this.extractCleanText(el);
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
    wrap.textContent = '墨译中...';

    const scene = isHoverSingle ? 'selection' : 'page';
    const engine = resolveEngineForScene(this.settings, scene);

    try {
      const resp = (await chrome.runtime.sendMessage({
        type: 'TRANSLATE',
        payload: {
          requestId: `${scene}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          text,
          sourceLang: this.settings.sourceLang,
          targetLang: this.settings.targetLang,
          engine,
          scene,
          stream: false,
          saveHistory: false,
          useGlossary: true,
        },
      })) as { ok: true; data: TranslateResult } | { ok: false; error: string };

      if ((!isHoverSingle && (!this.active || gen !== this.generation)) || !el.isConnected) return;

      if (!resp || !resp.ok) {
        throw new Error(resp?.error || '翻译失败');
      }

      const translated = resp.data.translatedText.trim();
      if (!translated || translated === text) {
        wrap.remove();
        el.setAttribute(ATTR_STATE, 'done');
        return;
      }

      wrap.setAttribute('data-status', 'done');
      wrap.textContent = translated;
      el.classList.add('inktrans-origin-dim');
      el.setAttribute(ATTR_STATE, 'done');
      this.translatedCount += 1;
    } catch (err) {
      if ((!isHoverSingle && (!this.active || gen !== this.generation)) || !el.isConnected) return;
      el.setAttribute(ATTR_STATE, 'error');
      wrap.setAttribute('data-status', 'error');
      wrap.textContent = `翻译失败（点击重试）：${err instanceof Error ? err.message : String(err)}`;
      wrap.onclick = (ev) => {
        ev.stopPropagation();
        el.setAttribute(ATTR_STATE, 'pending');
        if (isHoverSingle) {
          void this.translateElement(el, this.generation, true);
        } else {
          this.enqueueElement(el);
        }
      };
    }
  }
}
