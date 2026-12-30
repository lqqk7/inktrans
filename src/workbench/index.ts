import { localizeRuntimeText } from '../i18n/runtime.js';
import { WORKBENCH_MESSAGES } from '../i18n/workbench.js';
import { applyDomTranslations, createTranslator, resolveLocale, type ResolvedLocale } from '../shared/i18n.js';
import { languageDisplayName, LANGUAGES } from '../shared/languages.js';
import type {
  AppStateResponse,
  StreamPortClientMessage,
  StreamPortServerMessage,
} from '../shared/messages.js';
import { getEngineDisplayName, getLocalModelSpec, LOCAL_TRANSLATION_MODELS } from '../shared/models.js';
import { normalizeDomain, resolveDomainPolicy, resolveEngineForScene } from '../shared/rules.js';
import { DEFAULT_SETTINGS, getSettings, mergeSettings, STORAGE_KEYS } from '../shared/storage.js';
import type {
  AllModelsStatus,
  BilingualStyle,
  EngineId,
  HistoryItem,
  InkTransSettings,
  LocalTranslationModelId,
  TranslateResult,
} from '../shared/types.js';

const isEmbedded = new URLSearchParams(window.location.search).get('embedded') === '1';
if (isEmbedded) {
  document.body.classList.add('embedded');
}

let settings: InkTransSettings = { ...DEFAULT_SETTINGS };
let allModelsStatus: AllModelsStatus | null = null;
let history: HistoryItem[] = [];
let currentPageHostname = '';
let currentSiteRuleName: string | null = null;
let selectedWorkbenchEngine: EngineId = 'chrome';

let activeRequestId: string | null = null;
let streamPort: chrome.runtime.Port | null = null;

let locale: ResolvedLocale = resolveLocale(undefined);
const t = createTranslator(WORKBENCH_MESSAGES, () => locale);

/** 文案可延迟求值，切换界面语言时重新计算。 */
type Text = string | (() => string);
const resolveText = (v: Text) => (typeof v === 'function' ? v() : v);

let outputState: { text: Text; meta: Text; isEmpty: boolean } = {
  text: () => t('output.placeholder'),
  meta: () => t('output.waiting'),
  isEmpty: true,
};
let pageTranslateActive = false;

interface BenchRow {
  engine: EngineId;
  ok: boolean;
  durationMs?: number;
  tokensPerSec?: number;
  text: string;
}
let benchState: {
  total: number;
  skipped: LocalTranslationModelId[];
  rows: BenchRow[];
} | null = null;

function langName(code: string): string {
  return languageDisplayName(code, locale);
}

/** 引擎展示名：Chrome 原生走文案表；本地模型若有英文短名（models.ts 补充中）则用之。 */
function engineName(engine: EngineId): string {
  if (engine === 'chrome') return t('engine.chrome');
  if (engine === 'local-openai') {
    return getEngineDisplayName('local-openai', locale, settings.localOpenAi?.model);
  }
  const spec = getLocalModelSpec(engine);
  if (locale === 'en') {
    return (spec as unknown as { shortLabelEn?: string }).shortLabelEn ?? spec.shortLabel;
  }
  return spec.shortLabel;
}

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el;
}

async function sendBg<T>(msg: Record<string, unknown>): Promise<T> {
  const resp = (await chrome.runtime.sendMessage(msg)) as
    | { ok: true; data: T }
    | { ok: false; error: string };
  if (!resp || !resp.ok) {
    throw new Error(resp?.error ? localizeRuntimeText(resp.error, locale) : t('error.requestFailed'));
  }
  return resp.data;
}

