import { getLanguageDef, LANGUAGES } from '../shared/languages.js';
import type {
  AppStateResponse,
  StreamPortClientMessage,
  StreamPortServerMessage,
} from '../shared/messages.js';
import {
  CHROME_BUILTIN_SPEC,
  getEngineDisplayName,
  LOCAL_TRANSLATION_MODELS,
} from '../shared/models.js';
import { normalizeDomain, resolveDomainPolicy, resolveEngineForScene } from '../shared/rules.js';
import { DEFAULT_SETTINGS } from '../shared/storage.js';
import type {
  AllModelsStatus,
  BilingualStyle,
  EngineId,
  HistoryItem,
  InkTransSettings,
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
    throw new Error(resp?.error || '请求失败');
  }
  return resp.data;
}

function escapeHtml(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function populateLanguageSelects() {
  const srcSelect = $('sel-source-lang') as HTMLSelectElement;
  const tgtSelect = $('sel-target-lang') as HTMLSelectElement;
  srcSelect.innerHTML = '<option value="auto">自动检测</option>';
  tgtSelect.innerHTML = '';
  for (const lang of LANGUAGES) {
    const label = `${lang.nameZh} (${lang.nativeName})`;
    srcSelect.insertAdjacentHTML('beforeend', `<option value="${lang.code}">${label}</option>`);
    tgtSelect.insertAdjacentHTML('beforeend', `<option value="${lang.code}">${label}</option>`);
  }
}

function renderEngineSelector() {
  const sel = $('sel-workbench-engine') as HTMLSelectElement;
  const enabled = new Set(settings.enabledLocalModels);
  const opts: string[] = [
    `<option value="chrome">${CHROME_BUILTIN_SPEC.shortLabel}（极速 · 0 MB）</option>`,
  ];
  for (const m of LOCAL_TRANSLATION_MODELS) {
    if (enabled.has(m.id) || selectedWorkbenchEngine === m.id) {
      const st = allModelsStatus?.models[m.id];
      const tag =
        st?.state === 'ready'
          ? '（已加载）'
          : st?.state === 'loading'
            ? '（加载中）'
            : st?.state === 'downloading'
              ? '（下载中）'
              : st?.cached
                ? '（未加载）'
                : '（未下载）';
      opts.push(`<option value="${m.id}">${m.shortLabel}${tag}</option>`);
    }
  }
  sel.innerHTML = opts.join('');
  sel.value = selectedWorkbenchEngine;
}

function renderQuickPanel() {
  ($('sel-source-lang') as HTMLSelectElement).value = settings.sourceLang;
  ($('sel-target-lang') as HTMLSelectElement).value = settings.targetLang;
  ($('sel-bilingual-style') as HTMLSelectElement).value = settings.bilingualStyle;
  ($('chk-subtitle-enabled') as HTMLInputElement).checked = settings.subtitleEnabled !== false;
  ($('chk-hover-translate') as HTMLInputElement).checked = settings.hoverTranslateEnabled !== false;
  ($('chk-selection') as HTMLInputElement).checked = settings.selectionPopupEnabled;

  const label = $('current-domain-label');
  const btnAlways = $('btn-domain-always') as HTMLButtonElement;
  const btnNever = $('btn-domain-never') as HTMLButtonElement;
  const btnReset = $('btn-domain-reset') as HTMLButtonElement;

  if (!currentPageHostname) {
    label.textContent = '当前页面不支持域名规则';
    btnAlways.disabled = true;
    btnNever.disabled = true;
    btnReset.disabled = true;
  } else {
    const policy = resolveDomainPolicy(currentPageHostname, settings);
    const text =
      policy === 'always' ? '始终自动翻译' : policy === 'never' ? '永不自动翻译' : '默认手动';
    const rule = currentSiteRuleName ? ` · 命中「${currentSiteRuleName}」规则` : '';
    label.textContent = `${currentPageHostname}（${text}${rule}）`;
    btnAlways.disabled = false;
    btnNever.disabled = false;
    btnReset.disabled = policy === 'default';
  }
}

function renderHistory() {
  $('history-count').textContent = `共 ${history.length} 条本地记录`;
  const box = $('history-list');
  if (!history.length) {
    box.innerHTML = '<div class="muted small">暂无翻译记录</div>';
    return;
  }
  box.innerHTML = '';
  for (const item of history) {
    const el = document.createElement('div');
    el.className = 'history-item';
    const srcName = getLanguageDef(item.sourceLang).nameZh;
    const tgtName = getLanguageDef(item.targetLang).nameZh;
    el.innerHTML = `
      <div class="history-src">${escapeHtml(item.sourceText)}</div>
      <div class="history-tgt">${escapeHtml(item.translatedText)}</div>
      <div class="history-meta">
        <span>${srcName} → ${tgtName} · ${escapeHtml(getEngineDisplayName(item.engine))}</span>
        <span>${item.durationMs} ms</span>
      </div>
    `;
    el.addEventListener('click', () => {
      ($('input-source') as HTMLTextAreaElement).value = item.sourceText;
      $('char-count').textContent = `${item.sourceText.length} 字`;
      setOutput(
        item.translatedText,
        `${srcName} → ${tgtName} · ${getEngineDisplayName(item.engine)} · 历史记录`,
      );
      switchTab('translate');
    });
    box.appendChild(el);
  }
}

function setOutput(text: string, meta: string, isEmpty = false) {
  const outEl = $('output-text');
  outEl.textContent = text;
  outEl.classList.toggle('empty', isEmpty);
  $('output-meta').textContent = meta;
  ($('btn-copy-output') as HTMLButtonElement).disabled = isEmpty || !text.trim();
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
      setOutput(msg.accumulated, '正在本地生成...');
    } else if (msg.type === 'STREAM_DONE') {
      const r: TranslateResult = msg.result;
      const srcName = getLanguageDef(r.detectedSourceLang).nameZh;
      const tgtName = getLanguageDef(r.targetLang).nameZh;
      const speed = r.tokensPerSec ? ` · ${r.tokensPerSec} tok/s` : '';
      setOutput(
        r.translatedText,
        `${srcName} → ${tgtName} · ${getEngineDisplayName(r.engine)} · ${r.durationMs} ms${speed}`,
      );
      activeRequestId = null;
      setTranslatingUI(false);
      void refreshHistory();
    } else if (msg.type === 'STREAM_ERROR') {
      setOutput(`翻译失败：${msg.error}`, '发生错误', true);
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
    }>({ type: 'GET_PAGE_TRANSLATE_STATE' });
    currentPageHostname = state.supported && state.hostname ? normalizeDomain(state.hostname) : '';
    currentSiteRuleName = state.siteRuleName ?? null;
    renderQuickPanel();

    if (!isEmbedded) {
      const btn = $('btn-toggle-page') as HTMLButtonElement;
      btn.disabled = !state.supported;
      btn.classList.toggle('active', Boolean(state.active));
      btn.textContent = state.active ? '还原原文' : '翻译本页';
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
  setOutput('正在翻译...', `${getEngineDisplayName(selectedWorkbenchEngine)} 本地推理中...`);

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

  const enginesToCompare: EngineId[] = ['chrome', ...settings.enabledLocalModels];
  const rows: string[] = [];
  box.innerHTML = `<div class="muted small">正在依次测试 ${enginesToCompare.length} 个已启用模型...</div>`;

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
      const speed = res.tokensPerSec ? ` · ${res.tokensPerSec} tok/s` : '';
      rows.push(`
        <div class="bench-row">
          <div class="bench-row-head">
            <span>${escapeHtml(getEngineDisplayName(eng))}</span>
            <span class="mono">${res.durationMs} ms${speed}</span>
          </div>
          <div class="bench-row-text">${escapeHtml(res.translatedText)}</div>
        </div>
      `);
    } catch (err) {
      rows.push(`
        <div class="bench-row">
          <div class="bench-row-head"><span>${escapeHtml(getEngineDisplayName(eng))}</span><span>失败</span></div>
          <div class="bench-row-text muted">${escapeHtml(err instanceof Error ? err.message : String(err))}</div>
        </div>
      `);
    }
    box.innerHTML = rows.join('');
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

  $('btn-toggle-page').addEventListener('click', async () => {
    try {
      await sendBg({ type: 'TOGGLE_PAGE_TRANSLATE' });
      await refreshPageToggleState();
    } catch (err) {
      setOutput(err instanceof Error ? err.message : String(err), '无法翻译当前页', true);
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
  inputEl.addEventListener('input', () => {
    $('char-count').textContent = `${inputEl.value.length} 字`;
  });
  inputEl.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      triggerWorkbenchTranslate();
    }
  });
  $('btn-clear-input').addEventListener('click', () => {
    inputEl.value = '';
    $('char-count').textContent = '0 字';
    setOutput('译文将在此显示', '等待输入', true);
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
    btn.textContent = '已复制';
    setTimeout(() => {
      btn.textContent = '复制';
    }, 1200);
  });

  $('btn-run-bench').addEventListener('click', () => void runBenchmarkComparison());

  // Quick domain controls
  const setDomainPolicy = async (policy: 'always' | 'never' | 'default') => {
    if (!currentPageHostname) return;
    const host = normalizeDomain(currentPageHostname);
    const always = (settings.alwaysTranslateDomains ?? []).filter((d) => normalizeDomain(d) !== host);
    const never = (settings.neverTranslateDomains ?? []).filter((d) => normalizeDomain(d) !== host);
    if (policy === 'always') always.push(host);
    if (policy === 'never') never.push(host);
    settings = await sendBg<InkTransSettings>({
      type: 'UPDATE_SETTINGS',
      patch: { alwaysTranslateDomains: always, neverTranslateDomains: never },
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

    renderEngineSelector();
    renderQuickPanel();
    renderHistory();
    await refreshPageToggleState();
  } catch (err) {
    setOutput(
      `初始化失败：${err instanceof Error ? err.message : String(err)}`,
      '初始化异常',
      true,
    );
  }
}

void init();
