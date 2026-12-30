import { translateWithChromeApi } from '../engines/chrome-translator.js';
import { validateLoopbackBaseUrl } from '../engines/local-openai.js';
import { OPTIONS_MESSAGES, type OptionsMessageKey } from '../i18n/options.js';
import { localizeRuntimeText } from '../i18n/runtime.js';
import {
  buildBackupPayload,
  exportGlossaryCsv,
  exportVocabAnkiTsv,
  parseGlossaryBatchText,
} from '../shared/backup.js';
import { applyDomTranslations, createTranslator, resolveLocale, type ResolvedLocale } from '../shared/i18n.js';
import { languageDisplayName, LANGUAGES } from '../shared/languages.js';
import type { AppStateResponse, StreamPortServerMessage } from '../shared/messages.js';
import {
  CHROME_BUILTIN_SPEC,
  getEngineDisplayName,
  KOKORO_VOICES,
  LOCAL_TRANSLATION_MODELS,
  type LocalModelSpec,
} from '../shared/models.js';
import {
  disableLocalModelInSettings,
  enableLocalModelInSettings,
  normalizeDomain,
} from '../shared/rules.js';
import { DEFAULT_SETTINGS, mergeSettings, STORAGE_KEYS } from '../shared/storage.js';
import type {
  AllModelsStatus,
  BilingualPosition,
  BilingualStyle,
  ChromeEngineStatus,
  EngineId,
  GlossaryEntry,
  HistoryItem,
  HoverTriggerKey,
  InkTransSettings,
  KokoroStatus,
  LocalTranslationModelId,
  ModelDtype,
  ModelMirrorId,
  SceneEngineOption,
  TranslateScene,
  TranslationStyle,
  TtsEngineId,
  UILocale,
  VocabItem,
} from '../shared/types.js';

let settings: InkTransSettings = { ...DEFAULT_SETTINGS };
let chromeStatus: ChromeEngineStatus = {
  translatorSupported: false,
  detectorSupported: false,
  samplePairAvailability: 'unsupported',
};
let allModelsStatus: AllModelsStatus | null = null;
let kokoroStatus: KokoroStatus | null = null;
let glossary: GlossaryEntry[] = [];
let history: HistoryItem[] = [];
let vocab: VocabItem[] = [];
let vocabFilter = '';
let pendingBackupImportMode: 'merge' | 'replace' = 'merge';
let port: chrome.runtime.Port | null = null;
let locale: ResolvedLocale = resolveLocale(settings.uiLocale);
// 最近一次已应用到静态 DOM 的语言，null 表示尚未应用
let appliedLocale: ResolvedLocale | null = null;
const t = createTranslator(OPTIONS_MESSAGES, () => locale);
const pendingDeleteConfirm = new Set<string>();
// 已被用户编辑、尚未保存的域名文本框，重绘时不覆盖
const dirtyTextareas = new Set<string>();
const deleteConfirmTimers = new Map<string, ReturnType<typeof setTimeout>>();

function armDeleteConfirm(key: string) {
  pendingDeleteConfirm.add(key);
  const old = deleteConfirmTimers.get(key);
  if (old) clearTimeout(old);
  deleteConfirmTimers.set(
    key,
    setTimeout(() => {
      pendingDeleteConfirm.delete(key);
      deleteConfirmTimers.delete(key);
      if (key === 'kokoro') renderKokoroCard();
      else renderLocalModelsList();
    }, 5000),
  );
}

function disarmDeleteConfirm(key: string) {
  pendingDeleteConfirm.delete(key);
  const old = deleteConfirmTimers.get(key);
  if (old) clearTimeout(old);
  deleteConfirmTimers.delete(key);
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
    throw new Error(resp?.error ? localizeRuntimeText(resp.error, locale) : t('common.requestFailed'));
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

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

/** 按当前语言在中英字段间取值（模型规格等数据表）。 */
function pick<T>(zh: T, en: T): T {
  return locale === 'en' ? en : zh;
}

/**
 * 设置中的 uiLocale 变化（或首次渲染）时刷新静态文案、<html lang>、标题与依赖语言的下拉框。
 * 返回是否发生了切换；动态区域由调用方随后的 renderAll 重绘。
 */
function syncLocale(): boolean {
  locale = resolveLocale(settings.uiLocale);
  if (appliedLocale === locale) return false;
  appliedLocale = locale;
  document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
  document.title = t('page.title');
  // HTML 中的键由 tests/i18n-options.test.ts 保证都在文案表内
  applyDomTranslations(document, (key) => t(key as OptionsMessageKey));
  const rewardImg = document.getElementById('reward-img') as HTMLImageElement | null;
  if (rewardImg) rewardImg.alt = t('about.rewardAlt');
  populateStaticSelects();
  return true;
}

function switchSection(name: string) {
  document.querySelectorAll<HTMLButtonElement>('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.section === name);
  });
  document.querySelectorAll<HTMLElement>('.section').forEach((sec) => {
    sec.classList.toggle('active', sec.dataset.panel === name);
  });
  if (location.hash !== `#${name}`) {
    historyReplaceHash(name);
  }
}

function historyReplaceHash(name: string) {
  try {
    window.history.replaceState(null, '', `#${name}`);
  } catch {
    // ignore
  }
}

function populateStaticSelects() {
  const srcSel = $('opt-source-lang') as HTMLSelectElement;
  const tgtSel = $('opt-target-lang') as HTMLSelectElement;
  const inputSel = $('opt-input-lang') as HTMLSelectElement;
  srcSel.innerHTML = `<option value="auto">${escapeHtml(t('lang.auto'))}</option>`;
  tgtSel.innerHTML = '';
  inputSel.innerHTML = '';
  for (const l of LANGUAGES) {
    const name = languageDisplayName(l.code, locale);
    const label = escapeHtml(name === l.nativeName ? name : `${name} (${l.nativeName})`);
    srcSel.insertAdjacentHTML('beforeend', `<option value="${l.code}">${label}</option>`);
    tgtSel.insertAdjacentHTML('beforeend', `<option value="${l.code}">${label}</option>`);
    inputSel.insertAdjacentHTML('beforeend', `<option value="${l.code}">${label}</option>`);
  }

  const voiceSel = $('opt-kokoro-voice') as HTMLSelectElement;
  voiceSel.innerHTML = '';
  for (const v of KOKORO_VOICES) {
    voiceSel.insertAdjacentHTML(
      'beforeend',
      `<option value="${v.id}">${escapeHtml(pick(v.label, v.labelEn))}</option>`,
    );
  }
}

function getModelLoadStateTag(id: LocalTranslationModelId): string {
  const st = allModelsStatus?.models[id];
  if (!st) return t('engine.state.notDownloaded');
  if (st.state === 'ready') return t('engine.state.ready');
  if (st.state === 'error') return t('engine.state.error');
  if (st.state === 'loading') return t('engine.state.loading');
  if (st.state === 'downloading') return t('engine.state.downloading');
  return st.cached ? t('engine.state.notLoaded') : t('engine.state.notDownloaded');
}

// 已下载到本地（或已常驻）的模型，用于卸载/删除后的安全回退
function getCachedModelIds(): LocalTranslationModelId[] {
  return LOCAL_TRANSLATION_MODELS.filter((m) => {
    const st = allModelsStatus?.models[m.id];
    return Boolean(st?.cached) || st?.state === 'ready';
  }).map((m) => m.id);
}