function escapeHtml(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function populateLanguageSelects() {
  const srcSelect = $('sel-source-lang') as HTMLSelectElement;
  const tgtSelect = $('sel-target-lang') as HTMLSelectElement;
  const prevSrc = srcSelect.value;
  const prevTgt = tgtSelect.value;
  srcSelect.innerHTML = `<option value="auto">${escapeHtml(t('lang.auto'))}</option>`;
  tgtSelect.innerHTML = '';
  for (const lang of LANGUAGES) {
    const name = langName(lang.code);
    const label = name === lang.nativeName ? name : `${name} (${lang.nativeName})`;
    const opt = `<option value="${lang.code}">${escapeHtml(label)}</option>`;
    srcSelect.insertAdjacentHTML('beforeend', opt);
    tgtSelect.insertAdjacentHTML('beforeend', opt);
  }
  if (prevSrc) srcSelect.value = prevSrc;
  if (prevTgt) tgtSelect.value = prevTgt;
}

function renderEngineSelector() {
  const sel = $('sel-workbench-engine') as HTMLSelectElement;
  const enabled = new Set(settings.enabledLocalModels);
  const opts: string[] = [
    `<option value="chrome">${escapeHtml(engineName('chrome') + t('engine.chromeTag'))}</option>`,
  ];
  for (const m of LOCAL_TRANSLATION_MODELS) {
    if (enabled.has(m.id) || selectedWorkbenchEngine === m.id) {
      const st = allModelsStatus?.models[m.id];
      const tag =
        st?.state === 'ready'
          ? t('engine.state.ready')
          : st?.state === 'loading'
            ? t('engine.state.loading')
            : st?.state === 'downloading'
              ? t('engine.state.downloading')
              : st?.state === 'error'
                ? t('engine.state.error')
                : st?.cached
                  ? t('engine.state.cached')
                  : t('engine.state.missing');
      opts.push(`<option value="${m.id}">${escapeHtml(engineName(m.id) + tag)}</option>`);
    }
  }
  if (settings.localOpenAi?.enabled || selectedWorkbenchEngine === 'local-openai') {
    opts.push(
      `<option value="local-openai">${escapeHtml(getEngineDisplayName('local-openai', locale, settings.localOpenAi?.model))}</option>`,
    );
  }
  sel.innerHTML = opts.join('');
  sel.value = selectedWorkbenchEngine;
}

let currentSubtitleCounts = { total: 0, translated: 0 };

function renderQuickPanel() {
  ($('sel-source-lang') as HTMLSelectElement).value = settings.sourceLang;
  ($('sel-target-lang') as HTMLSelectElement).value = settings.targetLang;
  ($('sel-bilingual-style') as HTMLSelectElement).value = settings.bilingualStyle;
  ($('chk-bilingual-blur') as HTMLInputElement).checked = Boolean(settings.bilingualBlurMode);
  ($('chk-subtitle-enabled') as HTMLInputElement).checked = settings.subtitleEnabled !== false;
  ($('chk-hover-translate') as HTMLInputElement).checked = settings.hoverTranslateEnabled !== false;
  ($('chk-selection') as HTMLInputElement).checked = settings.selectionPopupEnabled;

  const hasSubs = currentSubtitleCounts.total > 0;
  $('quick-sub-status').textContent = hasSubs
    ? t('quick.subExportReady', {
        total: currentSubtitleCounts.total,
        done: currentSubtitleCounts.translated,
      })
    : t('quick.subExportNone');
  ($('btn-export-sub-srt') as HTMLButtonElement).disabled = !hasSubs;
  ($('btn-export-sub-md') as HTMLButtonElement).disabled = !hasSubs;

  const label = $('current-domain-label');
  const btnAlways = $('btn-domain-always') as HTMLButtonElement;
  const btnNever = $('btn-domain-never') as HTMLButtonElement;
  const btnReset = $('btn-domain-reset') as HTMLButtonElement;

  if (!currentPageHostname) {
    label.textContent = t('quick.unsupported');
    btnAlways.disabled = true;
    btnNever.disabled = true;
    btnReset.disabled = true;
  } else {
    const policy = resolveDomainPolicy(currentPageHostname, settings);
    const text =
      policy === 'always'
        ? t('quick.policy.always')
        : policy === 'never'
          ? t('quick.policy.never')
          : t('quick.policy.default');
    const rule = currentSiteRuleName ? t('quick.matchedRule', { name: currentSiteRuleName }) : '';
    label.textContent = t('quick.domainLabel', { host: currentPageHostname, policy: text, rule });
    btnAlways.disabled = false;
    btnNever.disabled = false;
    btnReset.disabled = policy === 'default';
  }
}

function renderHistory() {
  $('history-count').textContent = t('history.count', { n: history.length });
  const box = $('history-list');
  if (!history.length) {
    box.innerHTML = `<div class="muted small">${escapeHtml(t('history.empty'))}</div>`;
    return;
  }
  box.innerHTML = '';
  for (const item of history) {
    const el = document.createElement('div');
    el.className = 'history-item';
    const srcName = langName(item.sourceLang);
    const tgtName = langName(item.targetLang);
    el.innerHTML = `
      <div class="history-src">${escapeHtml(item.sourceText)}</div>
      <div class="history-tgt">${escapeHtml(item.translatedText)}</div>
      <div class="history-meta">
        <span>${escapeHtml(srcName)} → ${escapeHtml(tgtName)} · ${escapeHtml(engineName(item.engine))}</span>
        <span>${escapeHtml(String(item.durationMs))} ms</span>
      </div>
    `;
    el.addEventListener('click', () => {
      ($('input-source') as HTMLTextAreaElement).value = item.sourceText;
      updateCharCount();
      setOutput(
        item.translatedText,
        () =>
          `${langName(item.sourceLang)} → ${langName(item.targetLang)} · ${engineName(item.engine)} · ${t('output.historyMeta')}`,
      );
      switchTab('translate');
    });
    box.appendChild(el);
  }
}

function setOutput(text: Text, meta: Text, isEmpty = false) {
  outputState = { text, meta, isEmpty };
  renderOutput();
}

function renderOutput() {
  const { isEmpty } = outputState;
  const text = resolveText(outputState.text);
  const outEl = $('output-text');
  outEl.textContent = text;
  outEl.classList.toggle('empty', isEmpty);
  $('output-meta').textContent = resolveText(outputState.meta);
  ($('btn-copy-output') as HTMLButtonElement).disabled = isEmpty || !text.trim();
}

function updateCharCount() {
  const len = ($('input-source') as HTMLTextAreaElement).value.length;
  $('char-count').textContent = t('input.charCount', { n: len });
}

function renderPageToggle() {
  $('btn-toggle-page').textContent = pageTranslateActive ? t('top.restorePage') : t('top.togglePage');
}

function renderBench() {
  if (!benchState) return;
  const box = $('bench-results');
  const { total, skipped, rows } = benchState;
  const skippedNote = skipped.length
    ? `<div class="muted small">${escapeHtml(
        t('bench.skipped', {
          models: skipped.map((id) => engineName(id)).join(t('bench.listSep')),
        }),
      )}</div>`
    : '';
  if (!rows.length) {
    box.innerHTML = `<div class="muted small">${escapeHtml(t('bench.running', { n: total }))}</div>${skippedNote}`;
    return;
  }
  box.innerHTML =
    skippedNote +
    rows
      .map((r) => {
        if (r.ok) {
          const speed = r.tokensPerSec ? ` · ${r.tokensPerSec} tok/s` : '';
          return `
        <div class="bench-row">
          <div class="bench-row-head">
            <span>${escapeHtml(engineName(r.engine))}</span>
            <span class="mono">${escapeHtml(String(r.durationMs))} ms${speed}</span>
          </div>
          <div class="bench-row-text">${escapeHtml(r.text)}</div>
        </div>
      `;
        }
        return `
        <div class="bench-row">
          <div class="bench-row-head"><span>${escapeHtml(engineName(r.engine))}</span><span>${escapeHtml(t('bench.failed'))}</span></div>
          <div class="bench-row-text muted">${escapeHtml(r.text)}</div>
        </div>
      `;
      })
      .join('');
}

/** 按当前 settings.uiLocale 刷新全部界面文案。 */
function applyLocale() {
  locale = resolveLocale(settings.uiLocale);
  document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';
  document.title = t('doc.title');
  applyDomTranslations(document, t as (key: string) => string);
  populateLanguageSelects();
  renderEngineSelector();
  renderQuickPanel();
  renderHistory();
  renderOutput();
  renderPageToggle();
  renderBench();
  updateCharCount();
}

function setTranslatingUI(busy: boolean) {
  $('btn-translate').classList.toggle('hidden', busy);
  $('btn-abort').classList.toggle('hidden', !busy);
}

function switchTab(name: string) {
  document.querySelectorAll<HTMLButtonElement>('.tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.tab === name);
  });
  document.querySelectorAll<HTMLElement>('.panel').forEach((p) => {
    p.classList.toggle('active', p.dataset.panel === name);
  });
}

