import { setContentLocale } from '../i18n/content.js';
import { normalizeDomain, resolveDomainPolicy } from '../shared/rules.js';
import { DEFAULT_SETTINGS, mergeSettings, STORAGE_KEYS } from '../shared/storage.js';
import type { InkTransSettings } from '../shared/types.js';
import { FloatingPanel } from './floating-panel.js';
import { InputTranslator } from './input-translator.js';
import { PageTranslator } from './page-translator.js';
import { SelectionPopup } from './selection-popup.js';
import { SubtitleTranslator } from './subtitle-translator.js';

const SESSION_AUTO_KEY = 'inktrans_session_auto_translate';

let settings: InkTransSettings = { ...DEFAULT_SETTINGS };
// 上一次生效的站点策略，用于判断是否“变为 always”
let lastPolicy: ReturnType<typeof resolveDomainPolicy> | null = null;
const pageTranslator = new PageTranslator(settings);
const inputTranslator = new InputTranslator(settings);
const subtitleTranslator = new SubtitleTranslator(settings);

function togglePageWithSession(): { active: boolean; translatedCount: number } {
  const state = pageTranslator.toggle();
  floatingPanel.setPageActive(state.active);
  try {
    if (state.active) {
      sessionStorage.setItem(SESSION_AUTO_KEY, '1');
    } else {
      sessionStorage.removeItem(SESSION_AUTO_KEY);
    }
  } catch {
    // ignore restricted storage contexts
  }
  return state;
}

const floatingPanel = new FloatingPanel(settings, togglePageWithSession);
const selectionPopup = new SelectionPopup(settings, {
  onTogglePageTranslate: () => {
    togglePageWithSession();
  },
  onOpenFloatingPanel: () => {
    floatingPanel.open();
  },
});

function applySettings(next: InkTransSettings, isInitialLoad = false) {
  settings = next;
  // 先更新界面语言，各模块在 updateSettings 中据此刷新已构建的界面
  setContentLocale(next.uiLocale);
  pageTranslator.updateSettings(next);
  selectionPopup.updateSettings(next);
  inputTranslator.updateSettings(next);
  subtitleTranslator.updateSettings(next);
  floatingPanel.updateSettings(next);

  const policy = resolveDomainPolicy(location.hostname, next);
  const prevPolicy = lastPolicy;
  lastPolicy = policy;
  if (policy === 'never') {
    try {
      sessionStorage.removeItem(SESSION_AUTO_KEY);
    } catch {
      // ignore
    }
    if (isInitialLoad && pageTranslator.getState().active) {
      pageTranslator.restore();
      floatingPanel.setPageActive(false);
    }
    return;
  }

  if (policy === 'always') {
    // 仅初次加载或策略刚切换为 always 时自动开启；用户手动还原后不因其他设置广播而重开
    if ((isInitialLoad || prevPolicy !== 'always') && !pageTranslator.getState().active) {
      pageTranslator.start();
      floatingPanel.setPageActive(true);
    }
    return;
  }

  if (isInitialLoad && policy === 'default' && next.siteAutoContinueEnabled) {
    try {
      if (sessionStorage.getItem(SESSION_AUTO_KEY) === '1' && !pageTranslator.getState().active) {
        pageTranslator.start();
        floatingPanel.setPageActive(true);
      }
    } catch {
      // ignore
    }
  }
}

chrome.storage.local
  .get(STORAGE_KEYS.SETTINGS)
  .then((data) => {
    const saved = data[STORAGE_KEYS.SETTINGS] as Partial<InkTransSettings> | undefined;
    applySettings(mergeSettings(saved), true);
  })
  .catch(() => {});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'PAGE_MODEL_PROGRESS') {
    pageTranslator.onModelProgress(msg);
    return false;
  }

  if (msg.type === 'BROADCAST_SETTINGS' && msg.settings) {
    applySettings(mergeSettings(msg.settings as Partial<InkTransSettings>), false);
    return false;
  }

  if (msg.type === 'CONTENT_TOGGLE_PAGE_TRANSLATE') {
    const state = togglePageWithSession();
    sendResponse(state);
    return false;
  }

  if (msg.type === 'CONTENT_GET_PAGE_STATE') {
    sendResponse({
      ...pageTranslator.getState(),
      hostname: normalizeDomain(location.hostname),
      domainPolicy: resolveDomainPolicy(location.hostname, settings),
      floatingOpen: floatingPanel.getOpenState(),
      subtitle: subtitleTranslator.getState(),
    });
    return false;
  }

  if (msg.type === 'CONTENT_TOGGLE_SUBTITLE') {
    const enabled = subtitleTranslator.toggleForCurrentPage();
    sendResponse({ enabled });
    return false;
  }

  if (msg.type === 'CONTENT_EXPORT_SUBTITLES' && (msg.format === 'srt' || msg.format === 'md')) {
    sendResponse(subtitleTranslator.exportSubtitles(msg.format));
    return false;
  }

  if (msg.type === 'CONTENT_TOGGLE_FLOATING_PANEL') {
    const open = floatingPanel.toggle();
    sendResponse({ open });
    return false;
  }

  if (msg.type === 'CONTENT_OPEN_FLOATING_PANEL') {
    floatingPanel.open();
    sendResponse({ open: true });
    return false;
  }

  if (msg.type === 'CONTENT_TRANSLATE_SELECTION' && typeof msg.text === 'string') {
    selectionPopup.translateTextAtSelection(msg.text);
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
