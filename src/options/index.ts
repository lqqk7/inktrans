import { translateWithChromeApi } from '../engines/chrome-translator.js';
import { getLanguageDef, LANGUAGES } from '../shared/languages.js';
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
import { DEFAULT_SETTINGS } from '../shared/storage.js';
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
  TtsEngineId,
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
let port: chrome.runtime.Port | null = null;
const pendingDeleteConfirm = new Set<string>();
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

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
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
  srcSel.innerHTML = '<option value="auto">自动检测</option>';
  tgtSel.innerHTML = '';
  inputSel.innerHTML = '';
  for (const l of LANGUAGES) {
    const label = `${l.nameZh} (${l.nativeName})`;
    srcSel.insertAdjacentHTML('beforeend', `<option value="${l.code}">${label}</option>`);
    tgtSel.insertAdjacentHTML('beforeend', `<option value="${l.code}">${label}</option>`);
    inputSel.insertAdjacentHTML('beforeend', `<option value="${l.code}">${label}</option>`);
  }

  const voiceSel = $('opt-kokoro-voice') as HTMLSelectElement;
  voiceSel.innerHTML = '';
  for (const v of KOKORO_VOICES) {
    voiceSel.insertAdjacentHTML('beforeend', `<option value="${v.id}">${v.label}</option>`);
  }
}

function getModelLoadStateTag(id: LocalTranslationModelId): string {
  const st = allModelsStatus?.models[id];
  if (!st) return '（未下载）';
  if (st.state === 'ready') return '（已加载）';
  if (st.state === 'loading') return '（加载中）';
  if (st.state === 'downloading') return '（下载中）';
  return st.cached ? '（未加载）' : '（未下载）';
}