function connectStreamPort() {
  if (streamPort) return;
  streamPort = chrome.runtime.connect({ name: 'inktrans-stream' });

  streamPort.onMessage.addListener((msg: StreamPortServerMessage) => {
    if (msg.type === 'MODEL_STATUS_EVENT' && msg.allModels) {
      allModelsStatus = msg.allModels;
      renderEngineSelector();
      return;
    }
    if (!('requestId' in msg) || msg.requestId !== activeRequestId) return;

    if (msg.type === 'STREAM_CHUNK') {
      setOutput(msg.accumulated, () => t('output.generating'));
    } else if (msg.type === 'STREAM_DONE') {
      const r: TranslateResult = msg.result;
      const speed = r.tokensPerSec ? ` · ${r.tokensPerSec} tok/s` : '';
      setOutput(
        r.translatedText,
        () =>
          `${langName(r.detectedSourceLang)} → ${langName(r.targetLang)} · ${engineName(r.engine)} · ${r.durationMs} ms${speed}`,
      );
      activeRequestId = null;
      setTranslatingUI(false);
      void refreshHistory();
    } else if (msg.type === 'STREAM_ERROR') {
      const rawError = msg.error;
      setOutput(
        () => t('output.failed', { error: localizeRuntimeText(rawError, locale) }),
        () => t('output.errorMeta'),
        true,
      );
      activeRequestId = null;
      setTranslatingUI(false);
    }
  });

  streamPort.onDisconnect.addListener(() => {
    streamPort = null;
    setTimeout(connectStreamPort, 500);
  });
}