function populateEngineSelects() {
  const globalSel = $('opt-global-engine') as HTMLSelectElement;

  const buildModelOptions = (includeInherit: boolean) => {
    const opts: string[] = [];
    if (includeInherit) {
      opts.push(
        `<option value="inherit">${escapeHtml(t('scenes.inherit', { name: getEngineDisplayName(settings.engine, locale) }))}</option>`,
      );
    }
    const chromeName = pick(CHROME_BUILTIN_SPEC.shortLabel, CHROME_BUILTIN_SPEC.shortLabelEn);
    opts.push(`<option value="chrome">${escapeHtml(t('engine.chromeOption', { name: chromeName }))}</option>`);
    for (const m of LOCAL_TRANSLATION_MODELS) {
      const sizeShort = m.sizeQ4f16Label.replace(/\s*\([^)]*\)/, '');
      const stateTag = getModelLoadStateTag(m.id);
      opts.push(
        `<option value="${m.id}">${escapeHtml(`${pick(m.shortLabel, m.shortLabelEn)} · ${sizeShort}${stateTag}`)}</option>`,
      );
    }
    if (
      settings.localOpenAi?.enabled ||
      settings.engine === 'local-openai' ||
      Object.values(settings.sceneEngines ?? {}).includes('local-openai')
    ) {
      opts.push(
        `<option value="local-openai">${escapeHtml(getEngineDisplayName('local-openai', locale, settings.localOpenAi?.model))}</option>`,
      );
    }
    return opts.join('');
  };

  globalSel.innerHTML = buildModelOptions(false);
  globalSel.value = settings.engine;

  document.querySelectorAll<HTMLSelectElement>('[data-scene-engine]').forEach((sel) => {
    const scene = sel.dataset.sceneEngine as TranslateScene;
    sel.innerHTML = buildModelOptions(true);
    sel.value = settings.sceneEngines?.[scene] ?? 'inherit';
  });
}

function renderSidebarHardware() {
  const gpuEl = $('sb-gpu-name');
  const resEl = $('sb-resident-count');
  const unloadAllBtn = $('btn-unload-all') as HTMLButtonElement;

  if (!allModelsStatus) return;
  gpuEl.textContent = allModelsStatus.webgpuSupported
    ? `${allModelsStatus.gpuName || t('sidebar.webgpuAvailable')}${allModelsStatus.fp16Supported ? ' · FP16' : ''}`
    : t('sidebar.noWebgpu');

  const count = allModelsStatus.loadedModelIds.length;
  resEl.textContent = t('sidebar.resident', { count, max: settings.maxResidentModels });
  unloadAllBtn.disabled = count === 0;
}

function renderChromeCard() {
  const pill = $('chrome-pill');
  const detail = $('chrome-detail');
  const availMap: Record<string, { label: string; cls: string }> = {
    available: { label: t('chrome.avail.available'), cls: 'ready' },
    downloadable: { label: t('chrome.avail.downloadable'), cls: '' },
    downloading: { label: t('chrome.avail.downloading'), cls: 'busy' },
    unavailable: { label: t('chrome.avail.unavailable'), cls: 'busy' },
    unsupported: { label: t('chrome.avail.unsupported'), cls: 'busy' },
  };
  const info = availMap[chromeStatus.samplePairAvailability] ?? availMap.unsupported;
  pill.textContent = info.label;
  pill.className = `state-pill ${info.cls}`;

  detail.textContent = chromeStatus.translatorSupported
    ? t('chrome.detail', {
        detector: t(chromeStatus.detectorSupported ? 'chrome.detectorOk' : 'chrome.detectorFallback'),
        pair: chromeStatus.samplePairAvailability,
      })
    : t('chrome.unsupported');
}

function renderLocalModelCardHtml(spec: LocalModelSpec): string {
  const st = allModelsStatus?.models[spec.id];
  const isEnabled = settings.enabledLocalModels.includes(spec.id);
  const state = st?.state ?? 'idle';
  const isResident = state === 'ready';
  const isDownloaded = Boolean(st?.cached) || isResident;
  const isBusy = state === 'downloading' || state === 'loading';
  const dtype = st?.dtype ?? (allModelsStatus?.fp16Supported ? 'q4f16' : 'q4');
  const sizeLabel = dtype === 'q4f16' ? spec.sizeQ4f16Label : spec.sizeQ4Label;
  const sizeShort = sizeLabel.replace(/\s*\([^)]*\)/, '');
  const confirmingDelete = pendingDeleteConfirm.has(spec.id);

  let pillText = t('model.pill.notDownloaded');
  let pillCls = '';
  if (state === 'ready') {
    pillText = t('model.pill.resident');
    pillCls = 'ready';
  } else if (state === 'downloading') {
    pillText = t('model.pill.downloading', { progress: st?.progress ?? 0 });
    pillCls = 'busy';
  } else if (state === 'loading') {
    pillText =
      st && st.progress > 0
        ? t('model.pill.loadingPct', { progress: st.progress })
        : t('model.pill.loading');
    pillCls = 'busy';
  } else if (state === 'error') {
    pillText = t('model.pill.fault');
    pillCls = 'busy';
  } else if (isDownloaded) {
    pillText = isEnabled ? t('model.pill.cachedPending') : t('model.pill.unloaded');
    pillCls = '';
  }

  const loadedSize = st && st.loadedBytes > 0 ? formatBytes(st.loadedBytes) : '';
  const cacheText = isResident
    ? loadedSize
      ? t('model.cache.residentSize', { size: loadedSize })
      : t('model.cache.resident')
    : isDownloaded
      ? loadedSize
        ? t('model.cache.downloadedSize', { size: loadedSize })
        : t('model.cache.downloaded')
      : t('model.cache.none');

  const progressHtml = isBusy
    ? `<div class="progress-wrap">
         <div class="progress-head">
           <span class="small">${escapeHtml(localizeRuntimeText(st?.currentFile, locale) || t('common.processing'))} ${
             st && st.totalBytes > 0
               ? `(${formatBytes(st.loadedBytes)} / ${formatBytes(st.totalBytes)})`
               : ''
           }</span>
           <span class="small mono">${st?.progress ?? 0}%</span>
         </div>
         <div class="progress-track"><div class="progress-fill" style="width: ${st?.progress ?? 0}%"></div></div>
       </div>`
    : '';

  const errorHtml = st?.error
    ? `<div class="alert-error">${escapeHtml(localizeRuntimeText(st.error, locale))}</div>`
    : '';

  const chips = pick(spec.bestScenes, spec.bestScenesEn)
    .map((s) => `<span class="scene-chip">${escapeHtml(s)}</span>`)
    .join('');

  const noWebGpu = !allModelsStatus?.webgpuSupported;

  // Un-downloaded: single Download & Enable action.
  // Downloaded: explicit Enable (resident) / Unload (free memory, keep cache) / Delete (remove files).
  let actionsHtml = '';
  if (!isDownloaded) {
    actionsHtml = `
      <button class="btn-ink btn-model-enable" data-model-id="${spec.id}" ${isBusy || noWebGpu ? 'disabled' : ''}>
        ${escapeHtml(
          state === 'downloading'
            ? t('model.btn.downloading')
            : state === 'loading'
              ? t('model.btn.loading')
              : t('model.btn.downloadEnable', { size: sizeShort }),
        )}
      </button>
    `;
  } else {
    const enableBtnHtml = isResident
      ? `<button class="btn-ok-active" disabled>${escapeHtml(t('model.btn.enabled'))}</button>`
      : `<button class="btn-ink btn-model-enable" data-model-id="${spec.id}" ${isBusy || noWebGpu ? 'disabled' : ''}>${escapeHtml(isBusy ? t('model.btn.loading') : t('model.btn.enable'))}</button>`;

    const canUnload = !isBusy && (isResident || isEnabled);
    const unloadBtnHtml = `<button class="btn-outline btn-model-unload" data-model-id="${spec.id}" ${canUnload ? '' : 'disabled'}>${escapeHtml(canUnload ? t('model.btn.unload') : t('model.btn.unloaded'))}</button>`;

    const deleteBtnHtml = confirmingDelete
      ? `<button class="btn-danger-solid btn-model-delete-confirm" data-model-id="${spec.id}" ${isBusy ? 'disabled' : ''}>${escapeHtml(t('model.btn.confirmDelete'))}</button>
         <button class="btn-outline btn-model-delete-cancel" data-model-id="${spec.id}">${escapeHtml(t('common.cancel'))}</button>`
      : `<button class="btn-ghost-danger btn-model-delete" data-model-id="${spec.id}" ${isBusy ? 'disabled' : ''}>${escapeHtml(t('model.btn.delete'))}</button>`;

    actionsHtml = `${enableBtnHtml}${unloadBtnHtml}${deleteBtnHtml}`;
  }

  return `
    <div class="card model-card ${isResident ? 'enabled' : ''}" data-model-card="${spec.id}">
      <div class="model-head">
        <div class="model-title-group">
          <div class="model-name-row">
            <span class="model-name">${escapeHtml(pick(spec.labelZh, spec.labelEn))}</span>
            <span class="tag ${spec.id === 'hy-mt-1.8b' ? 'tag-accent' : 'tag-neutral'}">${escapeHtml(pick(spec.tierTag, spec.tierTagEn))}</span>
            ${spec.supportsGlossary ? `<span class="tag tag-neutral">${escapeHtml(t('model.tag.glossary'))}</span>` : ''}
          </div>
          <div class="model-repo">${escapeHtml(spec.repoId)} · ${escapeHtml(pick(spec.languagesNote, spec.languagesNoteEn))}</div>
        </div>
        <div class="model-head-right">
          <span class="state-pill ${pillCls}">${pillText}</span>
        </div>
      </div>

      <p class="model-desc">${escapeHtml(pick(spec.descriptionZh, spec.descriptionEn))}</p>

      <div class="spec-grid">
        <div class="spec-item"><span class="spec-k">${escapeHtml(t('spec.downloadSize'))}</span><span class="spec-v">${escapeHtml(sizeLabel)}</span></div>
        <div class="spec-item"><span class="spec-k">${escapeHtml(t('model.spec.vram'))}</span><span class="spec-v">${escapeHtml(pick(spec.vramRequirement, spec.vramRequirementEn))}</span></div>
        <div class="spec-item"><span class="spec-k">${escapeHtml(t('model.spec.device'))}</span><span class="spec-v">${escapeHtml(pick(spec.deviceAdvice, spec.deviceAdviceEn))}</span></div>
        <div class="spec-item"><span class="spec-k">${escapeHtml(t('model.spec.speed'))}</span><span class="spec-v">${escapeHtml(pick(spec.speedProfile, spec.speedProfileEn))}</span></div>
      </div>

      <div class="scene-chips">
        <span class="muted small">${escapeHtml(t('model.bestFor'))}</span>
        ${chips}
      </div>

      ${progressHtml}
      ${errorHtml}

      <div class="model-foot">
        <span class="muted small">${cacheText}</span>
        <div class="action-group">${actionsHtml}</div>
      </div>
    </div>
  `;
}