function populateEngineSelects() {
  const globalSel = $('opt-global-engine') as HTMLSelectElement;

  const buildModelOptions = (includeInherit: boolean) => {
    const opts: string[] = [];
    if (includeInherit) {
      opts.push(`<option value="inherit">跟随全局默认 (${getEngineDisplayName(settings.engine)})</option>`);
    }
    opts.push(`<option value="chrome">${CHROME_BUILTIN_SPEC.shortLabel} · 0 MB 极速</option>`);
    for (const m of LOCAL_TRANSLATION_MODELS) {
      const sizeShort = m.sizeQ4f16Label.replace(/\s*\([^)]*\)/, '');
      const stateTag = getModelLoadStateTag(m.id);
      opts.push(`<option value="${m.id}">${m.shortLabel} · ${sizeShort}${stateTag}</option>`);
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
    ? `${allModelsStatus.gpuName || 'WebGPU 可用'}${allModelsStatus.fp16Supported ? ' · FP16' : ''}`
    : '未检测到 WebGPU（仅 Chrome 原生可用）';

  const count = allModelsStatus.loadedModelIds.length;
  resEl.textContent = `常驻显存：${count} / ${settings.maxResidentModels} 个`;
  unloadAllBtn.disabled = count === 0;
}

function renderChromeCard() {
  const pill = $('chrome-pill');
  const detail = $('chrome-detail');
  const availMap: Record<string, { label: string; cls: string }> = {
    available: { label: '端侧就绪', cls: 'ready' },
    downloadable: { label: '按需下载语言包', cls: '' },
    downloading: { label: '语言包下载中', cls: 'busy' },
    unavailable: { label: '当前语对暂不可用', cls: 'busy' },
    unsupported: { label: '需 Chrome 138+', cls: 'busy' },
  };
  const info = availMap[chromeStatus.samplePairAvailability] ?? availMap.unsupported;
  pill.textContent = info.label;
  pill.className = `state-pill ${info.cls}`;

  detail.textContent = chromeStatus.translatorSupported
    ? `Translator API 可用 · LanguageDetector ${chromeStatus.detectorSupported ? '可用' : '降级启发式'} · 当前默认语对状态：${chromeStatus.samplePairAvailability}`
    : '当前浏览器未检测到 Translator API，请升级桌面版 Chrome 138+ 或直接使用下方本地模型。';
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

  let pillText = '未下载';
  let pillCls = '';
  if (state === 'ready') {
    pillText = '已启用 · 常驻显存';
    pillCls = 'ready';
  } else if (state === 'downloading') {
    pillText = `下载中 ${st?.progress ?? 0}%`;
    pillCls = 'busy';
  } else if (state === 'loading') {
    pillText = st && st.progress > 0 ? `加载中 ${st.progress}%` : '加载中...';
    pillCls = 'busy';
  } else if (state === 'error') {
    pillText = '加载异常';
    pillCls = 'busy';
  } else if (isDownloaded) {
    pillText = isEnabled ? '已缓存 · 待常驻' : '已卸载 · 不占内存';
    pillCls = '';
  }

  const cacheText = isResident
    ? `常驻显存中${st && st.loadedBytes > 0 ? ` · 本地缓存 ${formatBytes(st.loadedBytes)}` : ''}`
    : isDownloaded
      ? `已下载至本地${st && st.loadedBytes > 0 ? ` (${formatBytes(st.loadedBytes)})` : ''} · 当前不占内存`
      : '尚未下载权重文件';

  const progressHtml = isBusy
    ? `<div class="progress-wrap">
         <div class="progress-head">
           <span class="small">${escapeHtml(st?.currentFile || '处理中...')} ${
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
    ? `<div class="alert-error">${escapeHtml(st.error)}</div>`
    : '';

  const chips = spec.bestScenes
    .map((s) => `<span class="scene-chip">${escapeHtml(s)}</span>`)
    .join('');

  const noWebGpu = !allModelsStatus?.webgpuSupported;

  // Un-downloaded: single Download & Enable action.
  // Downloaded: explicit Enable (resident) / Unload (free memory, keep cache) / Delete (remove files).
  let actionsHtml = '';
  if (!isDownloaded) {
    actionsHtml = `
      <button class="btn-ink btn-model-enable" data-model-id="${spec.id}" ${isBusy || noWebGpu ? 'disabled' : ''}>
        ${state === 'downloading' ? '下载中...' : state === 'loading' ? '加载中...' : `下载并启用 (${sizeShort})`}
      </button>
    `;
  } else {
    const enableBtnHtml = isResident
      ? `<button class="btn-ok-active" disabled>已启用（常驻）</button>`
      : `<button class="btn-ink btn-model-enable" data-model-id="${spec.id}" ${isBusy || noWebGpu ? 'disabled' : ''}>${isBusy ? '加载中...' : '启用（常驻）'}</button>`;

    const canUnload = !isBusy && (isResident || isEnabled);
    const unloadBtnHtml = `<button class="btn-outline btn-model-unload" data-model-id="${spec.id}" ${canUnload ? '' : 'disabled'}>${canUnload ? '卸载' : '已卸载'}</button>`;

    const deleteBtnHtml = confirmingDelete
      ? `<button class="btn-danger-solid btn-model-delete-confirm" data-model-id="${spec.id}" ${isBusy ? 'disabled' : ''}>确认删除？</button>
         <button class="btn-outline btn-model-delete-cancel" data-model-id="${spec.id}">取消</button>`
      : `<button class="btn-ghost-danger btn-model-delete" data-model-id="${spec.id}" ${isBusy ? 'disabled' : ''}>删除</button>`;

    actionsHtml = `${enableBtnHtml}${unloadBtnHtml}${deleteBtnHtml}`;
  }

  return `
    <div class="card model-card ${isResident ? 'enabled' : ''}" data-model-card="${spec.id}">
      <div class="model-head">
        <div class="model-title-group">
          <div class="model-name-row">
            <span class="model-name">${escapeHtml(spec.labelZh)}</span>
            <span class="tag ${spec.id === 'hy-mt-1.8b' ? 'tag-accent' : 'tag-neutral'}">${escapeHtml(spec.tierTag)}</span>
            ${spec.supportsGlossary ? '<span class="tag tag-neutral">支持术语表</span>' : ''}
          </div>
          <div class="model-repo">${escapeHtml(spec.repoId)} · ${escapeHtml(spec.languagesNote)}</div>
        </div>
        <div class="model-head-right">
          <span class="state-pill ${pillCls}">${pillText}</span>
        </div>
      </div>

      <p class="model-desc">${escapeHtml(spec.descriptionZh)}</p>

      <div class="spec-grid">
        <div class="spec-item"><span class="spec-k">下载体量</span><span class="spec-v">${escapeHtml(sizeLabel)}</span></div>
        <div class="spec-item"><span class="spec-k">显存 / 统一内存占用</span><span class="spec-v">${escapeHtml(spec.vramRequirement)}</span></div>
        <div class="spec-item"><span class="spec-k">推荐设备配置</span><span class="spec-v">${escapeHtml(spec.deviceAdvice)}</span></div>
        <div class="spec-item"><span class="spec-k">实测 / 预期速度</span><span class="spec-v">${escapeHtml(spec.speedProfile)}</span></div>
      </div>

      <div class="scene-chips">
        <span class="muted small">适合场景：</span>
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
      const patch = disableLocalModelInSettings(settings, id);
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
      const patch = disableLocalModelInSettings(settings, id);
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
  let pillText = '未下载';
  let pillCls = '';
  if (isResident) {
    pillText = ks.speaking ? '朗读中...' : '已启用 · 常驻内存';
    pillCls = 'ready';
  } else if (ks.state === 'downloading') {
    pillText = `下载中 ${ks.progress}%`;
    pillCls = 'busy';
  } else if (ks.state === 'loading') {
    pillText = ks.progress > 0 ? `加载中 ${ks.progress}%` : '加载中...';
    pillCls = 'busy';
  } else if (ks.state === 'error') {
    pillText = '加载异常';
    pillCls = 'busy';
  } else if (isDownloaded) {
    pillText = isActiveEngine ? '已缓存 · 待常驻' : '已卸载 · 不占内存';
  }
  pill.textContent = pillText;
  pill.className = `state-pill ${pillCls}`;

  $('card-kokoro').classList.toggle('enabled', isResident);

  $('kokoro-progress-wrap').classList.toggle('hidden', !isBusy);
  if (isBusy) {
    $('kokoro-progress-file').textContent =
      ks.currentFile +
      (ks.totalBytes > 0 ? ` (${formatBytes(ks.loadedBytes)} / ${formatBytes(ks.totalBytes)})` : '');
    $('kokoro-progress-pct').textContent = `${ks.progress}%`;
    ($('kokoro-progress-bar') as HTMLElement).style.width = `${ks.progress}%`;
  }

  const errEl = $('kokoro-error');
  errEl.classList.toggle('hidden', !ks.error);
  errEl.textContent = ks.error ?? '';

  $('kokoro-cache-note').textContent = isResident
    ? `常驻内存中${ks.loadedBytes > 0 ? ` · 本地缓存 ${formatBytes(ks.loadedBytes)}` : ''}`
    : isDownloaded
      ? `已下载至本地${ks.loadedBytes > 0 ? ` (${formatBytes(ks.loadedBytes)})` : ''} · 当前不占内存`
      : '尚未下载语音模型（点「下载并启用」或「试听」自动拉取）';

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
        ? '下载中...'
        : ks.state === 'loading'
          ? '加载中...'
          : '下载并启用 (~88 MB)';
    btnUnload.classList.add('hidden');
    btnDel.classList.add('hidden');
    btnDelCancel.classList.add('hidden');
  } else {
    if (isResident) {
      btnEnable.className = 'btn-ok-active';
      btnEnable.disabled = true;
      btnEnable.textContent = '已启用（常驻）';
    } else {
      btnEnable.className = 'btn-ink';
      btnEnable.disabled = isBusy;
      btnEnable.textContent = isBusy ? '加载中...' : '启用（常驻）';
    }

    const canUnload = !isBusy && (isResident || isActiveEngine);
    btnUnload.classList.remove('hidden');
    btnUnload.disabled = !canUnload;
    btnUnload.textContent = canUnload ? '卸载' : '已卸载';

    btnDel.classList.remove('hidden');
    btnDel.disabled = isBusy;
    if (confirmingDelete) {
      btnDel.className = 'btn-danger-solid';
      btnDel.textContent = '确认删除？';
      btnDelCancel.classList.remove('hidden');
    } else {
      btnDel.className = 'btn-ghost-danger';
      btnDel.textContent = '删除';
      btnDelCancel.classList.add('hidden');
    }
  }

  btnPrev.disabled = isBusy;
  btnStop.classList.toggle('hidden', !ks.speaking);
}

