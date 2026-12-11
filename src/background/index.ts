import type {
  AppStateResponse,
  RuntimeMessage,
  StreamPortClientMessage,
  StreamPortServerMessage,
} from '../shared/messages.js';
import {
  getLocalModelSpec,
  isLocalModelId,
  KOKORO_MODEL_ID,
} from '../shared/models.js';
import { resolveEngineForScene } from '../shared/rules.js';
import {
  appendHistory,
  clearHistory,
  getGlossary,
  getHistory,
  getSettings,
  saveGlossary,
  saveSettings,
} from '../shared/storage.js';
import type {
  AllModelsStatus,
  ChromeEngineStatus,
  EngineId,
  KokoroStatus,
  LocalTranslationModelId,
  ModelStatus,
  TranslateRequest,
  TranslateResult,
} from '../shared/types.js';

const OFFSCREEN_URL = 'offscreen.html';
let creatingOffscreen: Promise<void> | null = null;

const MAX_CACHE_ENTRIES = 600;
const translationCache = new Map<string, TranslateResult>();

const streamPortsByRequest = new Map<string, chrome.runtime.Port>();
const connectedPorts = new Set<chrome.runtime.Port>();

function makeEmptyModelStatus(id: LocalTranslationModelId): ModelStatus {
  const spec = getLocalModelSpec(id);
  return {
    state: 'idle',
    localModelId: spec.id,
    modelId: spec.repoId,
    mirror: 'huggingface',
    dtype: null,
    progress: 0,
    loadedBytes: 0,
    totalBytes: 0,
    currentFile: '',
    cached: false,
    webgpuSupported: false,
    fp16Supported: false,
    gpuName: '',
  };
}

let cachedAllModels: AllModelsStatus = {
  webgpuSupported: false,
  fp16Supported: false,
  gpuName: '',
  loadedModelIds: [],
  models: {
    'qwen3-0.6b': makeEmptyModelStatus('qwen3-0.6b'),
    'hy-mt-1.8b': makeEmptyModelStatus('hy-mt-1.8b'),
    'translategemma-4b': makeEmptyModelStatus('translategemma-4b'),
  },
};

let cachedKokoroStatus: KokoroStatus = {
  state: 'idle',
  modelId: KOKORO_MODEL_ID,
  mirror: 'huggingface',
  voice: 'af_heart',
  progress: 0,
  loadedBytes: 0,
  totalBytes: 0,
  currentFile: '',
  cached: false,
  speaking: false,
};

function cacheKey(req: TranslateRequest, engine: EngineId, glossaryHash: string): string {
  return `${engine}|${req.sourceLang}|${req.targetLang}|${glossaryHash}|${req.text}`;
}

function getCache(key: string): TranslateResult | undefined {
  const hit = translationCache.get(key);
  if (!hit) return undefined;
  translationCache.delete(key);
  translationCache.set(key, hit);
  return hit;
}

function setCache(key: string, val: TranslateResult) {
  if (translationCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = translationCache.keys().next().value;
    if (oldest) translationCache.delete(oldest);
  }
  translationCache.set(key, val);
}

async function ensureOffscreenDocument(): Promise<void> {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
  });
  if (contexts.length > 0) return;

  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  creatingOffscreen = chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: [chrome.offscreen.Reason.WORKERS, chrome.offscreen.Reason.AUDIO_PLAYBACK],
    justification: 'Run local multi-model WebGPU translation worker, Kokoro-82M neural TTS worker, and audio playback',
  });

  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

async function sendToOffscreen<T>(message: RuntimeMessage): Promise<T> {
  await ensureOffscreenDocument();
  const resp = (await chrome.runtime.sendMessage(message)) as
    | { ok: true; data: T }
    | { ok: false; error: string }
    | undefined;

  if (!resp) {
    throw new Error('Offscreen 推理引擎无响应');
  }
  if (!resp.ok) {
    throw new Error(resp.error || '执行失败');
  }
  return resp.data;
}

function broadcastToPorts(msg: StreamPortServerMessage) {
  for (const port of connectedPorts) {
    try {
      port.postMessage(msg);
    } catch {
      connectedPorts.delete(port);
    }
  }
}

