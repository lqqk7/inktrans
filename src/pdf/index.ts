import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import { PDF_MESSAGES } from '../i18n/pdf.js';
import { localizeRuntimeText } from '../i18n/runtime.js';
import { applyDomTranslations, createTranslator, resolveLocale, type ResolvedLocale } from '../shared/i18n.js';
import { languageDisplayName, LANGUAGES } from '../shared/languages.js';
import type { AppStateResponse } from '../shared/messages.js';
import {
  CHROME_BUILTIN_SPEC,
  getEngineDisplayName,
  LOCAL_TRANSLATION_MODELS,
} from '../shared/models.js';
import { mergePdfTextItemsToParagraphs, type PdfParagraph, type PdfRawTextItem } from '../shared/pdf-layout.js';
import { resolveEngineForScene } from '../shared/rules.js';
import { DEFAULT_SETTINGS } from '../shared/storage.js';
import type {
  AllModelsStatus,
  EngineId,
  InkTransSettings,
  TranslateResult,
} from '../shared/types.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('assets/pdf/pdf.worker.min.mjs');

let settings: InkTransSettings = { ...DEFAULT_SETTINGS };
let allModelsStatus: AllModelsStatus | null = null;
let uiLocale: ResolvedLocale = resolveLocale(settings.uiLocale);
const t = createTranslator(PDF_MESSAGES, () => uiLocale);

let pdfLoadingTask: PDFDocumentLoadingTask | null = null;
let pdfDoc: PDFDocumentProxy | null = null;
let pdfName = '';
let currentPage = 1;
let zoom = 1;
let selectedEngine: EngineId = 'chrome';
let selectedTargetLang = 'zh';
let viewMode: 'bilingual' | 'target-only' | 'blur' = 'bilingual';

// Per-page extracted paragraphs & cached translations
const pageParagraphs = new Map<number, PdfParagraph[]>();
const paraTranslations = new Map<string, { text: string; error?: string; status: 'pending' | 'loading' | 'done' | 'error' }>();

let busyTranslating = false;
let stopRequested = false;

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
    throw new Error(resp?.error || 'Request failed');
  }
  return resp.data;
}

function setStatus(text: string) {
  $('status-text').textContent = text;
}

function applyLocale() {
  uiLocale = resolveLocale(settings.uiLocale);
  document.documentElement.lang = uiLocale === 'en' ? 'en' : 'zh-CN';
  document.title = t('page.title');
  applyDomTranslations(document, (k) => t(k as keyof typeof PDF_MESSAGES));
  populateSelects();
  if (pdfDoc) renderParagraphList();
}

function populateSelects() {
  const engSel = $('sel-engine') as HTMLSelectElement;
  const enabled = new Set(settings.enabledLocalModels ?? []);
  const opts: string[] = [
    `<option value="chrome">${uiLocale === 'en' ? CHROME_BUILTIN_SPEC.shortLabelEn : CHROME_BUILTIN_SPEC.shortLabel}</option>`,
  ];
  for (const m of LOCAL_TRANSLATION_MODELS) {
    if (enabled.has(m.id) || selectedEngine === m.id) {
      const st = allModelsStatus?.models[m.id];
      const tag =
        st?.state === 'ready'
          ? uiLocale === 'en'
            ? ' (loaded)'
            : '（已加载）'
          : st?.cached
            ? uiLocale === 'en'
              ? ' (unloaded)'
              : '（未加载）'
            : '';
      opts.push(`<option value="${m.id}">${getEngineDisplayName(m.id, uiLocale)}${tag}</option>`);
    }
  }
  if (settings.localOpenAi?.enabled || selectedEngine === 'local-openai') {
    opts.push(
      `<option value="local-openai">${getEngineDisplayName('local-openai', uiLocale, settings.localOpenAi?.model)}</option>`,
    );
  }
  engSel.innerHTML = opts.join('');
  engSel.value = selectedEngine;

  const langSel = $('sel-target-lang') as HTMLSelectElement;
  langSel.innerHTML = '';
  for (const l of LANGUAGES) {
    const label = languageDisplayName(l.code, uiLocale);
    langSel.insertAdjacentHTML('beforeend', `<option value="${l.code}">${label}</option>`);
  }
  langSel.value = selectedTargetLang;
}