function renderFormValues() {
  ($('opt-mirror') as HTMLSelectElement).value = settings.modelMirror;
  ($('opt-dtype') as HTMLSelectElement).value = settings.modelDtype;
  ($('opt-max-resident') as HTMLSelectElement).value = String(settings.maxResidentModels);
  ($('opt-auto-unload') as HTMLSelectElement).value = String(settings.autoUnloadMinutes);
  ($('opt-auto-restore') as HTMLInputElement).checked = settings.autoRestoreOnStartup !== false;

  ($('opt-tts-engine') as HTMLSelectElement).value = settings.ttsEngine;
  ($('opt-kokoro-voice') as HTMLSelectElement).value = settings.kokoroVoice;
  ($('opt-tts-speed') as HTMLSelectElement).value = String(settings.ttsSpeed);

  ($('opt-source-lang') as HTMLSelectElement).value = settings.sourceLang;
  ($('opt-target-lang') as HTMLSelectElement).value = settings.targetLang;
  ($('opt-bilingual-style') as HTMLSelectElement).value = settings.bilingualStyle;
  ($('opt-bilingual-position') as HTMLSelectElement).value = settings.bilingualPosition;
  ($('opt-translate-title') as HTMLInputElement).checked = settings.translatePageTitle !== false;
  ($('opt-site-continue') as HTMLInputElement).checked = settings.siteAutoContinueEnabled !== false;
  ($('opt-floating-dock') as HTMLInputElement).checked = settings.floatingDockEnabled !== false;
  ($('opt-hover-translate') as HTMLInputElement).checked = settings.hoverTranslateEnabled !== false;
  ($('opt-hover-key') as HTMLSelectElement).value = settings.hoverTriggerKey;

  ($('txt-always-domains') as HTMLTextAreaElement).value = (
    settings.alwaysTranslateDomains ?? []
  ).join('\n');
  ($('txt-never-domains') as HTMLTextAreaElement).value = (
    settings.neverTranslateDomains ?? []
  ).join('\n');

  ($('opt-selection') as HTMLInputElement).checked = settings.selectionPopupEnabled;
  ($('txt-sel-disabled') as HTMLTextAreaElement).value = (
    settings.selectionDisabledDomains ?? []
  ).join('\n');
  ($('opt-input-translate') as HTMLInputElement).checked = settings.inputTranslateEnabled;
  ($('opt-input-auto-lang') as HTMLInputElement).checked = settings.inputAutoPageLang !== false;
  ($('opt-triple-space') as HTMLInputElement).checked = settings.inputTriggerTripleSpace;
  ($('opt-input-lang') as HTMLSelectElement).value = settings.inputTargetLang;

  ($('opt-subtitle-enabled') as HTMLInputElement).checked = settings.subtitleEnabled !== false;
  ($('opt-subtitle-mode') as HTMLSelectElement).value = settings.subtitleDisplayMode;
  ($('opt-subtitle-size') as HTMLSelectElement).value = settings.subtitleFontSize;
}

