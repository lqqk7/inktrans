import { localizeRuntimeText } from '../i18n/runtime.js';
import { langName, t, contentLocale } from '../i18n/content.js';
import { shouldSkipTranslation } from '../shared/languages.js';
import { resolveEngineForScene, resolveInputTargetLanguage } from '../shared/rules.js';
import type { InkTransSettings, TranslateResult } from '../shared/types.js';

const TRIPLE_SPACE_WINDOW_MS = 650;
const IGNORED_INPUT_TYPES = new Set([
  'password',
  'email',
  'number',
  'date',
  'time',
  'datetime-local',
  'month',
  'week',
  'color',
  'range',
  'checkbox',
  'radio',
  'file',
  'hidden',
  'submit',
  'button',
  'reset',
]);

// 代码编辑器容器：在这些编辑器内不触发输入翻译
const CODE_EDITOR_SELECTOR = [
  '.cm-editor',
  '.CodeMirror',
  '.monaco-editor',
  '.ace_editor',
  '[data-mode-id]',
  '.code-editor',
].join(',');

const TRAILING_SPACES_RE = /[ \u00a0]{1,3}$/;

/**
 * 判断文本看起来是否像代码/Markdown 代码块（围栏或行首缩进）。
 */
export function looksLikeCode(text: string): boolean {
  return /```|~~~/.test(text) || /^(?:\t| {2,})\S/m.test(text);
}

/**
 * 三连空格触发判定：光标必须在文本末尾，前两次空格紧贴在末尾，
 * 且当前行除空格外不能为空（行首缩进不触发）。
 * textBeforeCaret 为第三次空格插入前、光标之前的文本。
 */
export function isTripleSpaceAtEnd(textBeforeCaret: string, textAfterCaret: string): boolean {
  if (textAfterCaret.length > 0) return false;
  if (!/[ \u00a0]{2}$/.test(textBeforeCaret)) return false;
  const lastLine = textBeforeCaret.slice(textBeforeCaret.lastIndexOf('\n') + 1);
  if (!lastLine.replace(/[ \u00a0\t]/g, '')) return false;
  // 只看当前行缩进与是否处于未闭合的代码围栏内，避免前文某行缩进就让整框失效
  const fences = textBeforeCaret.match(/^(?:```|~~~)/gm)?.length ?? 0;
  if (fences % 2 === 1) return false;
  return !looksLikeCode(lastLine);
}

export class InputTranslator {
  private settings: InkTransSettings;
  private spaceTimestamps: number[] = [];
  private busy = false;
  private toastEl: HTMLDivElement | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private toastRender: (() => string) | null = null;

  constructor(settings: InkTransSettings) {
    this.settings = settings;
    this.bindListeners();
  }

  public updateSettings(next: InkTransSettings) {
    this.settings = next;
    // 提示显示期间切换界面语言时，按新语言重绘
    if (this.toastRender && this.toastEl?.style.opacity === '1') {
      this.toastEl.textContent = this.toastRender();
    }
  }

  private isEligibleTarget(el: Element | null): el is HTMLElement {
    if (!(el instanceof HTMLElement)) return false;
    if (el.closest(CODE_EDITOR_SELECTOR)) return false;
    if (el.tagName === 'TEXTAREA') return !(el as HTMLTextAreaElement).readOnly && !(el as HTMLTextAreaElement).disabled;
    if (el.tagName === 'INPUT') {
      const input = el as HTMLInputElement;
      if (input.readOnly || input.disabled) return false;
      return !IGNORED_INPUT_TYPES.has((input.type || 'text').toLowerCase());
    }
    return el.isContentEditable;
  }