function updatePagerControls() {
  const hasDoc = Boolean(pdfDoc);
  const total = pdfDoc?.numPages ?? 0;
  $('page-indicator').textContent = hasDoc ? `${currentPage} / ${total}` : '- / -';
  ($('btn-prev') as HTMLButtonElement).disabled = !hasDoc || currentPage <= 1 || busyTranslating;
  ($('btn-next') as HTMLButtonElement).disabled = !hasDoc || currentPage >= total || busyTranslating;
  ($('btn-translate-page') as HTMLButtonElement).disabled = !hasDoc || busyTranslating;
  ($('btn-translate-all') as HTMLButtonElement).disabled = !hasDoc || busyTranslating;
  ($('btn-export-md') as HTMLButtonElement).disabled = !hasDoc;
  $('btn-stop').classList.toggle('hidden', !busyTranslating);
}

async function extractPageParagraphs(pageNum: number): Promise<PdfParagraph[]> {
  const cached = pageParagraphs.get(pageNum);
  if (cached) return cached;
  if (!pdfDoc) return [];

  const page = await pdfDoc.getPage(pageNum);
  const viewport = page.getViewport({ scale: 1 });
  const textContent = await page.getTextContent();
  const rawItems: PdfRawTextItem[] = [];
  for (const item of textContent.items) {
    if ('str' in item && typeof item.str === 'string') {
      const tx = item.transform as number[];
      rawItems.push({
        str: item.str,
        x: tx[4] ?? 0,
        y: tx[5] ?? 0,
        width: item.width ?? 0,
        height: item.height || Math.abs(tx[3] ?? 11),
        hasEOL: item.hasEOL,
      });
    }
  }
  const paragraphs = mergePdfTextItemsToParagraphs(rawItems, viewport.height, pageNum);
  pageParagraphs.set(pageNum, paragraphs);
  return paragraphs;
}

async function renderPage(pageNum: number) {
  if (!pdfDoc) return;
  currentPage = Math.max(1, Math.min(pdfDoc.numPages, pageNum));
  updatePagerControls();
  $('page-marker').classList.add('hidden');

  const page = await pdfDoc.getPage(currentPage);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const viewport = page.getViewport({ scale: zoom * 1.15 });
  const canvas = $('pdf-canvas') as HTMLCanvasElement;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = `${Math.floor(viewport.width)}px`;
  canvas.style.height = `${Math.floor(viewport.height)}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  await extractPageParagraphs(currentPage);
  renderParagraphList();
}

function renderParagraphList() {
  const list = $('para-list');
  list.setAttribute('data-mode', viewMode);
  const paragraphs = pageParagraphs.get(currentPage) ?? [];
  if (!paragraphs.length) {
    list.innerHTML = `<div class="empty-note">${t('status.emptyPage')}</div>`;
    return;
  }

  list.innerHTML = '';
  paragraphs.forEach((para, idx) => {
    const state = paraTranslations.get(para.id) ?? { text: '', status: 'pending' as const };
    const card = document.createElement('div');
    card.className = `para-card${para.isHeading ? ' heading' : ''}`;
    card.dataset.paraId = para.id;

    const srcEl = document.createElement('div');
    srcEl.className = 'para-src';
    srcEl.textContent = para.text;

    const tgtEl = document.createElement('div');
    tgtEl.className = `para-tgt${state.status === 'pending' || state.status === 'loading' ? ' pending' : ''}${state.status === 'error' ? ' error' : ''}`;
    tgtEl.textContent =
      state.status === 'done'
        ? state.text
        : state.status === 'loading'
          ? t('para.translating')
          : state.status === 'error'
            ? t('status.failed', { error: localizeRuntimeText(state.error, uiLocale) })
            : t('para.pending');
    tgtEl.addEventListener('click', (e) => {
      if (viewMode === 'blur') {
        e.stopPropagation();
        tgtEl.classList.toggle('revealed');
      }
    });

    const foot = document.createElement('div');
    foot.className = 'para-foot';
    const idxEl = document.createElement('span');
    idxEl.className = 'para-idx mono';
    idxEl.textContent = `#${idx + 1}`;

    const actions = document.createElement('div');
    actions.className = 'para-actions';

    const btnRetry = document.createElement('button');
    btnRetry.className = 'para-btn';
    btnRetry.textContent = t('para.retry');
    btnRetry.addEventListener('click', (e) => {
      e.stopPropagation();
      void translateSingleParagraph(para);
    });

    const btnCopy = document.createElement('button');
    btnCopy.className = 'para-btn';
    btnCopy.textContent = t('para.copy');
    btnCopy.addEventListener('click', async (e) => {
      e.stopPropagation();
      const latest = paraTranslations.get(para.id)?.text;
      if (!latest) return;
      await navigator.clipboard.writeText(latest).catch(() => {});
      btnCopy.textContent = t('para.copied');
      setTimeout(() => {
        btnCopy.textContent = t('para.copy');
      }, 1100);
    });

    const btnSave = document.createElement('button');
    btnSave.className = 'para-btn';
    btnSave.textContent = t('para.saveVocab');
    btnSave.addEventListener('click', async (e) => {
      e.stopPropagation();
      const latest = paraTranslations.get(para.id)?.text;
      if (!latest) return;
      await sendBg({
        type: 'VOCAB_ADD',
        item: {
          word: para.text.slice(0, 180),
          translation: latest.slice(0, 480),
          context: '',
          sourceLang: 'auto',
          targetLang: selectedTargetLang,
          pageTitle: `${pdfName} (P.${currentPage})`,
          pageUrl: '',
        },
      }).catch(() => {});
      btnSave.textContent = t('para.saved');
      setTimeout(() => {
        btnSave.textContent = t('para.saveVocab');
      }, 1200);
    });

    actions.append(btnRetry, btnCopy, btnSave);
    foot.append(idxEl, actions);

    card.append(srcEl, tgtEl, foot);
    card.addEventListener('click', () => {
      const marker = $('page-marker');
      const canvas = $('pdf-canvas') as HTMLCanvasElement;
      const h = parseFloat(canvas.style.height) || canvas.height;
      marker.style.top = `${Math.max(0, Math.round(para.topRatio * h) - 10)}px`;
      marker.classList.remove('hidden');
    });

    list.appendChild(card);
  });
}