function renderGlossary() {
  const box = $('opt-glossary-list');
  if (!glossary.length) {
    box.innerHTML = '<div class="muted small">暂无术语词条。</div>';
    return;
  }
  box.innerHTML = '';
  for (const item of glossary) {
    const row = document.createElement('div');
    row.className = 'data-row';
    row.innerHTML = `<div><strong>${escapeHtml(item.source)}</strong> → ${escapeHtml(item.target)}</div>`;
    const del = document.createElement('button');
    del.className = 'btn-ghost-danger';
    del.textContent = '删除';
    del.addEventListener('click', async () => {
      glossary = glossary.filter((g) => g.id !== item.id);
      await sendBg({ type: 'SAVE_GLOSSARY', entries: glossary });
      renderGlossary();
    });
    row.appendChild(del);
    box.appendChild(row);
  }
}

function renderHistory() {
  $('opt-history-count').textContent = `共 ${history.length} 条本地记录`;
  const box = $('opt-history-list');
  if (!history.length) {
    box.innerHTML = '<div class="muted small">暂无翻译历史。</div>';
    return;
  }
  box.innerHTML = '';
  for (const item of history) {
    const srcName = getLanguageDef(item.sourceLang).nameZh;
    const tgtName = getLanguageDef(item.targetLang).nameZh;
    const engName = getEngineDisplayName(item.engine);
    const card = document.createElement('div');
    card.className = 'hist-card';
    card.innerHTML = `
      <div class="hist-src">${escapeHtml(item.sourceText)}</div>
      <div class="hist-tgt">${escapeHtml(item.translatedText)}</div>
      <div class="hist-meta">
        <span>${srcName} → ${tgtName} · ${escapeHtml(engName)}</span>
        <span>${item.durationMs} ms</span>
      </div>
    `;
    box.appendChild(card);
  }
}

