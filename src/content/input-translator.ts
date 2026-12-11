import { getLanguageDef, shouldSkipTranslation } from '../shared/languages.js';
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

export class InputTranslator {
  private settings: InkTransSettings;
  private spaceTimestamps: number[] = [];
  private busy = false;
  private toastEl: HTMLDivElement | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(settings: InkTransSettings) {
    this.settings = settings;
    this.bindListeners();
  }

  public updateSettings(next: InkTransSettings) {
    this.settings = next;
  }

  private isEligibleTarget(el: Element | null): el is HTMLElement {
    if (!(el instanceof HTMLElement)) return false;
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
    el.focus();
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

  private showToast(anchor: HTMLElement, text: string, isError = false) {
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
    this.toastEl.textContent = text;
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
    let raw = this.getEditableText(el);
    if (stripTrailingSpaces) {
      raw = raw.replace(/[ \u00a0]{1,3}$/, '');
    }
    const text = raw.trim();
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
    const tgtName = getLanguageDef(targetLang).nameZh;
    this.showToast(el, matchedPageLang ? `墨译（匹配页面语言）→ ${tgtName}...` : `墨译 → ${tgtName}...`);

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
        throw new Error(resp?.error || '翻译失败');
      }

      const translated = resp.data.translatedText.trim();
      if (translated) {
        this.setEditableText(el, translated);
        const speed = resp.data.tokensPerSec ? ` · ${resp.data.tokensPerSec} tok/s` : '';
        const tag = matchedPageLang ? '已按页面语言译为' : '已译为';
        this.showToast(el, `${tag}${tgtName} (${resp.data.durationMs}ms${speed})`);
      }
    } catch (err) {
      this.showToast(
        el,
        `翻译失败：${err instanceof Error ? err.message : String(err)}`,
        true,
      );
    } finally {
      this.busy = false;
    }
  }
}