  private getEditableText(el: HTMLElement): string {
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      return (el as HTMLInputElement | HTMLTextAreaElement).value;
    }
    return el.innerText || el.textContent || '';
  }

  private setEditableText(el: HTMLElement, nextText: string) {
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      const proto =
        el.tagName === 'TEXTAREA'
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
      if (descriptor?.set) {
        descriptor.set.call(el, nextText);
      } else {
        (el as HTMLInputElement | HTMLTextAreaElement).value = nextText;
      }
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: nextText, inputType: 'insertReplacementText' }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }

    // ContentEditable (X/Twitter Draft.js, Lexical, GitHub, etc.)
    // 调用方已确认焦点仍在 el 内，这里不主动 focus 抢焦点
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    const inserted = document.execCommand('insertText', false, nextText);
    if (!inserted) {
      el.textContent = nextText;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: nextText }));
    }
  }

  // 取光标前后的文本；光标不在元素内或存在选区时返回 null
  private getCaretSplit(el: HTMLElement): { before: string; after: string } | null {
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      const field = el as HTMLInputElement | HTMLTextAreaElement;
      const start = field.selectionStart;
      const end = field.selectionEnd;
      if (start === null || end === null || start !== end) return null;
      return { before: field.value.slice(0, start), after: field.value.slice(start) };
    }
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null;
    const caret = sel.getRangeAt(0);
    if (!el.contains(caret.startContainer)) return null;
    // contenteditable 的行通常是块级子元素，Range 文本不含换行，故从光标所在块的开头取“当前行”
    let block: Node = el;
    const caretNode = caret.startContainer;
    for (
      let cur = caretNode instanceof HTMLElement ? caretNode : caretNode.parentElement;
      cur && cur !== el;
      cur = cur.parentElement
    ) {
      const display = getComputedStyle(cur).display;
      if (!display.startsWith('inline') && display !== 'contents') {
        block = cur;
        break;
      }
    }
    const beforeRange = document.createRange();
    beforeRange.selectNodeContents(block);
    beforeRange.setEnd(caret.startContainer, caret.startOffset);
    const afterRange = document.createRange();
    afterRange.selectNodeContents(el);
    afterRange.setStart(caret.startContainer, caret.startOffset);
    return { before: beforeRange.toString(), after: afterRange.toString() };
  }

  private isFocusWithin(el: HTMLElement): boolean {
    const active = document.activeElement;
    return Boolean(active && (active === el || el.contains(active)));
  }

  private normalizeSnapshot(raw: string, stripTrailingSpaces: boolean): string {
    return stripTrailingSpaces ? raw.replace(TRAILING_SPACES_RE, '') : raw;
  }

  private showToast(anchor: HTMLElement, render: () => string, isError = false) {
    this.toastRender = render;
    if (!this.toastEl) {
      this.toastEl = document.createElement('div');
      this.toastEl.style.cssText = [
        'position:fixed',
        'z-index:2147483647',
        'padding:5px 10px',
        'border-radius:8px',
        'font-size:12px',
        'font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif',
        'box-shadow:0 4px 14px rgba(0,0,0,0.22)',
        'pointer-events:none',
        'transition:opacity 0.15s ease',
      ].join(';');
      document.documentElement.appendChild(this.toastEl);
    }

    const rect = anchor.getBoundingClientRect();
    const top = Math.max(8, rect.top - 34);
    const left = Math.min(window.innerWidth - 220, Math.max(8, rect.left));
    this.toastEl.style.top = `${top}px`;
    this.toastEl.style.left = `${left}px`;
    this.toastEl.style.background = isError ? '#c84b31' : '#191c24';
    this.toastEl.style.color = '#faf8f3';
    this.toastEl.textContent = render();
    this.toastEl.style.opacity = '1';

    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      if (this.toastEl) this.toastEl.style.opacity = '0';
    }, 2400);
  }

  private bindListeners() {
    document.addEventListener(
      'keydown',
      (e) => {
        if (!this.settings.inputTranslateEnabled) return;
        const target = document.activeElement;
        if (!this.isEligibleTarget(target)) return;

        // Alt+E shortcut for explicit input translation
        if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyE') {
          e.preventDefault();
          void this.translateInputElement(target, false);
          return;
        }

        // Triple space trigger
        if (!this.settings.inputTriggerTripleSpace) return;
        if (e.key === ' ' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing) {
          const now = Date.now();
          this.spaceTimestamps = this.spaceTimestamps.filter(
            (t) => now - t <= TRIPLE_SPACE_WINDOW_MS,
          );
          this.spaceTimestamps.push(now);

          if (this.spaceTimestamps.length >= 3) {
            this.spaceTimestamps = [];
            // 三次空格须连续出现在文本末尾、光标在末尾，且非缩进/代码内容
            const split = this.getCaretSplit(target);
            if (!split || !isTripleSpaceAtEnd(split.before, split.after)) return;
            e.preventDefault();
            void this.translateInputElement(target, true);
          }
        } else if (e.key !== 'Shift' && e.key !== 'Process') {
          this.spaceTimestamps = [];
        }
      },
      true,
    );
  }

  private async translateInputElement(el: HTMLElement, stripTrailingSpaces: boolean) {
    if (this.busy) return;
    // 发请求时的文本快照，回写前用于比对
    const snapshot = this.normalizeSnapshot(this.getEditableText(el), stripTrailingSpaces);
    const text = snapshot.trim();
    if (!text || shouldSkipTranslation(text)) return;

    this.busy = true;
    const pageSampleText = `${document.title || ''} ${(document.querySelector('h1, p')?.textContent || '').slice(0, 120)}`;
    const { targetLang, matchedPageLang } = resolveInputTargetLanguage({
      inputText: text,
      pageLangAttr: document.documentElement.lang,
      pageSampleText,
      settings: this.settings,
    });
    const engine = resolveEngineForScene(this.settings, 'input');
    this.showToast(el, () =>
      t(matchedPageLang ? 'input.translatingMatched' : 'input.translating', { lang: langName(targetLang) }),
    );

    try {
      const resp = (await chrome.runtime.sendMessage({
        type: 'TRANSLATE',
        payload: {
          requestId: `input_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          text,
          sourceLang: 'auto',
          targetLang,
          engine,
          scene: 'input',
          stream: false,
          saveHistory: true,
          useGlossary: true,
        },
      })) as { ok: true; data: TranslateResult } | { ok: false; error: string };

      if (!resp || !resp.ok) {
        // 保留原始错误，显示时按当前语言本地化
        throw new Error(resp?.error || '');
      }

      const translated = resp.data.translatedText.trim();
      if (translated) {
        // 等待期间元素被移除、内容被改动或焦点离开，则放弃回写
        const unchanged =
          el.isConnected &&
          this.isFocusWithin(el) &&
          this.normalizeSnapshot(this.getEditableText(el), stripTrailingSpaces) === snapshot;
        if (!unchanged) {
          this.showToast(el, () => t('input.contentChanged'), true);
          return;
        }
        this.setEditableText(el, translated);
        const speed = resp.data.tokensPerSec ? ` · ${resp.data.tokensPerSec} tok/s` : '';
        const stats = `${resp.data.durationMs}ms${speed}`;
        this.showToast(el, () =>
          t(matchedPageLang ? 'input.doneMatched' : 'input.done', { lang: langName(targetLang), stats }),
        );
      }
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      this.showToast(
        el,
        () =>
          raw
            ? t('common.translateFailedWith', { error: localizeRuntimeText(raw, contentLocale()) })
            : t('common.translateFailed'),
        true,
      );
    } finally {
      this.busy = false;
    }
  }
}