function renderAll() {
  renderSidebarHardware();
  renderChromeCard();
  renderLocalModelsList();
  renderKokoroCard();
  populateEngineSelects();
  renderFormValues();
  renderGlossary();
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

function parseDomainLines(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/\r?\n|,/)
        .map((s) => normalizeDomain(s))
        .filter(Boolean),
    ),
  );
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

  // Chrome warmup
  $('btn-chrome-warmup').addEventListener('click', async () => {
    const detail = $('chrome-detail');
    detail.textContent = '正在请求 Chrome 下载 / 预热语言包...';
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
      detail.textContent = `预热成功（${src} → ${settings.targetLang}，耗时 ${res.durationMs} ms，样例：${res.translatedText}）`;
      const state = await sendBg<AppStateResponse>({ type: 'GET_STATE' });
      chromeStatus = state.chromeStatus;
      renderChromeCard();
    } catch (err) {
      detail.textContent = `预热失败：${err instanceof Error ? err.message : String(err)}`;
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
      el.textContent = err instanceof Error ? err.message : String(err);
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
      el.textContent = err instanceof Error ? err.message : String(err);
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

  $('btn-save-domains').addEventListener('click', async () => {
    const always = parseDomainLines(($('txt-always-domains') as HTMLTextAreaElement).value);
    const never = parseDomainLines(($('txt-never-domains') as HTMLTextAreaElement).value);
    await patchSettings({ alwaysTranslateDomains: always, neverTranslateDomains: never });
    $('domain-save-msg').textContent = '已保存';
    setTimeout(() => {
      $('domain-save-msg').textContent = '';
    }, 1500);
  });

  // Selection & input
  $('opt-selection').addEventListener('change', (e) => {
    void patchSettings({ selectionPopupEnabled: (e.target as HTMLInputElement).checked });
  });
  $('btn-save-sel-domains').addEventListener('click', async () => {
    const list = parseDomainLines(($('txt-sel-disabled') as HTMLTextAreaElement).value);
    await patchSettings({ selectionDisabledDomains: list });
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
    if (!source || !target) return;
    glossary = [
      { id: `g_${Date.now()}`, source, target },
      ...glossary.filter((g) => g.source.toLowerCase() !== source.toLowerCase()),
    ];
    await sendBg({ type: 'SAVE_GLOSSARY', entries: glossary });
    srcEl.value = '';
    tgtEl.value = '';
    renderGlossary();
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
  populateStaticSelects();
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
    renderAll();
  } catch (err) {
    console.error('Failed to load InkTrans options state:', err);
  }
}

void init();