async function refreshHistory() {
  try {
    history = await sendBg<HistoryItem[]>({ type: 'GET_HISTORY' });
    renderHistory();
  } catch {
    // ignore
  }
}

async function refreshPageToggleState() {
  try {
    const state = await sendBg<{
      active: boolean;
      supported: boolean;
      hostname?: string;
      siteRuleName?: string | null;
      subtitle?: { cueCount?: number; translatedCount?: number };
    }>({ type: 'GET_PAGE_TRANSLATE_STATE' });
    currentPageHostname = state.supported && state.hostname ? normalizeDomain(state.hostname) : '';
    currentSiteRuleName = state.siteRuleName ?? null;
    currentSubtitleCounts = {
      total: state.subtitle?.cueCount ?? 0,
      translated: state.subtitle?.translatedCount ?? 0,
    };
    renderQuickPanel();

    if (!isEmbedded) {
      const btn = $('btn-toggle-page') as HTMLButtonElement;
      btn.disabled = !state.supported;
      pageTranslateActive = Boolean(state.active);
      btn.classList.toggle('active', pageTranslateActive);
      renderPageToggle();
    }
  } catch {
    // ignore
  }
}

function triggerWorkbenchTranslate() {
  const inputEl = $('input-source') as HTMLTextAreaElement;
  const text = inputEl.value.trim();
  if (!text) return;

  connectStreamPort();
  const reqId = `panel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  activeRequestId = reqId;
  setTranslatingUI(true);
  const engine = selectedWorkbenchEngine;
  setOutput(
    () => t('output.translating'),
    () => t('output.inferring', { engine: engineName(engine) }),
  );

  const msg: StreamPortClientMessage = {
    type: 'STREAM_TRANSLATE',
    payload: {
      requestId: reqId,
      text,
      sourceLang: settings.sourceLang,
      targetLang: settings.targetLang,
      engine: selectedWorkbenchEngine,
      scene: 'panel',
      stream: true,
      saveHistory: true,
      useGlossary: true,
    },
  };
  streamPort?.postMessage(msg);
}

async function runBenchmarkComparison() {
  const sample =
    ($('input-source') as HTMLTextAreaElement).value.trim() ||
    "Shipping local translation models right inside Chrome sounds wild—until WebGPU makes them fly on your own laptop.";

  const box = $('bench-results');
  box.classList.remove('hidden');

  try {
    allModelsStatus = await sendBg<AllModelsStatus>({ type: 'MODEL_GET_ALL_STATUS' });
  } catch {
    // 沿用已有状态快照
  }
  // 只对比已下载/已加载的本地模型，未下载的跳过，避免对比时触发大体积下载
  const isCached = (id: LocalTranslationModelId) => {
    const st = allModelsStatus?.models[id];
    return Boolean(st?.cached) || st?.state === 'ready';
  };
  const readyLocal = settings.enabledLocalModels.filter(isCached);
  const skipped = settings.enabledLocalModels.filter((id) => !isCached(id));

  const enginesToCompare: EngineId[] = ['chrome', ...readyLocal];
  const state = { total: enginesToCompare.length, skipped, rows: [] as BenchRow[] };
  benchState = state;
  renderBench();

  for (const eng of enginesToCompare) {
    try {
      const res = await sendBg<TranslateResult>({
        type: 'TRANSLATE',
        payload: {
          requestId: `bench_${eng}_${Date.now()}`,
          text: sample,
          sourceLang: 'en',
          targetLang: 'zh',
          engine: eng,
          scene: 'panel',
          stream: false,
          saveHistory: false,
        },
      });
      state.rows.push({
        engine: eng,
        ok: true,
        durationMs: res.durationMs,
        tokensPerSec: res.tokensPerSec,
        text: res.translatedText,
      });
    } catch (err) {
      state.rows.push({
        engine: eng,
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    }
    // 若期间又发起了新一轮对比，旧一轮不再刷新界面
    if (benchState === state) renderBench();
  }
}

function bindEvents() {
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isEmbedded && window.parent !== window) {
      window.parent.postMessage({ type: 'INKTRANS_CLOSE_FLOAT' }, '*');
    }
  });

  document.querySelectorAll<HTMLButtonElement>('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      if (tab.dataset.tab) switchTab(tab.dataset.tab);
    });
  });

  $('sel-workbench-engine').addEventListener('change', (e) => {
    selectedWorkbenchEngine = (e.target as HTMLSelectElement).value as EngineId;
  });

  const openOpts = (section?: string) => {
    void sendBg({ type: 'OPEN_OPTIONS_PAGE', section });
  };
  $('btn-manage-models').addEventListener('click', () => openOpts('models'));
  $('btn-open-options-top').addEventListener('click', () => openOpts('models'));
  $('btn-open-options-models').addEventListener('click', () => openOpts('models'));
  $('btn-open-options-scenes').addEventListener('click', () => openOpts('scenes'));
  $('btn-open-pdf-reader').addEventListener('click', () => {
    void sendBg({ type: 'OPEN_PDF_READER' });
  });

  const exportSubtitles = async (format: 'srt' | 'md') => {
    try {
      const res = await sendBg<{ ok: boolean; content: string; filename: string }>({
        type: 'EXPORT_PAGE_SUBTITLES',
        format,
      });
      if (!res?.ok || !res.content) return;
      const blob = new Blob([res.content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.filename || `subtitles.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      // ignore export errors on unsupported tabs
    }
  };
  $('btn-export-sub-srt').addEventListener('click', () => void exportSubtitles('srt'));
  $('btn-export-sub-md').addEventListener('click', () => void exportSubtitles('md'));

  $('btn-toggle-page').addEventListener('click', async () => {
    try {
      await sendBg({ type: 'TOGGLE_PAGE_TRANSLATE' });
      await refreshPageToggleState();
    } catch (err) {
      setOutput(err instanceof Error ? err.message : String(err), () => t('output.pageFailedMeta'), true);
    }
  });

  $('sel-source-lang').addEventListener('change', async (e) => {
    settings = await sendBg<InkTransSettings>({
      type: 'UPDATE_SETTINGS',
      patch: { sourceLang: (e.target as HTMLSelectElement).value },
    });
  });
  $('sel-target-lang').addEventListener('change', async (e) => {
    settings = await sendBg<InkTransSettings>({
      type: 'UPDATE_SETTINGS',
      patch: { targetLang: (e.target as HTMLSelectElement).value },
    });
  });
  $('btn-swap-lang').addEventListener('click', async () => {
    if (settings.sourceLang === 'auto') return;
    const prevSrc = settings.sourceLang;
    const prevTgt = settings.targetLang;
    settings = await sendBg<InkTransSettings>({
      type: 'UPDATE_SETTINGS',
      patch: { sourceLang: prevTgt, targetLang: prevSrc },
    });
    renderQuickPanel();
  });

  const inputEl = $('input-source') as HTMLTextAreaElement;
  inputEl.addEventListener('input', updateCharCount);
  inputEl.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      triggerWorkbenchTranslate();
    }
  });
  $('btn-clear-input').addEventListener('click', () => {
    inputEl.value = '';
    updateCharCount();
    setOutput(
      () => t('output.placeholder'),
      () => t('output.waiting'),
      true,
    );
  });
  $('btn-translate').addEventListener('click', triggerWorkbenchTranslate);
  $('btn-abort').addEventListener('click', () => {
    if (activeRequestId && streamPort) {
      streamPort.postMessage({
        type: 'STREAM_ABORT',
        requestId: activeRequestId,
      } satisfies StreamPortClientMessage);
      activeRequestId = null;
      setTranslatingUI(false);
    }
  });
  $('btn-copy-output').addEventListener('click', async () => {
    const text = $('output-text').textContent ?? '';
    if (!text) return;
    await navigator.clipboard.writeText(text);
    const btn = $('btn-copy-output');
    btn.textContent = t('output.copied');
    setTimeout(() => {
      btn.textContent = t('output.copy');
    }, 1200);
  });

  $('btn-run-bench').addEventListener('click', () => void runBenchmarkComparison());

  // Quick domain controls
  const setDomainPolicy = async (policy: 'always' | 'never' | 'default') => {
    const host = normalizeDomain(currentPageHostname);
    if (!host) return;
    // 后台在写锁内读改写，只改本域名
    settings = await sendBg<InkTransSettings>({
      type: 'SET_DOMAIN_POLICY',
      domain: host,
      translate: policy,
    });
    renderQuickPanel();
  };
  $('btn-domain-always').addEventListener('click', () => void setDomainPolicy('always'));
  $('btn-domain-never').addEventListener('click', () => void setDomainPolicy('never'));
  $('btn-domain-reset').addEventListener('click', () => void setDomainPolicy('default'));

  $('sel-bilingual-style').addEventListener('change', async (e) => {
    settings = await sendBg<InkTransSettings>({
      type: 'UPDATE_SETTINGS',
      patch: { bilingualStyle: (e.target as HTMLSelectElement).value as BilingualStyle },
    });
  });
  $('chk-bilingual-blur').addEventListener('change', async (e) => {
    settings = await sendBg<InkTransSettings>({
      type: 'UPDATE_SETTINGS',
      patch: { bilingualBlurMode: (e.target as HTMLInputElement).checked },
    });
  });
  $('chk-subtitle-enabled').addEventListener('change', async (e) => {
    settings = await sendBg<InkTransSettings>({
      type: 'UPDATE_SETTINGS',
      patch: { subtitleEnabled: (e.target as HTMLInputElement).checked },
    });
  });
  $('chk-hover-translate').addEventListener('change', async (e) => {
    settings = await sendBg<InkTransSettings>({
      type: 'UPDATE_SETTINGS',
      patch: { hoverTranslateEnabled: (e.target as HTMLInputElement).checked },
    });
  });
  $('chk-selection').addEventListener('change', async (e) => {
    settings = await sendBg<InkTransSettings>({
      type: 'UPDATE_SETTINGS',
      patch: { selectionPopupEnabled: (e.target as HTMLInputElement).checked },
    });
  });

  $('btn-clear-history').addEventListener('click', async () => {
    history = await sendBg<HistoryItem[]>({ type: 'CLEAR_HISTORY' });
    renderHistory();
  });
}

async function init() {
  populateLanguageSelects();
  bindEvents();
  connectStreamPort();

  try {
    const state = await sendBg<AppStateResponse>({ type: 'GET_STATE' });
    settings = state.settings;
    allModelsStatus = state.allModelsStatus;
    history = state.history;
    selectedWorkbenchEngine = resolveEngineForScene(settings, 'panel');

    applyLocale();
    await refreshPageToggleState();
  } catch (err) {
    applyLocale();
    const error = err instanceof Error ? err.message : String(err);
    setOutput(
      () => t('output.initFailed', { error }),
      () => t('output.initFailedMeta'),
      true,
    );
  }

  // 设置页等其他入口改动设置后同步本地快照
  chrome.storage.onChanged.addListener((changes, area) => {
    const change = changes[STORAGE_KEYS.SETTINGS];
    if (area !== 'local' || !change?.newValue) return;
    const prevLocale = settings.uiLocale;
    settings = mergeSettings(change.newValue as Partial<InkTransSettings>);
    if (settings.uiLocale !== prevLocale) {
      applyLocale();
      return;
    }
    renderEngineSelector();
    renderQuickPanel();
  });
}

void init();