async function translateSingleParagraph(para: PdfParagraph): Promise<void> {
  paraTranslations.set(para.id, { text: '', status: 'loading' });
  renderParagraphList();
  try {
    const res = await sendBg<TranslateResult>({
      type: 'TRANSLATE',
      payload: {
        requestId: `pdf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        text: para.text,
        sourceLang: 'auto',
        targetLang: selectedTargetLang,
        engine: selectedEngine,
        scene: 'panel',
        stream: false,
        saveHistory: false,
        useGlossary: true,
        contextHint: pdfName,
      },
    });
    paraTranslations.set(para.id, { text: res.translatedText, status: 'done' });
  } catch (err) {
    paraTranslations.set(para.id, {
      text: '',
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
    });
  }
  renderParagraphList();
}

async function translatePageNumber(pageNum: number, updateUi: boolean): Promise<void> {
  const paragraphs = await extractPageParagraphs(pageNum);
  if (!paragraphs.length) return;
  let done = 0;
  for (const para of paragraphs) {
    if (stopRequested) return;
    const existing = paraTranslations.get(para.id);
    if (existing?.status === 'done' && existing.text) {
      done += 1;
      continue;
    }
    paraTranslations.set(para.id, { text: '', status: 'loading' });
    if (updateUi && pageNum === currentPage) renderParagraphList();
    setStatus(t('status.translatingPage', { page: pageNum, done, total: paragraphs.length }));

    try {
      const res = await sendBg<TranslateResult>({
        type: 'TRANSLATE',
        payload: {
          requestId: `pdf_${pageNum}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          text: para.text,
          sourceLang: 'auto',
          targetLang: selectedTargetLang,
          engine: selectedEngine,
          scene: 'panel',
          stream: false,
          saveHistory: false,
          useGlossary: true,
          contextHint: pdfName,
        },
      });
      paraTranslations.set(para.id, { text: res.translatedText, status: 'done' });
    } catch (err) {
      paraTranslations.set(para.id, {
        text: '',
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
    done += 1;
    if (updateUi && pageNum === currentPage) renderParagraphList();
  }
}

async function openPdfBuffer(data: ArrayBuffer, name: string) {
  setStatus(t('status.loadingPdf'));
  try {
    if (pdfLoadingTask) {
      await pdfLoadingTask.destroy();
      pdfLoadingTask = null;
      pdfDoc = null;
    }
    pageParagraphs.clear();
    paraTranslations.clear();

    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(data) });
    pdfLoadingTask = loadingTask;
    pdfDoc = await loadingTask.promise;
    pdfName = name;
    currentPage = 1;
    $('pdf-filename').textContent = name;
    $('dropzone-wrap').classList.add('hidden');
    $('workspace').classList.remove('hidden');
    await renderPage(1);
    setStatus(t('status.loaded', { name, pages: pdfDoc.numPages }));
  } catch (err) {
    setStatus(t('status.failed', { error: err instanceof Error ? err.message : String(err) }));
  }
}