function renderLocalModelsList() {
  const container = $('local-models-container');
  container.innerHTML = LOCAL_TRANSLATION_MODELS.map(renderLocalModelCardHtml).join('');

  // Enable (Download if needed + Load resident into VRAM + mark enabled)
  container.querySelectorAll<HTMLButtonElement>('.btn-model-enable').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.modelId as LocalTranslationModelId;
      disarmDeleteConfirm(id);
      const patch = enableLocalModelInSettings(settings, id);
      settings = await sendBg<InkTransSettings>({ type: 'UPDATE_SETTINGS', patch });
      renderAll();
      try {
        await sendBg({
          type: 'MODEL_PREPARE',
          localModelId: id,
          mirror: settings.modelMirror,
          dtype: settings.modelDtype,
        });
      } finally {
        allModelsStatus = await sendBg<AllModelsStatus>({ type: 'MODEL_GET_ALL_STATUS' });
        renderAll();
      }
    });
  });

  // Unload (Free VRAM/RAM + disable so it stays dormant, keep local cached weights)
  container.querySelectorAll<HTMLButtonElement>('.btn-model-unload').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.modelId as LocalTranslationModelId;
      disarmDeleteConfirm(id);
      await sendBg({ type: 'MODEL_UNLOAD', localModelId: id });
      const patch = disableLocalModelInSettings(settings, id, getCachedModelIds());
      settings = await sendBg<InkTransSettings>({ type: 'UPDATE_SETTINGS', patch });
      allModelsStatus = await sendBg<AllModelsStatus>({ type: 'MODEL_GET_ALL_STATUS' });
      renderAll();
    });
  });

  // Delete step 1: arm inline confirmation
  container.querySelectorAll<HTMLButtonElement>('.btn-model-delete').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.modelId as LocalTranslationModelId;
      armDeleteConfirm(id);
      renderLocalModelsList();
    });
  });

  // Delete step 2: confirm and wipe cached model files
  container.querySelectorAll<HTMLButtonElement>('.btn-model-delete-confirm').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.modelId as LocalTranslationModelId;
      disarmDeleteConfirm(id);
      await sendBg({ type: 'MODEL_CLEAR_CACHE', localModelId: id });
      const patch = disableLocalModelInSettings(settings, id, getCachedModelIds());
      settings = await sendBg<InkTransSettings>({ type: 'UPDATE_SETTINGS', patch });
      allModelsStatus = await sendBg<AllModelsStatus>({ type: 'MODEL_GET_ALL_STATUS' });
      renderAll();
    });
  });

  // Cancel delete confirmation
  container.querySelectorAll<HTMLButtonElement>('.btn-model-delete-cancel').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.modelId as LocalTranslationModelId;
      disarmDeleteConfirm(id);
      renderLocalModelsList();
    });
  });
}

function renderKokoroCard() {
  const ks = kokoroStatus;
  if (!ks) return;

  const isResident = ks.state === 'ready';
  const isDownloaded = Boolean(ks.cached) || isResident;
  const isBusy = ks.state === 'downloading' || ks.state === 'loading';
  const isActiveEngine = settings.ttsEngine === 'kokoro';
  const confirmingDelete = pendingDeleteConfirm.has('kokoro');

  const pill = $('kokoro-pill');
  let pillText = t('model.pill.notDownloaded');
  let pillCls = '';
  if (isResident) {
    pillText = ks.speaking ? t('kokoro.pill.speaking') : t('kokoro.pill.resident');
    pillCls = 'ready';
  } else if (ks.state === 'downloading') {
    pillText = t('model.pill.downloading', { progress: ks.progress });
    pillCls = 'busy';
  } else if (ks.state === 'loading') {
    pillText =
      ks.progress > 0 ? t('model.pill.loadingPct', { progress: ks.progress }) : t('model.pill.loading');
    pillCls = 'busy';
  } else if (ks.state === 'error') {
    pillText = t('model.pill.error');
    pillCls = 'busy';
  } else if (isDownloaded) {
    pillText = isActiveEngine ? t('model.pill.cachedPending') : t('model.pill.unloaded');
  }
  pill.textContent = pillText;
  pill.className = `state-pill ${pillCls}`;

  $('card-kokoro').classList.toggle('enabled', isResident);

  $('kokoro-progress-wrap').classList.toggle('hidden', !isBusy);
  if (isBusy) {
    $('kokoro-progress-file').textContent =
      localizeRuntimeText(ks.currentFile, locale) +
      (ks.totalBytes > 0 ? ` (${formatBytes(ks.loadedBytes)} / ${formatBytes(ks.totalBytes)})` : '');
    $('kokoro-progress-pct').textContent = `${ks.progress}%`;
    ($('kokoro-progress-bar') as HTMLElement).style.width = `${ks.progress}%`;
  }

  const errEl = $('kokoro-error');
  errEl.classList.toggle('hidden', !ks.error);
  errEl.textContent = localizeRuntimeText(ks.error, locale);

  const kokoroSize = ks.loadedBytes > 0 ? formatBytes(ks.loadedBytes) : '';
  $('kokoro-cache-note').textContent = isResident
    ? kokoroSize
      ? t('kokoro.cache.residentSize', { size: kokoroSize })
      : t('kokoro.cache.resident')
    : isDownloaded
      ? kokoroSize
        ? t('model.cache.downloadedSize', { size: kokoroSize })
        : t('model.cache.downloaded')
      : t('kokoro.cache.none');

  const btnEnable = $('btn-kokoro-enable') as HTMLButtonElement;
  const btnPrev = $('btn-kokoro-preview') as HTMLButtonElement;
  const btnStop = $('btn-kokoro-stop') as HTMLButtonElement;
  const btnUnload = $('btn-kokoro-unload') as HTMLButtonElement;
  const btnDel = $('btn-kokoro-delete') as HTMLButtonElement;
  const btnDelCancel = $('btn-kokoro-delete-cancel') as HTMLButtonElement;

  if (!isDownloaded) {
    btnEnable.className = 'btn-ink';
    btnEnable.disabled = isBusy;
    btnEnable.textContent =
      ks.state === 'downloading'
        ? t('model.btn.downloading')
        : ks.state === 'loading'
          ? t('model.btn.loading')
          : t('kokoro.enable');
    btnUnload.classList.add('hidden');
    btnDel.classList.add('hidden');
    btnDelCancel.classList.add('hidden');
  } else {
    if (isResident) {
      btnEnable.className = 'btn-ok-active';
      btnEnable.disabled = true;
      btnEnable.textContent = t('model.btn.enabled');
    } else {
      btnEnable.className = 'btn-ink';
      btnEnable.disabled = isBusy;
      btnEnable.textContent = isBusy ? t('model.btn.loading') : t('model.btn.enable');
    }

    const canUnload = !isBusy && (isResident || isActiveEngine);
    btnUnload.classList.remove('hidden');
    btnUnload.disabled = !canUnload;
    btnUnload.textContent = canUnload ? t('model.btn.unload') : t('model.btn.unloaded');

    btnDel.classList.remove('hidden');
    btnDel.disabled = isBusy;
    if (confirmingDelete) {
      btnDel.className = 'btn-danger-solid';
      btnDel.textContent = t('model.btn.confirmDelete');
      btnDelCancel.classList.remove('hidden');
    } else {
      btnDel.className = 'btn-ghost-danger';
      btnDel.textContent = t('model.btn.delete');
      btnDelCancel.classList.add('hidden');
    }
  }

  btnPrev.disabled = isBusy;
  btnStop.classList.toggle('hidden', !ks.speaking);
}