async function executeTranslate(req: TranslateRequest): Promise<TranslateResult> {
  const settings = await getSettings();
  const glossary = req.useGlossary === false ? [] : await getGlossary();
  const engine: EngineId = resolveEngineForScene(settings, req.scene, req.engine);
  const glossaryHash =
    isLocalModelId(engine) && glossary.length > 0
      ? glossary.map((g) => `${g.source}=${g.target}`).join(';')
      : '';

  const key = cacheKey(req, engine, glossaryHash);
  const hit = getCache(key);
  if (hit && !req.stream) {
    return { ...hit, requestId: req.requestId, cached: true, durationMs: 0 };
  }

  const result = await sendToOffscreen<TranslateResult>({
    type: 'OFFSCREEN_TRANSLATE',
    target: 'offscreen',
    payload: {
      ...req,
      engine,
      glossary,
      mirror: settings.modelMirror,
      modelDtype: settings.modelDtype,
      maxResidentModels: settings.maxResidentModels,
      autoUnloadMinutes: settings.autoUnloadMinutes,
    },
  });

  setCache(key, result);

  if (req.saveHistory && req.text.trim() && result.translatedText.trim()) {
    await appendHistory({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      sourceText: req.text.trim(),
      translatedText: result.translatedText.trim(),
      sourceLang: result.detectedSourceLang,
      targetLang: result.targetLang,
      engine: result.engine,
      scene: req.scene,
      durationMs: result.durationMs,
      createdAt: Date.now(),
    });
  }

  return result;
}

async function openOptionsPage(section?: string) {
  const baseUrl = chrome.runtime.getURL('options.html');
  const targetUrl = section ? `${baseUrl}#${section}` : baseUrl;
  const existing = await chrome.tabs.query({ url: `${baseUrl}*` });
  if (existing.length > 0 && existing[0].id) {
    await chrome.tabs.update(existing[0].id, { active: true, url: targetUrl });
    if (existing[0].windowId) {
      await chrome.windows.update(existing[0].windowId, { focused: true }).catch(() => {});
    }
    return;
  }
  await chrome.tabs.create({ url: targetUrl });
}

async function toggleFloatingPanelForTab(
  tabId?: number,
): Promise<{ mode: 'floating' | 'options'; open: boolean }> {
  let targetTabId = tabId;
  if (!targetTabId) {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    targetTabId = active?.id;
  }

  if (targetTabId) {
    try {
      const res = (await chrome.tabs.sendMessage(targetTabId, {
        type: 'CONTENT_TOGGLE_FLOATING_PANEL',
      })) as { open?: boolean } | undefined;
      return { mode: 'floating', open: Boolean(res?.open) };
    } catch {
      // Restricted page (chrome://, new tab, etc.) — open wide Options tab instead of a standalone popup window
    }
  }

  await openOptionsPage();
  return { mode: 'options', open: true };
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'inktrans-toggle-page',
      title: '墨译：开启 / 还原当前网页双语对照',
      contexts: ['page'],
    });
    chrome.contextMenus.create({
      id: 'inktrans-translate-selection',
      title: '墨译：翻译选中文本',
      contexts: ['selection'],
    });
    chrome.contextMenus.create({
      id: 'inktrans-toggle-float',
      title: '墨译：打开 / 收起网页翻译浮窗',
      contexts: ['all'],
    });
    chrome.contextMenus.create({
      id: 'inktrans-open-options',
      title: '墨译：打开设置与模型管理中心',
      contexts: ['all'],
    });
  });
});

chrome.action.onClicked.addListener(() => {
  void openOptionsPage();
});