function exportBilingualMarkdown() {
  if (!pdfDoc) return;
  const lines: string[] = [`# ${pdfName}`, ''];
  for (let p = 1; p <= pdfDoc.numPages; p++) {
    const paras = pageParagraphs.get(p);
    if (!paras || !paras.length) continue;
    lines.push(`## Page ${p}`, '');
    for (const para of paras) {
      const tr = paraTranslations.get(para.id);
      if (para.isHeading) {
        lines.push(`### ${tr?.status === 'done' ? tr.text : para.text}`);
        if (tr?.status === 'done' && viewMode !== 'target-only') {
          lines.push(`> ${para.text}`);
        }
      } else {
        if (tr?.status === 'done') lines.push(tr.text);
        if (viewMode !== 'target-only' || tr?.status !== 'done') {
          lines.push(`> ${para.text}`);
        }
      }
      lines.push('');
    }
  }
  const blob = new Blob([`${lines.join('\n')}\n`], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${pdfName.replace(/\.pdf$/i, '') || 'document'}-bilingual.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function bindEvents() {
  const fileInput = $('file-input') as HTMLInputElement;
  const openPicker = () => fileInput.click();
  $('btn-open-file').addEventListener('click', openPicker);
  $('btn-drop-choose').addEventListener('click', openPicker);

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const buf = await file.arrayBuffer();
    await openPdfBuffer(buf, file.name);
    fileInput.value = '';
  });

  // Drag-and-drop anywhere on page
  const dropzone = $('dropzone');
  document.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('drag-over');
  });
  document.addEventListener('dragleave', () => {
    dropzone.classList.remove('drag-over');
  });
  document.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag-over');
    const file = e.dataTransfer?.files?.[0];
    if (file && (/\.pdf$/i.test(file.name) || file.type === 'application/pdf')) {
      const buf = await file.arrayBuffer();
      await openPdfBuffer(buf, file.name);
    }
  });

  $('btn-prev').addEventListener('click', () => void renderPage(currentPage - 1));
  $('btn-next').addEventListener('click', () => void renderPage(currentPage + 1));

  $('sel-zoom').addEventListener('change', (e) => {
    zoom = Number((e.target as HTMLSelectElement).value) || 1;
    if (pdfDoc) void renderPage(currentPage);
  });

  $('sel-engine').addEventListener('change', (e) => {
    selectedEngine = (e.target as HTMLSelectElement).value as EngineId;
  });

  $('sel-target-lang').addEventListener('change', (e) => {
    selectedTargetLang = (e.target as HTMLSelectElement).value;
    paraTranslations.clear();
    if (pdfDoc) renderParagraphList();
  });

  $('sel-view-mode').addEventListener('change', (e) => {
    viewMode = (e.target as HTMLSelectElement).value as typeof viewMode;
    $('para-list').setAttribute('data-mode', viewMode);
  });

  $('btn-translate-page').addEventListener('click', async () => {
    if (!pdfDoc || busyTranslating) return;
    busyTranslating = true;
    stopRequested = false;
    updatePagerControls();
    try {
      await translatePageNumber(currentPage, true);
      const count = pageParagraphs.get(currentPage)?.length ?? 0;
      setStatus(stopRequested ? t('status.stopped') : t('status.donePage', { page: currentPage, count }));
    } finally {
      busyTranslating = false;
      updatePagerControls();
    }
  });

  $('btn-translate-all').addEventListener('click', async () => {
    if (!pdfDoc || busyTranslating) return;
    busyTranslating = true;
    stopRequested = false;
    updatePagerControls();
    try {
      for (let p = currentPage; p <= pdfDoc.numPages; p++) {
        if (stopRequested) break;
        setStatus(t('status.translatingAll', { page: p, pages: pdfDoc.numPages }));
        await translatePageNumber(p, true);
      }
      setStatus(stopRequested ? t('status.stopped') : t('status.doneAll', { pages: pdfDoc.numPages }));
    } finally {
      busyTranslating = false;
      updatePagerControls();
    }
  });

  $('btn-stop').addEventListener('click', () => {
    stopRequested = true;
  });

  $('btn-export-md').addEventListener('click', () => exportBilingualMarkdown());

  $('btn-open-settings').addEventListener('click', () => {
    void sendBg({ type: 'OPEN_OPTIONS_PAGE', section: 'models' });
  });
}

async function init() {
  bindEvents();
  try {
    const state = await sendBg<AppStateResponse>({ type: 'GET_STATE' });
    settings = state.settings;
    allModelsStatus = state.allModelsStatus;
    selectedEngine = resolveEngineForScene(settings, 'panel');
    selectedTargetLang = settings.targetLang || 'zh';
    if (settings.bilingualBlurMode) {
      viewMode = 'blur';
      ($('sel-view-mode') as HTMLSelectElement).value = 'blur';
    }
  } catch {
    // use defaults
  }
  applyLocale();
  updatePagerControls();
}

void init();