function syncDomainTextarea(id: string, list: string[] | undefined) {
  const el = $(id) as HTMLTextAreaElement;
  // 正在编辑或有未保存修改时跳过，避免覆盖用户输入
  if (document.activeElement === el || dirtyTextareas.has(id)) return;
  el.value = (list ?? []).join('\n');
}

function renderFormValues() {
  ($('opt-ui-locale') as HTMLSelectElement).value = settings.uiLocale ?? 'auto';
  ($('opt-mirror') as HTMLSelectElement).value = settings.modelMirror;
  ($('opt-dtype') as HTMLSelectElement).value = settings.modelDtype;
  ($('opt-max-resident') as HTMLSelectElement).value = String(settings.maxResidentModels);
  ($('opt-auto-unload') as HTMLSelectElement).value = String(settings.autoUnloadMinutes);
  ($('opt-auto-restore') as HTMLInputElement).checked = settings.autoRestoreOnStartup !== false;

  ($('opt-local-openai-enabled') as HTMLInputElement).checked = Boolean(settings.localOpenAi?.enabled);
  const urlEl = $('opt-local-openai-url') as HTMLInputElement;
  if (document.activeElement !== urlEl) urlEl.value = settings.localOpenAi?.baseUrl ?? 'http://127.0.0.1:11434/v1';
  const modelEl = $('opt-local-openai-model') as HTMLInputElement;
  if (document.activeElement !== modelEl) modelEl.value = settings.localOpenAi?.model ?? '';
  const keyEl = $('opt-local-openai-key') as HTMLInputElement;
  if (document.activeElement !== keyEl) keyEl.value = settings.localOpenAi?.apiKey ?? '';

  ($('opt-tts-engine') as HTMLSelectElement).value = settings.ttsEngine;
  ($('opt-kokoro-voice') as HTMLSelectElement).value = settings.kokoroVoice;
  ($('opt-tts-speed') as HTMLSelectElement).value = String(settings.ttsSpeed);

  ($('opt-source-lang') as HTMLSelectElement).value = settings.sourceLang;
  ($('opt-target-lang') as HTMLSelectElement).value = settings.targetLang;
  ($('opt-bilingual-style') as HTMLSelectElement).value = settings.bilingualStyle;
  ($('opt-bilingual-position') as HTMLSelectElement).value = settings.bilingualPosition;
  ($('opt-translation-style') as HTMLSelectElement).value = settings.translationStyle ?? 'general';
  ($('opt-bilingual-blur') as HTMLInputElement).checked = Boolean(settings.bilingualBlurMode);
  ($('opt-use-page-context') as HTMLInputElement).checked = settings.usePageContext !== false;
  ($('opt-translate-title') as HTMLInputElement).checked = settings.translatePageTitle !== false;
  ($('opt-site-continue') as HTMLInputElement).checked = settings.siteAutoContinueEnabled !== false;
  ($('opt-floating-dock') as HTMLInputElement).checked = settings.floatingDockEnabled !== false;
  ($('opt-hover-translate') as HTMLInputElement).checked = settings.hoverTranslateEnabled !== false;
  ($('opt-hover-key') as HTMLSelectElement).value = settings.hoverTriggerKey;

  syncDomainTextarea('txt-always-domains', settings.alwaysTranslateDomains);
  syncDomainTextarea('txt-never-domains', settings.neverTranslateDomains);

  ($('opt-selection') as HTMLInputElement).checked = settings.selectionPopupEnabled;
  syncDomainTextarea('txt-sel-disabled', settings.selectionDisabledDomains);
  ($('opt-input-translate') as HTMLInputElement).checked = settings.inputTranslateEnabled;
  ($('opt-input-auto-lang') as HTMLInputElement).checked = settings.inputAutoPageLang !== false;
  ($('opt-triple-space') as HTMLInputElement).checked = settings.inputTriggerTripleSpace;
  ($('opt-input-lang') as HTMLSelectElement).value = settings.inputTargetLang;

  ($('opt-subtitle-enabled') as HTMLInputElement).checked = settings.subtitleEnabled !== false;
  ($('opt-subtitle-mode') as HTMLSelectElement).value = settings.subtitleDisplayMode;
  ($('opt-subtitle-size') as HTMLSelectElement).value = settings.subtitleFontSize;
}

// 正在编辑的词条及草稿；列表因其他页面改动重绘时保留草稿
let glossaryEditing: { id: string; source: string; target: string } | null = null;
// 最近一次失败的原始错误，切换语言时重新本地化
let glossaryError: {
  key: 'glossary.failed' | 'glossary.fieldsRequired' | 'glossary.batchEmpty';
  raw?: string;
} | null = null;

function renderGlossaryMsg() {
  const el = $('opt-glossary-msg');
  el.classList.toggle('hidden', !glossaryError);
  el.textContent = !glossaryError
    ? ''
    : glossaryError.key === 'glossary.failed'
      ? t('glossary.failed', { error: localizeRuntimeText(glossaryError.raw, locale) })
      : t(glossaryError.key);
}

/** 执行一次术语表写入，失败时在列表上方提示。 */
async function runGlossaryOp(msg: Record<string, unknown>): Promise<boolean> {
  try {
    glossary = await sendBg<GlossaryEntry[]>(msg);
    glossaryError = null;
    return true;
  } catch (err) {
    glossaryError = { key: 'glossary.failed', raw: err instanceof Error ? err.message : String(err) };
    return false;
  } finally {
    renderGlossaryMsg();
  }
}

function renderGlossary() {
  const box = $('opt-glossary-list');
  renderGlossaryMsg();
  // 正在编辑的词条已被其他页面删除时退出编辑
  if (glossaryEditing && !glossary.some((g) => g.id === glossaryEditing!.id)) glossaryEditing = null;
  if (!glossary.length) {
    box.innerHTML = `<div class="muted small">${escapeHtml(t('glossary.empty'))}</div>`;
    return;
  }
  box.innerHTML = '';
  for (const item of glossary) {
    const row = document.createElement('div');
    row.className = 'data-row';
    const actions = document.createElement('div');
    actions.className = 'row-actions';
    const button = (cls: string, label: string, onClick: () => void) => {
      const b = document.createElement('button');
      b.className = cls;
      b.textContent = label;
      b.addEventListener('click', onClick);
      actions.appendChild(b);
      return b;
    };

    if (glossaryEditing?.id === item.id) {
      const draft = glossaryEditing;
      const fields = document.createElement('div');
      fields.className = 'glossary-edit';
      const srcInput = document.createElement('input');
      srcInput.type = 'text';
      srcInput.value = draft.source;
      srcInput.placeholder = t('glossary.srcPlaceholder');
      srcInput.addEventListener('input', () => (draft.source = srcInput.value));
      const tgtInput = document.createElement('input');
      tgtInput.type = 'text';
      tgtInput.value = draft.target;
      tgtInput.placeholder = t('glossary.tgtPlaceholder');
      tgtInput.addEventListener('input', () => (draft.target = tgtInput.value));
      fields.append(srcInput, tgtInput);
      row.appendChild(fields);

      const save = async () => {
        const source = draft.source.trim();
        const target = draft.target.trim();
        if (!source || !target) {
          glossaryError = { key: 'glossary.fieldsRequired' };
          renderGlossaryMsg();
          return;
        }
        // 按 id 原位更新，后台在写锁内处理
        const ok = await runGlossaryOp({
          type: 'GLOSSARY_UPSERT',
          entry: { ...item, source, target },
        });
        if (ok) glossaryEditing = null;
        renderGlossary();
      };
      for (const input of [srcInput, tgtInput]) {
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') void save();
          if (e.key === 'Escape') {
            glossaryEditing = null;
            renderGlossary();
          }
        });
      }
      button('btn-ink', t('glossary.save'), () => void save());
      button('btn-outline', t('glossary.cancel'), () => {
        glossaryEditing = null;
        renderGlossary();
      });
    } else {
      const text = document.createElement('div');
      text.innerHTML = `<strong>${escapeHtml(item.source)}</strong> → ${escapeHtml(item.target)}`;
      row.appendChild(text);
      button('btn-outline', t('glossary.edit'), () => {
        glossaryEditing = { id: item.id, source: item.source, target: item.target };
        renderGlossary();
      });
      button('btn-ghost-danger', t('glossary.delete'), async () => {
        // 单条删除由后台在写锁内基于最新列表处理，不会覆盖其他页面的改动
        await runGlossaryOp({ type: 'GLOSSARY_DELETE', id: item.id });
        renderGlossary();
      });
    }
    row.appendChild(actions);
    box.appendChild(row);
  }
}