async function restoreResidentModelsOnStartup(): Promise<void> {
  try {
    const settings = await getSettings();
    if (settings.autoRestoreOnStartup === false) return;

    const all = await sendToOffscreen<AllModelsStatus>({
      type: 'OFFSCREEN_MODEL_GET_ALL_STATUS',
      target: 'offscreen',
      mirror: settings.modelMirror,
      modelDtype: settings.modelDtype,
    });
    cachedAllModels = all;

    // Only restore models that are both enabled by user AND already cached on disk (never auto-download on startup)
    const maxSlots = Math.min(3, Math.max(1, settings.maxResidentModels || 1));
    const toRestore = settings.enabledLocalModels
      .filter((id) => {
        const st = all.models[id];
        return Boolean(st?.cached && st.state !== 'ready');
      })
      .slice(0, maxSlots);

    for (const localModelId of toRestore) {
      try {
        cachedAllModels = await sendToOffscreen<AllModelsStatus>({
          type: 'OFFSCREEN_MODEL_PREPARE',
          target: 'offscreen',
          localModelId,
          mirror: settings.modelMirror,
          modelDtype: settings.modelDtype,
          maxResidentModels: maxSlots,
          autoUnloadMinutes: settings.autoUnloadMinutes,
        });
      } catch {
        // Ignore single-model restore failures on startup
      }
    }

    if (settings.ttsEngine === 'kokoro') {
      try {
        const ks = await sendToOffscreen<KokoroStatus>({
          type: 'OFFSCREEN_KOKORO_STATUS',
          target: 'offscreen',
          mirror: settings.modelMirror,
          voice: settings.kokoroVoice,
        });
        if (ks.cached && ks.state !== 'ready') {
          cachedKokoroStatus = await sendToOffscreen<KokoroStatus>({
            type: 'OFFSCREEN_KOKORO_PREPARE',
            target: 'offscreen',
            mirror: settings.modelMirror,
            voice: settings.kokoroVoice,
          });
        }
      } catch {
        // Ignore kokoro startup restore error
      }
    }
  } catch {
    // Ignore startup restore errors
  }
}

chrome.runtime.onStartup.addListener(() => {
  void restoreResidentModelsOnStartup();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'inktrans-toggle-float') {
    void toggleFloatingPanelForTab(tab?.id);
    return;
  }
  if (info.menuItemId === 'inktrans-open-options') {
    void openOptionsPage();
    return;
  }
  if (!tab?.id) return;
  if (info.menuItemId === 'inktrans-toggle-page') {
    chrome.tabs.sendMessage(tab.id, { type: 'CONTENT_TOGGLE_PAGE_TRANSLATE' }).catch(() => {});
  } else if (info.menuItemId === 'inktrans-translate-selection' && info.selectionText) {
    chrome.tabs
      .sendMessage(tab.id, {
        type: 'CONTENT_TRANSLATE_SELECTION',
        text: info.selectionText,
      })
      .catch(() => {});
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (command === 'open-floating-panel') {
    void toggleFloatingPanelForTab(tab?.id);
    return;
  }
  if (!tab?.id) return;
  if (command === 'toggle-page-translate') {
    chrome.tabs.sendMessage(tab.id, { type: 'CONTENT_TOGGLE_PAGE_TRANSLATE' }).catch(() => {});
  }
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'inktrans-stream') return;
  connectedPorts.add(port);

  port.postMessage({
    type: 'MODEL_STATUS_EVENT',
    status: cachedAllModels.models['hy-mt-1.8b'],
    allModels: cachedAllModels,
  } satisfies StreamPortServerMessage);
  port.postMessage({
    type: 'KOKORO_STATUS_EVENT',
    status: cachedKokoroStatus,
  } satisfies StreamPortServerMessage);

  port.onDisconnect.addListener(() => {
    connectedPorts.delete(port);
    for (const [reqId, p] of streamPortsByRequest.entries()) {
      if (p === port) {
        streamPortsByRequest.delete(reqId);
        sendToOffscreen({ type: 'OFFSCREEN_ABORT', target: 'offscreen', requestId: reqId }).catch(
          () => {},
        );
      }
    }
  });

  port.onMessage.addListener((msg: StreamPortClientMessage) => {
    if (msg.type === 'STREAM_ABORT') {
      streamPortsByRequest.delete(msg.requestId);
      sendToOffscreen({
        type: 'OFFSCREEN_ABORT',
        target: 'offscreen',
        requestId: msg.requestId,
      }).catch(() => {});
      return;
    }

    if (msg.type === 'STREAM_TRANSLATE') {
      const req = { ...msg.payload, stream: true };
      streamPortsByRequest.set(req.requestId, port);
      executeTranslate(req)
        .catch((err) => {
          const p = streamPortsByRequest.get(req.requestId);
          streamPortsByRequest.delete(req.requestId);
          if (p) {
            try {
              p.postMessage({
                type: 'STREAM_ERROR',
                requestId: req.requestId,
                error: err instanceof Error ? err.message : String(err),
              } satisfies StreamPortServerMessage);
            } catch {
              // ignore
            }
          }
        })
        .finally(() => {
          streamPortsByRequest.delete(req.requestId);
        });
    }
  });
});

chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
  if ('target' in message && message.target === 'offscreen') {
    return false;
  }

  if (message.type === 'MODEL_STATUS_EVENT') {
    if (message.allModels) {
      cachedAllModels = message.allModels;
    } else {
      cachedAllModels.models[message.status.localModelId] = message.status;
    }
    broadcastToPorts({
      type: 'MODEL_STATUS_EVENT',
      status: message.status,
      allModels: cachedAllModels,
    });
    return false;
  }
  if (message.type === 'KOKORO_STATUS_EVENT') {
    cachedKokoroStatus = message.status;
    broadcastToPorts({ type: 'KOKORO_STATUS_EVENT', status: message.status });
    return false;
  }
  if (message.type === 'OFFSCREEN_STREAM_CHUNK') {
    const port = streamPortsByRequest.get(message.requestId);
    if (port) {
      try {
        port.postMessage({
          type: 'STREAM_CHUNK',
          requestId: message.requestId,
          chunk: message.chunk,
          accumulated: message.accumulated,
        } satisfies StreamPortServerMessage);
      } catch {
        streamPortsByRequest.delete(message.requestId);
      }
    }
    return false;
  }
  if (message.type === 'OFFSCREEN_STREAM_DONE') {
    const port = streamPortsByRequest.get(message.requestId);
    streamPortsByRequest.delete(message.requestId);
    if (port) {
      try {
        port.postMessage({
          type: 'STREAM_DONE',
          requestId: message.requestId,
          result: message.result,
        } satisfies StreamPortServerMessage);
      } catch {
        // ignore
      }
    }
    return false;
  }
  if (message.type === 'OFFSCREEN_STREAM_ERROR') {
    const port = streamPortsByRequest.get(message.requestId);
    streamPortsByRequest.delete(message.requestId);
    if (port) {
      try {
        port.postMessage({
          type: 'STREAM_ERROR',
          requestId: message.requestId,
          error: message.error,
        } satisfies StreamPortServerMessage);
      } catch {
        // ignore
      }
    }
    return false;
  }

  (async () => {
    try {
      switch (message.type) {
        case 'GET_STATE': {
          const [settings, glossary, history] = await Promise.all([
            getSettings(),
            getGlossary(),
            getHistory(),
          ]);
          const [chromeStatus, allModelsStatus, kokoroStatus] = await Promise.all([
            sendToOffscreen<ChromeEngineStatus>({
              type: 'OFFSCREEN_CHROME_STATUS',
              target: 'offscreen',
              sourceLang: settings.sourceLang,
              targetLang: settings.targetLang,
            }),
            sendToOffscreen<AllModelsStatus>({
              type: 'OFFSCREEN_MODEL_GET_ALL_STATUS',
              target: 'offscreen',
              mirror: settings.modelMirror,
              modelDtype: settings.modelDtype,
            }),
            sendToOffscreen<KokoroStatus>({
              type: 'OFFSCREEN_KOKORO_STATUS',
              target: 'offscreen',
              mirror: settings.modelMirror,
              voice: settings.kokoroVoice,
            }),
          ]);
          cachedAllModels = allModelsStatus;
          cachedKokoroStatus = kokoroStatus;
          const primaryLocal = settings.localModelId || 'hy-mt-1.8b';
          const response: AppStateResponse = {
            settings,
            chromeStatus,
            modelStatus: allModelsStatus.models[primaryLocal],
            allModelsStatus,
            kokoroStatus,
            glossary,
            history,
          };
          sendResponse({ ok: true, data: response });
          break;
        }
        case 'UPDATE_SETTINGS': {
          const settings = await saveSettings(message.patch);
          const tabs = await chrome.tabs.query({});
          for (const t of tabs) {
            if (t.id) {
              chrome.tabs
                .sendMessage(t.id, { type: 'BROADCAST_SETTINGS', settings })
                .catch(() => {});
            }
          }
          sendResponse({ ok: true, data: settings });
          break;
        }
        case 'TRANSLATE': {
          const result = await executeTranslate(message.payload);
          sendResponse({ ok: true, data: result });
          break;
        }
        case 'DETECT_LANGUAGE': {
          const lang = await sendToOffscreen<string>({
            type: 'OFFSCREEN_DETECT_LANGUAGE',
            target: 'offscreen',
            text: message.text,
          });
          sendResponse({ ok: true, data: lang });
          break;
        }
        case 'MODEL_GET_ALL_STATUS': {
          const settings = await getSettings();
          const all = await sendToOffscreen<AllModelsStatus>({
            type: 'OFFSCREEN_MODEL_GET_ALL_STATUS',
            target: 'offscreen',
            mirror: settings.modelMirror,
            modelDtype: settings.modelDtype,
          });
          cachedAllModels = all;
          sendResponse({ ok: true, data: all });
          break;
        }
        case 'MODEL_GET_STATUS': {
          const settings = await getSettings();
          const all = await sendToOffscreen<AllModelsStatus>({
            type: 'OFFSCREEN_MODEL_GET_ALL_STATUS',
            target: 'offscreen',
            mirror: settings.modelMirror,
            modelDtype: settings.modelDtype,
          });
          cachedAllModels = all;
          const targetId = message.localModelId ?? settings.localModelId ?? 'hy-mt-1.8b';
          sendResponse({ ok: true, data: all.models[targetId] });
          break;
        }
        case 'MODEL_PREPARE': {
          const settings = await getSettings();
          const localModelId = message.localModelId ?? settings.localModelId ?? 'hy-mt-1.8b';
          const mirror = message.mirror ?? settings.modelMirror;
          const dtype = message.dtype ?? settings.modelDtype;
          const all = await sendToOffscreen<AllModelsStatus>({
            type: 'OFFSCREEN_MODEL_PREPARE',
            target: 'offscreen',
            localModelId,
            mirror,
            modelDtype: dtype,
            maxResidentModels: settings.maxResidentModels,
            autoUnloadMinutes: settings.autoUnloadMinutes,
          });
          cachedAllModels = all;
          sendResponse({ ok: true, data: all.models[localModelId] });
          break;
        }
        case 'MODEL_UNLOAD': {
          const all = await sendToOffscreen<AllModelsStatus>({
            type: 'OFFSCREEN_MODEL_UNLOAD',
            target: 'offscreen',
            localModelId: message.localModelId,
          });
          cachedAllModels = all;
          const targetId = message.localModelId ?? 'hy-mt-1.8b';
          sendResponse({ ok: true, data: all.models[targetId] });
          break;
        }
        case 'MODEL_CLEAR_CACHE': {
          const settings = await getSettings();
          const localModelId = message.localModelId ?? settings.localModelId ?? 'hy-mt-1.8b';
          const all = await sendToOffscreen<AllModelsStatus>({
            type: 'OFFSCREEN_MODEL_CLEAR_CACHE',
            target: 'offscreen',
            localModelId,
            mirror: settings.modelMirror,
            modelDtype: settings.modelDtype,
          });
          cachedAllModels = all;
          translationCache.clear();
          sendResponse({ ok: true, data: all.models[localModelId] });
          break;
        }
        case 'KOKORO_GET_STATUS': {
          const settings = await getSettings();
          const status = await sendToOffscreen<KokoroStatus>({
            type: 'OFFSCREEN_KOKORO_STATUS',
            target: 'offscreen',
            mirror: settings.modelMirror,
            voice: settings.kokoroVoice,
          });
          cachedKokoroStatus = status;
          sendResponse({ ok: true, data: status });
          break;
        }
        case 'KOKORO_PREPARE': {
          const settings = await getSettings();
          const status = await sendToOffscreen<KokoroStatus>({
            type: 'OFFSCREEN_KOKORO_PREPARE',
            target: 'offscreen',
            mirror: message.mirror ?? settings.modelMirror,
            voice: message.voice ?? settings.kokoroVoice,
          });
          cachedKokoroStatus = status;
          sendResponse({ ok: true, data: status });
          break;
        }
        case 'KOKORO_SPEAK': {
          const settings = await getSettings();
          const res = await sendToOffscreen<{
            durationMs: number;
            audioSec: number;
            sampleRate: number;
          }>({
            type: 'OFFSCREEN_KOKORO_SPEAK',
            target: 'offscreen',
            text: message.text,
            mirror: settings.modelMirror,
            voice: message.voice ?? settings.kokoroVoice,
            speed: message.speed ?? settings.ttsSpeed,
          });
          sendResponse({ ok: true, data: res });
          break;
        }
        case 'KOKORO_STOP': {
          const status = await sendToOffscreen<KokoroStatus>({
            type: 'OFFSCREEN_KOKORO_STOP',
            target: 'offscreen',
          });
          cachedKokoroStatus = status;
          sendResponse({ ok: true, data: status });
          break;
        }
        case 'KOKORO_UNLOAD': {
          const status = await sendToOffscreen<KokoroStatus>({
            type: 'OFFSCREEN_KOKORO_UNLOAD',
            target: 'offscreen',
          });
          cachedKokoroStatus = status;
          sendResponse({ ok: true, data: status });
          break;
        }
        case 'KOKORO_CLEAR_CACHE': {
          const settings = await getSettings();
          const status = await sendToOffscreen<KokoroStatus>({
            type: 'OFFSCREEN_KOKORO_CLEAR_CACHE',
            target: 'offscreen',
            mirror: settings.modelMirror,
            voice: settings.kokoroVoice,
          });
          cachedKokoroStatus = status;
          sendResponse({ ok: true, data: status });
          break;
        }
        case 'GET_GLOSSARY': {
          sendResponse({ ok: true, data: await getGlossary() });
          break;
        }
        case 'SAVE_GLOSSARY': {
          const saved = await saveGlossary(message.entries);
          translationCache.clear();
          sendResponse({ ok: true, data: saved });
          break;
        }
        case 'GET_HISTORY': {
          sendResponse({ ok: true, data: await getHistory() });
          break;
        }
        case 'CLEAR_HISTORY': {
          await clearHistory();
          sendResponse({ ok: true, data: [] });
          break;
        }
        case 'OPEN_OPTIONS_PAGE': {
          await openOptionsPage(message.section);
          sendResponse({ ok: true });
          break;
        }
        case 'TOGGLE_FLOATING_PANEL': {
          const res = await toggleFloatingPanelForTab(message.tabId);
          sendResponse({ ok: true, data: res });
          break;
        }
        case 'TOGGLE_PAGE_TRANSLATE': {
          let targetTabId = message.tabId;
          if (!targetTabId) {
            const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
            targetTabId = active?.id;
          }
          if (!targetTabId) {
            throw new Error('未找到当前活动标签页');
          }
          const res = await chrome.tabs.sendMessage(targetTabId, {
            type: 'CONTENT_TOGGLE_PAGE_TRANSLATE',
          });
          sendResponse({ ok: true, data: res });
          break;
        }
        case 'GET_PAGE_TRANSLATE_STATE': {
          let targetTabId = message.tabId;
          if (!targetTabId) {
            const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
            targetTabId = active?.id;
          }
          if (!targetTabId) {
            sendResponse({ ok: true, data: { active: false, supported: false } });
            break;
          }
          try {
            const res = await chrome.tabs.sendMessage(targetTabId, {
              type: 'CONTENT_GET_PAGE_STATE',
            });
            sendResponse({ ok: true, data: { ...res, supported: true } });
          } catch {
            sendResponse({ ok: true, data: { active: false, supported: false } });
          }
          break;
        }
        default:
          sendResponse({ ok: false, error: 'Unknown message type' });
      }
    } catch (err) {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();

  return true;
});