function renderHistory() {
  $('opt-history-count').textContent = t('history.count', { count: history.length });
  const box = $('opt-history-list');
  if (!history.length) {
    box.innerHTML = `<div class="muted small">${escapeHtml(t('history.empty'))}</div>`;
    return;
  }
  box.innerHTML = '';
  for (const item of history) {
    const srcName = languageDisplayName(item.sourceLang, locale);
    const tgtName = languageDisplayName(item.targetLang, locale);
    const engName = getEngineDisplayName(item.engine, locale);
    const card = document.createElement('div');
    card.className = 'hist-card';
    card.innerHTML = `
      <div class="hist-src">${escapeHtml(item.sourceText)}</div>
      <div class="hist-tgt">${escapeHtml(item.translatedText)}</div>
      <div class="hist-meta">
        <span>${escapeHtml(srcName)} → ${escapeHtml(tgtName)} · ${escapeHtml(engName)}</span>
        <span>${escapeHtml(String(item.durationMs))} ms</span>
      </div>
    `;
    box.appendChild(card);
  }
}

function triggerTextDownload(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderVocab() {
  $('opt-vocab-count').textContent = vocab.length
    ? t('vocab.count', { count: vocab.length })
    : t('vocab.countEmpty');
  const box = $('opt-vocab-list');
  const q = vocabFilter.trim().toLowerCase();
  const list = q
    ? vocab.filter(
        (v) =>
          v.word.toLowerCase().includes(q) ||
          v.translation.toLowerCase().includes(q) ||
          v.context.toLowerCase().includes(q),
      )
    : vocab;
  if (!list.length) {
    box.innerHTML = `<div class="muted small">${escapeHtml(t('vocab.empty'))}</div>`;
    return;
  }
  box.innerHTML = '';
  for (const item of list) {
    const card = document.createElement('div');
    card.className = 'vocab-card';

    const top = document.createElement('div');
    top.className = 'vocab-top';
    const wordEl = document.createElement('span');
    wordEl.className = 'vocab-word';
    wordEl.textContent = item.word;

    const actions = document.createElement('div');
    actions.className = 'action-group';
    const btnSpeak = document.createElement('button');
    btnSpeak.className = 'btn-outline';
    btnSpeak.textContent = t('vocab.speak');
    btnSpeak.addEventListener('click', () => {
      if (settings.ttsEngine === 'kokoro' && /^[A-Za-z0-9\s.,!?;:'"()-]+$/.test(item.word)) {
        void sendBg({
          type: 'KOKORO_SPEAK',
          text: item.word,
          voice: settings.kokoroVoice,
          speed: settings.ttsSpeed,
        }).catch(() => {});
      } else if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(item.word);
        u.rate = settings.ttsSpeed || 1;
        window.speechSynthesis.speak(u);
      }
    });
    const btnDel = document.createElement('button');
    btnDel.className = 'btn-ghost-danger';
    btnDel.textContent = t('glossary.delete');
    btnDel.addEventListener('click', async () => {
      vocab = await sendBg<VocabItem[]>({ type: 'VOCAB_DELETE', id: item.id });
      renderVocab();
    });
    actions.append(btnSpeak, btnDel);
    top.append(wordEl, actions);

    const transEl = document.createElement('div');
    transEl.className = 'vocab-trans';
    transEl.textContent = item.translation;
    card.append(top, transEl);

    if (item.context) {
      const ctxEl = document.createElement('div');
      ctxEl.className = 'vocab-ctx';
      ctxEl.textContent = item.context;
      card.appendChild(ctxEl);
    }

    if (item.pageTitle || item.pageUrl) {
      const metaEl = document.createElement('div');
      metaEl.className = 'vocab-meta';
      metaEl.textContent = item.pageTitle || item.pageUrl;
      card.appendChild(metaEl);
    }
    box.appendChild(card);
  }
}

function renderAll() {
  syncLocale();
  renderSidebarHardware();
  renderChromeCard();
  renderLocalModelsList();
  renderKokoroCard();
  populateEngineSelects();
  renderFormValues();
  renderGlossary();
  renderVocab();
  renderHistory();
}

function updateModelStatus(status: AllModelsStatus) {
  allModelsStatus = status;
  renderSidebarHardware();
  renderLocalModelsList();
  populateEngineSelects();
}

function updateVoiceStatus(status: KokoroStatus) {
  kokoroStatus = status;
  renderKokoroCard();
}

function connectPort(reconnecting = false) {
  if (port) return;
  const connection = chrome.runtime.connect({ name: 'inktrans-stream' });
  port = connection;
  connection.onMessage.addListener((msg: StreamPortServerMessage) => {
    if (msg.type === 'MODEL_STATUS_EVENT' && msg.allModels) {
      updateModelStatus(msg.allModels);
    } else if (msg.type === 'KOKORO_STATUS_EVENT') {
      updateVoiceStatus(msg.status);
    }
  });
  connection.onDisconnect.addListener(() => {
    port = null;
    setTimeout(() => connectPort(true), 600);
  });

  if (!reconnecting) return;
  // Catch changes missed while disconnected, without overwriting newer events
  // or resetting unrelated form fields. Keep the last snapshot on read failure.
  const models = allModelsStatus;
  const voice = kokoroStatus;
  sendBg<AllModelsStatus>({ type: 'MODEL_GET_ALL_STATUS' })
    .then((status) => {
      if (port === connection && allModelsStatus === models) updateModelStatus(status);
    })
    .catch((err) => console.warn('无法同步翻译模型状态', err));
  sendBg<KokoroStatus>({ type: 'KOKORO_GET_STATUS' })
    .then((status) => {
      if (port === connection && kokoroStatus === voice) updateVoiceStatus(status);
    })
    .catch((err) => console.warn('无法同步语音模型状态', err));
}

function parseDomainLines(raw: string): { domains: string[]; invalid: string[] } {
  const domains = new Set<string>();
  const invalid: string[] = [];
  for (const line of raw.split(/\r?\n|,/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const domain = normalizeDomain(trimmed);
    if (domain) domains.add(domain);
    else invalid.push(trimmed);
  }
  return { domains: Array.from(domains), invalid };
}

type DomainListKey = 'alwaysTranslateDomains' | 'neverTranslateDomains' | 'selectionDisabledDomains';

/**
 * 只提交被编辑过的域名列表字段，未改动的列表沿用存储中的最新值；
 * 无法解析的行不保存并在提示中列出。
 */
async function saveDomainTextareas(fields: [string, DomainListKey][], msgId: string) {
  const msgEl = $(msgId);
  const patch: Partial<InkTransSettings> = {};
  const invalid: string[] = [];
  const saved: string[] = [];
  for (const [id, key] of fields) {
    if (!dirtyTextareas.has(id)) continue;
    const parsed = parseDomainLines(($(id) as HTMLTextAreaElement).value);
    patch[key] = parsed.domains;
    invalid.push(...parsed.invalid);
    saved.push(id);
  }
  if (saved.length) {
    try {
      await patchSettings(patch);
    } catch (err) {
      msgEl.textContent = t('domains.saveFailed', {
        error: localizeRuntimeText(err instanceof Error ? err.message : String(err), locale),
      });
      return;
    }
    for (const id of saved) dirtyTextareas.delete(id);
    renderFormValues();
  }
  msgEl.textContent = invalid.length
    ? t('domains.savedWithInvalid', { list: invalid.join(t('common.listSep')) })
    : saved.length
      ? t('domains.saved')
      : t('domains.noChanges');
  setTimeout(() => {
    msgEl.textContent = '';
  }, invalid.length ? 8000 : 1500);
}

async function patchSettings(patch: Partial<InkTransSettings>) {
  settings = await sendBg<InkTransSettings>({ type: 'UPDATE_SETTINGS', patch });
  renderAll();
}

function bindEvents() {
  document.querySelectorAll<HTMLButtonElement>('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.section) switchSection(btn.dataset.section);
    });
  });

  $('opt-ui-locale').addEventListener('change', (e) => {
    void patchSettings({ uiLocale: (e.target as HTMLSelectElement).value as UILocale });
  });

  $('btn-unload-all').addEventListener('click', async () => {
    await sendBg({ type: 'MODEL_UNLOAD' });
    allModelsStatus = await sendBg<AllModelsStatus>({ type: 'MODEL_GET_ALL_STATUS' });
    renderAll();
  });

  // Global local inference settings
  $('opt-mirror').addEventListener('change', async (e) => {
    await patchSettings({ modelMirror: (e.target as HTMLSelectElement).value as ModelMirrorId });
    [allModelsStatus, kokoroStatus] = await Promise.all([
      sendBg<AllModelsStatus>({ type: 'MODEL_GET_ALL_STATUS' }),
      sendBg<KokoroStatus>({ type: 'KOKORO_GET_STATUS' }),
    ]);
    renderAll();
  });
  $('opt-dtype').addEventListener('change', async (e) => {
    await patchSettings({ modelDtype: (e.target as HTMLSelectElement).value as ModelDtype });
    allModelsStatus = await sendBg<AllModelsStatus>({ type: 'MODEL_GET_ALL_STATUS' });
    renderAll();
  });
  $('opt-max-resident').addEventListener('change', async (e) => {
    await patchSettings({ maxResidentModels: Number((e.target as HTMLSelectElement).value) });
  });
  $('opt-auto-unload').addEventListener('change', async (e) => {
    await patchSettings({ autoUnloadMinutes: Number((e.target as HTMLSelectElement).value) });
  });
  $('opt-auto-restore').addEventListener('change', async (e) => {
    await patchSettings({ autoRestoreOnStartup: (e.target as HTMLInputElement).checked });
  });

  // Sidebar PDF reader button
  $('btn-sidebar-open-pdf').addEventListener('click', () => {
    void sendBg({ type: 'OPEN_PDF_READER' });
  });

  // Local OpenAI-compatible loopback server controls (Ollama / LM Studio / oMLX)
  const saveLocalOpenAiPatch = async (patch: Partial<InkTransSettings['localOpenAi']>) => {
    await patchSettings({
      localOpenAi: {
        ...settings.localOpenAi,
        ...patch,
      },
    });
  };
  $('opt-local-openai-enabled').addEventListener('change', async (e) => {
    const chk = e.target as HTMLInputElement;
    const enabled = chk.checked;
    const statusEl = $('local-openai-status');
    if (enabled) {
      const rawUrl = ($('opt-local-openai-url') as HTMLInputElement).value.trim() || settings.localOpenAi.baseUrl;
      try {
        const { baseUrl, originPattern } = validateLoopbackBaseUrl(rawUrl);
        const granted = await chrome.permissions.request({ origins: [originPattern] });
        if (!granted) {
          chk.checked = false;
          statusEl.textContent = t('localApi.permDenied');
          return;
        }
        await saveLocalOpenAiPatch({ enabled: true, baseUrl });
      } catch (err) {
        chk.checked = false;
        statusEl.textContent = localizeRuntimeText(
          err instanceof Error ? err.message : String(err),
          locale,
        );
      }
      return;
    }
    const patch: Partial<InkTransSettings> = {
      localOpenAi: { ...settings.localOpenAi, enabled: false },
    };
    if (settings.engine === 'local-openai') {
      patch.engine = 'chrome';
    }
    if (Object.values(settings.sceneEngines).includes('local-openai')) {
      const nextScenes = { ...settings.sceneEngines };
      for (const scene of Object.keys(nextScenes) as TranslateScene[]) {
        if (nextScenes[scene] === 'local-openai') {
          nextScenes[scene] = 'inherit';
        }
      }
      patch.sceneEngines = nextScenes;
    }
    await patchSettings(patch);
  });
  $('opt-local-openai-url').addEventListener('change', (e) => {
    void saveLocalOpenAiPatch({ baseUrl: (e.target as HTMLInputElement).value.trim() });
  });
  $('opt-local-openai-model').addEventListener('change', (e) => {
    void saveLocalOpenAiPatch({ model: (e.target as HTMLInputElement).value.trim() });
  });
  $('opt-local-openai-key').addEventListener('change', (e) => {
    void saveLocalOpenAiPatch({ apiKey: (e.target as HTMLInputElement).value.trim() });
  });
  $('btn-preset-ollama').addEventListener('click', () => {
    ($('opt-local-openai-url') as HTMLInputElement).value = 'http://127.0.0.1:11434/v1';
    void saveLocalOpenAiPatch({ baseUrl: 'http://127.0.0.1:11434/v1' });
  });
  $('btn-preset-lmstudio').addEventListener('click', () => {
    ($('opt-local-openai-url') as HTMLInputElement).value = 'http://127.0.0.1:1234/v1';
    void saveLocalOpenAiPatch({ baseUrl: 'http://127.0.0.1:1234/v1' });
  });
  $('btn-preset-omlx').addEventListener('click', () => {
    ($('opt-local-openai-url') as HTMLInputElement).value = 'http://127.0.0.1:8000/v1';
    void saveLocalOpenAiPatch({ baseUrl: 'http://127.0.0.1:8000/v1' });
  });
  $('btn-local-openai-detect').addEventListener('click', async () => {
    const statusEl = $('local-openai-status');
    const rawUrl = ($('opt-local-openai-url') as HTMLInputElement).value.trim();
    const apiKey = ($('opt-local-openai-key') as HTMLInputElement).value.trim();
    try {
      const { baseUrl, originPattern } = validateLoopbackBaseUrl(rawUrl);
      const granted = await chrome.permissions.request({ origins: [originPattern] });
      if (!granted) {
        statusEl.textContent = t('localApi.permDenied');
        return;
      }
      statusEl.textContent = t('localApi.detecting');
      const models = await sendBg<string[]>({
        type: 'LOCAL_OPENAI_LIST_MODELS',
        config: { baseUrl, apiKey },
      });
      const datalist = $('local-openai-models-datalist');
      datalist.innerHTML = models.map((m) => `<option value="${escapeHtml(m)}"></option>`).join('');
      const modelInput = $('opt-local-openai-model') as HTMLInputElement;
      if (models.length > 0 && !modelInput.value.trim()) {
        modelInput.value = models[0];
        await saveLocalOpenAiPatch({ baseUrl, apiKey, model: models[0], enabled: true });
      } else {
        await saveLocalOpenAiPatch({ baseUrl, apiKey, enabled: true });
      }
      statusEl.textContent =
        models.length > 0 ? t('localApi.detected', { count: models.length }) : t('localApi.detectedEmpty');
    } catch (err) {
      statusEl.textContent = localizeRuntimeText(
        err instanceof Error ? err.message : String(err),
        locale,
      );
    }
  });

  // Chrome warmup
  $('btn-chrome-warmup').addEventListener('click', async () => {
    const detail = $('chrome-detail');
    detail.textContent = t('chrome.warmingUp');
    try {
      const src =
        settings.sourceLang === 'auto'
          ? settings.targetLang === 'zh'
            ? 'en'
            : 'zh'
          : settings.sourceLang;
      const res = await translateWithChromeApi({
        text: src === 'zh' ? '你好' : 'Hello',
        sourceLang: src,
        targetLang: settings.targetLang,
      });
      detail.textContent = t('chrome.warmupOk', {
        src,
        tgt: settings.targetLang,
        ms: res.durationMs,
        sample: res.translatedText,
      });
      const state = await sendBg<AppStateResponse>({ type: 'GET_STATE' });
      chromeStatus = state.chromeStatus;
      renderChromeCard();
    } catch (err) {
      detail.textContent = t('chrome.warmupFailed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // Kokoro controls
  $('opt-tts-engine').addEventListener('change', (e) => {
    void patchSettings({ ttsEngine: (e.target as HTMLSelectElement).value as TtsEngineId });
  });
  $('opt-kokoro-voice').addEventListener('change', (e) => {
    void patchSettings({ kokoroVoice: (e.target as HTMLSelectElement).value });
  });
  $('opt-tts-speed').addEventListener('change', (e) => {
    void patchSettings({ ttsSpeed: Number((e.target as HTMLSelectElement).value) });
  });
  $('btn-kokoro-enable').addEventListener('click', async () => {
    disarmDeleteConfirm('kokoro');
    try {
      if (settings.ttsEngine !== 'kokoro') {
        settings = await sendBg<InkTransSettings>({
          type: 'UPDATE_SETTINGS',
          patch: { ttsEngine: 'kokoro' },
        });
      }
      kokoroStatus = await sendBg<KokoroStatus>({
        type: 'KOKORO_PREPARE',
        mirror: settings.modelMirror,
        voice: settings.kokoroVoice,
      });
      renderAll();
    } catch (err) {
      const el = $('kokoro-error');
      el.classList.remove('hidden');
      el.textContent = localizeRuntimeText(err instanceof Error ? err.message : String(err), locale);
    }
  });
  $('btn-kokoro-preview').addEventListener('click', async () => {
    $('kokoro-error').classList.add('hidden');
    try {
      await sendBg({
        type: 'KOKORO_SPEAK',
        text: 'Hello! This is InkTrans speaking locally inside Chrome with Kokoro neural voice.',
        voice: settings.kokoroVoice,
        speed: settings.ttsSpeed,
      });
    } catch (err) {
      const el = $('kokoro-error');
      el.classList.remove('hidden');
      el.textContent = localizeRuntimeText(err instanceof Error ? err.message : String(err), locale);
    }
  });
  $('btn-kokoro-stop').addEventListener('click', async () => {
    kokoroStatus = await sendBg<KokoroStatus>({ type: 'KOKORO_STOP' });
    renderKokoroCard();
  });
  $('btn-kokoro-unload').addEventListener('click', async () => {
    disarmDeleteConfirm('kokoro');
    kokoroStatus = await sendBg<KokoroStatus>({ type: 'KOKORO_UNLOAD' });
    settings = await sendBg<InkTransSettings>({
      type: 'UPDATE_SETTINGS',
      patch: { ttsEngine: 'system' },
    });
    renderAll();
  });
  $('btn-kokoro-delete').addEventListener('click', async () => {
    if (!pendingDeleteConfirm.has('kokoro')) {
      armDeleteConfirm('kokoro');
      renderKokoroCard();
      return;
    }
    disarmDeleteConfirm('kokoro');
    kokoroStatus = await sendBg<KokoroStatus>({ type: 'KOKORO_CLEAR_CACHE' });
    settings = await sendBg<InkTransSettings>({
      type: 'UPDATE_SETTINGS',
      patch: { ttsEngine: 'system' },
    });
    renderAll();
  });
  $('btn-kokoro-delete-cancel').addEventListener('click', () => {
    disarmDeleteConfirm('kokoro');
    renderKokoroCard();
  });

  // Scene routing presets
  $('preset-light').addEventListener('click', () => {
    void patchSettings({
      engine: 'chrome',
      enabledLocalModels: ['qwen3-0.6b'],
      maxResidentModels: 1,
      sceneEngines: {
        page: 'chrome',
        selection: 'qwen3-0.6b',
        input: 'qwen3-0.6b',
        subtitle: 'chrome',
        panel: 'qwen3-0.6b',
      },
    });
  });
  $('preset-balanced').addEventListener('click', () => {
    void patchSettings({
      engine: 'chrome',
      enabledLocalModels: ['hy-mt-1.8b'],
      maxResidentModels: 1,
      sceneEngines: {
        page: 'chrome',
        selection: 'hy-mt-1.8b',
        input: 'hy-mt-1.8b',
        subtitle: 'hy-mt-1.8b',
        panel: 'hy-mt-1.8b',
      },
    });
  });
  $('preset-pro').addEventListener('click', () => {
    void patchSettings({
      engine: 'hy-mt-1.8b',
      enabledLocalModels: ['hy-mt-1.8b', 'translategemma-4b'],
      maxResidentModels: 2,
      sceneEngines: {
        page: 'chrome',
        selection: 'hy-mt-1.8b',
        input: 'hy-mt-1.8b',
        subtitle: 'hy-mt-1.8b',
        panel: 'translategemma-4b',
      },
    });
  });

  $('opt-global-engine').addEventListener('change', (e) => {
    void patchSettings({ engine: (e.target as HTMLSelectElement).value as EngineId });
  });

  document.querySelectorAll<HTMLSelectElement>('[data-scene-engine]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const scene = sel.dataset.sceneEngine as TranslateScene;
      const val = sel.value as SceneEngineOption;
      void patchSettings({
        sceneEngines: { ...settings.sceneEngines, [scene]: val },
      });
    });
  });

  // Webpage & layout
  $('opt-source-lang').addEventListener('change', (e) => {
    void patchSettings({ sourceLang: (e.target as HTMLSelectElement).value });
  });
  $('opt-target-lang').addEventListener('change', (e) => {
    void patchSettings({ targetLang: (e.target as HTMLSelectElement).value });
  });
  $('opt-bilingual-style').addEventListener('change', (e) => {
    void patchSettings({ bilingualStyle: (e.target as HTMLSelectElement).value as BilingualStyle });
  });
  $('opt-bilingual-position').addEventListener('change', (e) => {
    void patchSettings({
      bilingualPosition: (e.target as HTMLSelectElement).value as BilingualPosition,
    });
  });
  $('opt-translation-style').addEventListener('change', (e) => {
    void patchSettings({
      translationStyle: (e.target as HTMLSelectElement).value as TranslationStyle,
    });
  });
  $('opt-bilingual-blur').addEventListener('change', (e) => {
    void patchSettings({ bilingualBlurMode: (e.target as HTMLInputElement).checked });
  });
  $('opt-use-page-context').addEventListener('change', (e) => {
    void patchSettings({ usePageContext: (e.target as HTMLInputElement).checked });
  });
  $('opt-translate-title').addEventListener('change', (e) => {
    void patchSettings({ translatePageTitle: (e.target as HTMLInputElement).checked });
  });
  $('opt-site-continue').addEventListener('change', (e) => {
    void patchSettings({ siteAutoContinueEnabled: (e.target as HTMLInputElement).checked });
  });
  $('opt-floating-dock').addEventListener('change', (e) => {
    void patchSettings({ floatingDockEnabled: (e.target as HTMLInputElement).checked });
  });
  $('opt-hover-translate').addEventListener('change', (e) => {
    void patchSettings({ hoverTranslateEnabled: (e.target as HTMLInputElement).checked });
  });
  $('opt-hover-key').addEventListener('change', (e) => {
    void patchSettings({ hoverTriggerKey: (e.target as HTMLSelectElement).value as HoverTriggerKey });
  });

  for (const id of ['txt-always-domains', 'txt-never-domains', 'txt-sel-disabled']) {
    $(id).addEventListener('input', () => dirtyTextareas.add(id));
  }
  $('btn-save-domains').addEventListener('click', () => {
    void saveDomainTextareas(
      [
        ['txt-always-domains', 'alwaysTranslateDomains'],
        ['txt-never-domains', 'neverTranslateDomains'],
      ],
      'domain-save-msg',
    );
  });

  // Selection & input
  $('opt-selection').addEventListener('change', (e) => {
    void patchSettings({ selectionPopupEnabled: (e.target as HTMLInputElement).checked });
  });
  $('btn-save-sel-domains').addEventListener('click', () => {
    void saveDomainTextareas([['txt-sel-disabled', 'selectionDisabledDomains']], 'sel-domain-save-msg');
  });
  $('opt-input-translate').addEventListener('change', (e) => {
    void patchSettings({ inputTranslateEnabled: (e.target as HTMLInputElement).checked });
  });
  $('opt-input-auto-lang').addEventListener('change', (e) => {
    void patchSettings({ inputAutoPageLang: (e.target as HTMLInputElement).checked });
  });
  $('opt-triple-space').addEventListener('change', (e) => {
    void patchSettings({ inputTriggerTripleSpace: (e.target as HTMLInputElement).checked });
  });
  $('opt-input-lang').addEventListener('change', (e) => {
    void patchSettings({ inputTargetLang: (e.target as HTMLSelectElement).value });
  });

  // Subtitles
  $('opt-subtitle-enabled').addEventListener('change', (e) => {
    void patchSettings({ subtitleEnabled: (e.target as HTMLInputElement).checked });
  });
  $('opt-subtitle-mode').addEventListener('change', (e) => {
    void patchSettings({
      subtitleDisplayMode: (e.target as HTMLSelectElement)
        .value as InkTransSettings['subtitleDisplayMode'],
    });
  });
  $('opt-subtitle-size').addEventListener('change', (e) => {
    void patchSettings({
      subtitleFontSize: (e.target as HTMLSelectElement)
        .value as InkTransSettings['subtitleFontSize'],
    });
  });

  // Glossary & history
  $('btn-opt-gloss-add').addEventListener('click', async () => {
    const srcEl = $('opt-gloss-src') as HTMLInputElement;
    const tgtEl = $('opt-gloss-tgt') as HTMLInputElement;
    const source = srcEl.value.trim();
    const target = tgtEl.value.trim();
    if (!source || !target) {
      glossaryError = { key: 'glossary.fieldsRequired' };
      renderGlossaryMsg();
      return;
    }
    // 同原文的旧词条由后台在写锁内替换，避免整表写回覆盖其他页面的改动
    const entry: GlossaryEntry = {
      id: `g_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      source,
      target,
    };
    // 失败时保留输入，便于重试
    if (await runGlossaryOp({ type: 'GLOSSARY_UPSERT', entry })) {
      srcEl.value = '';
      tgtEl.value = '';
    }
    renderGlossary();
  });
  $('btn-gloss-batch-toggle').addEventListener('click', () => {
    $('gloss-batch-box').classList.toggle('hidden');
  });
  $('btn-gloss-export-csv').addEventListener('click', () => {
    triggerTextDownload('inktrans-glossary.csv', exportGlossaryCsv(glossary), 'text/csv;charset=utf-8');
  });
  $('btn-gloss-batch-apply').addEventListener('click', async () => {
    const raw = ($('txt-gloss-batch') as HTMLTextAreaElement).value;
    const parsed = parseGlossaryBatchText(raw);
    if (!parsed.length) {
      glossaryError = { key: 'glossary.batchEmpty' };
      renderGlossaryMsg();
      return;
    }
    let okCount = 0;
    for (const entry of parsed) {
      if (await runGlossaryOp({ type: 'GLOSSARY_UPSERT', entry })) okCount += 1;
    }
    ($('txt-gloss-batch') as HTMLTextAreaElement).value = '';
    $('gloss-batch-box').classList.add('hidden');
    const msgEl = $('opt-glossary-msg');
    msgEl.textContent = t('glossary.batchImported', { count: okCount });
    msgEl.classList.remove('hidden');
    renderGlossary();
  });

  // Vocabulary notebook
  $('opt-vocab-search').addEventListener('input', (e) => {
    vocabFilter = (e.target as HTMLInputElement).value;
    renderVocab();
  });
  $('btn-vocab-export-anki').addEventListener('click', () => {
    triggerTextDownload('inktrans-anki.tsv', exportVocabAnkiTsv(vocab), 'text/tab-separated-values;charset=utf-8');
  });
  $('btn-vocab-clear').addEventListener('click', async () => {
    vocab = await sendBg<VocabItem[]>({ type: 'CLEAR_VOCAB' });
    renderVocab();
  });

  // Backup & Restore
  const backupFileInput = $('backup-file-input') as HTMLInputElement;
  $('btn-backup-export').addEventListener('click', () => {
    const payload = buildBackupPayload({ settings, glossary, vocab, history });
    const stamp = new Date().toISOString().slice(0, 10);
    triggerTextDownload(
      `inktrans-backup-${stamp}.json`,
      JSON.stringify(payload, null, 2),
      'application/json;charset=utf-8',
    );
  });
  $('btn-backup-import-merge').addEventListener('click', () => {
    pendingBackupImportMode = 'merge';
    backupFileInput.click();
  });
  $('btn-backup-import-replace').addEventListener('click', () => {
    pendingBackupImportMode = 'replace';
    backupFileInput.click();
  });
  backupFileInput.addEventListener('change', async () => {
    const file = backupFileInput.files?.[0];
    backupFileInput.value = '';
    if (!file) return;
    const msgEl = $('backup-msg');
    try {
      const rawJson = await file.text();
      const restored = await sendBg<{
        settings: InkTransSettings;
        glossary: GlossaryEntry[];
        vocab: VocabItem[];
      }>({
        type: 'IMPORT_BACKUP',
        rawJson,
        mode: pendingBackupImportMode,
      });
      settings = restored.settings;
      glossary = restored.glossary;
      vocab = restored.vocab;
      msgEl.textContent = t('backup.done', { gloss: glossary.length, vocab: vocab.length });
      msgEl.classList.remove('hidden');
      renderAll();
    } catch (err) {
      msgEl.textContent = t('backup.failed', {
        error: localizeRuntimeText(err instanceof Error ? err.message : String(err), locale),
      });
      msgEl.classList.remove('hidden');
    }
  });

  $('btn-opt-clear-history').addEventListener('click', async () => {
    history = await sendBg<HistoryItem[]>({ type: 'CLEAR_HISTORY' });
    renderHistory();
  });
}

function initRewardCard() {
  const card = document.getElementById('reward-card');
  const img = document.getElementById('reward-img') as HTMLImageElement | null;
  if (!card || !img) return;
  const sync = () => {
    card.hidden = !img.naturalWidth;
  };
  img.addEventListener('load', sync);
  img.addEventListener('error', sync);
  if (img.complete) sync();
}

async function init() {
  // 先按浏览器语言渲染静态文案，读到设置后若 uiLocale 不同再切换
  syncLocale();
  bindEvents();
  initRewardCard();
  connectPort();

  const initialHash = location.hash.replace('#', '');
  if (
    ['models', 'scenes', 'webpage', 'interaction', 'subtitle', 'data', 'about'].includes(
      initialHash,
    )
  ) {
    switchSection(initialHash);
  }

  try {
    const state = await sendBg<AppStateResponse>({ type: 'GET_STATE' });
    settings = state.settings;
    chromeStatus = state.chromeStatus;
    allModelsStatus = state.allModelsStatus;
    kokoroStatus = state.kokoroStatus;
    glossary = state.glossary;
    history = state.history;
    vocab = state.vocab ?? [];
    renderAll();
  } catch (err) {
    console.error('Failed to load InkTrans options state:', err);
  }

  // 其他页面（工作台、划词胶囊等）改动设置后同步本地快照，避免旧快照覆盖新值
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const glossaryChange = changes[STORAGE_KEYS.GLOSSARY];
    if (glossaryChange) {
      // 其他页面增删术语后刷新列表；新增词条的输入框不在列表内，不受影响
      glossary = Array.isArray(glossaryChange.newValue)
        ? (glossaryChange.newValue as GlossaryEntry[])
        : [];
      renderGlossary();
    }
    const vocabChange = changes[STORAGE_KEYS.VOCAB];
    if (vocabChange) {
      vocab = Array.isArray(vocabChange.newValue) ? (vocabChange.newValue as VocabItem[]) : [];
      renderVocab();
    }
    const change = changes[STORAGE_KEYS.SETTINGS];
    if (!change?.newValue) return;
    settings = mergeSettings(change.newValue as Partial<InkTransSettings>);
    renderAll();
  });
}

void init();
