import type {
  AppStateResponse,
  RuntimeMessage,
  StreamPortClientMessage,
  StreamPortServerMessage,
} from '../shared/messages.js';
import { isLocalModelId } from '../shared/models.js';
import { resolveLocale, type ResolvedLocale } from '../shared/i18n.js';
import { CONTEXT_MENU_TITLES } from '../i18n/runtime.js';
import { normalizeDomain, resolveEngineForScene } from '../shared/rules.js';
import {
  appendHistory,
  clearHistory,
  getGlossary,
  getHistory,
  getSettings,
  saveGlossary,
  saveSettings,
  updateGlossary,
  updateSettings,
  upsertGlossaryEntry,
} from '../shared/storage.js';
import type {
  AllModelsStatus,
  ChromeEngineStatus,
  EngineId,
  GlossaryEntry,
  KokoroStatus,
  TranslateRequest,
  TranslateResult,
} from '../shared/types.js';

const OFFSCREEN_URL = 'offscreen.html';
let creatingOffscreen: Promise<void> | null = null;

const MAX_CACHE_ENTRIES = 600;
const translationCache = new Map<string, TranslateResult>();

const streamPortsByRequest = new Map<string, chrome.runtime.Port>();
const connectedPorts = new Set<chrome.runtime.Port>();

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

// 内容脚本可发送的消息（最小集合），其余一律要求来自扩展页面
const CONTENT_ALLOWED_MESSAGES = new Set<RuntimeMessage['type']>([
  'TRANSLATE',
  'KOKORO_SPEAK',
  'KOKORO_STOP',
  'OPEN_OPTIONS_PAGE',
  'SET_DOMAIN_POLICY',
]);

// 仅由 offscreen 发出的内部转发消息
const OFFSCREEN_RELAY_MESSAGES = new Set<RuntimeMessage['type']>([
  'MODEL_STATUS_EVENT',
  'KOKORO_STATUS_EVENT',
  'OFFSCREEN_STREAM_CHUNK',
  'OFFSCREEN_STREAM_DONE',
  'OFFSCREEN_STREAM_ERROR',
]);

function isExtensionUrl(url: string | undefined): boolean {
  return Boolean(url?.startsWith('chrome-extension://'));
}

/** 本扩展的页面（设置页、工作台、浮窗 iframe、offscreen），不含内容脚本。 */
function isExtensionPageSender(sender: chrome.runtime.MessageSender | undefined): boolean {
  return Boolean(sender && sender.id === chrome.runtime.id && isExtensionUrl(sender.url));
}

/** 内容脚本的 sender.url 是网页地址。 */
function isContentScriptSender(sender: chrome.runtime.MessageSender | undefined): boolean {
  return Boolean(sender?.url && !isExtensionUrl(sender.url));
}

function senderHostname(sender: chrome.runtime.MessageSender): string {
  try {
    return normalizeDomain(new URL(sender.url ?? '').hostname);
  } catch {
    return '';
  }
}

function withoutDomain(list: string[] | undefined, host: string): string[] {
  // 旧版规则会剥掉 www，清理时一并识别
  const keys = new Set([host, host.replace(/^www\./, '')]);
  return (list ?? []).filter((d) => !keys.has(normalizeDomain(d)));
}

function sanitizeGlossaryEntry(raw: unknown): GlossaryEntry {
  const e = (raw ?? {}) as Partial<GlossaryEntry>;
  const id = typeof e.id === 'string' ? e.id.trim() : '';
  const source = typeof e.source === 'string' ? e.source.trim() : '';
  const target = typeof e.target === 'string' ? e.target.trim() : '';
  if (!id || !source || !target) throw new Error('无效词条');
  const entry: GlossaryEntry = { id, source, target };
  if (typeof e.caseSensitive === 'boolean') entry.caseSensitive = e.caseSensitive;
  return entry;
}

async function applyDomainPolicy(
  msg: Extract<RuntimeMessage, { type: 'SET_DOMAIN_POLICY' }>,
  sender: chrome.runtime.MessageSender,
) {
  const host = normalizeDomain(msg.domain ?? '');
  if (!host || host.startsWith('*.')) throw new Error('无效域名');
  // 内容脚本只能修改自身页面所在域名
  if (!isExtensionPageSender(sender) && senderHostname(sender) !== host) {
    throw new Error('无权修改其他网站的设置');
  }
  // 在写锁内基于最新设置读改写，避免整表覆盖
  return updateSettings((current) => {
    const patch: Partial<typeof current> = {};
    if (msg.translate) {
      const always = withoutDomain(current.alwaysTranslateDomains, host);
      const never = withoutDomain(current.neverTranslateDomains, host);
      if (msg.translate === 'always') always.push(host);
      if (msg.translate === 'never') never.push(host);
      patch.alwaysTranslateDomains = always;
      patch.neverTranslateDomains = never;
      patch.disabledDomains = withoutDomain(current.disabledDomains, host);
    }
    if (typeof msg.selectionDisabled === 'boolean') {
      const list = withoutDomain(current.selectionDisabledDomains, host);
      if (msg.selectionDisabled) list.push(host);
      patch.selectionDisabledDomains = list;
    }
    return patch;
  });
}

async function broadcastSettings(settings: Awaited<ReturnType<typeof getSettings>>) {
  const locale = resolveLocale(settings.uiLocale);
  if (locale !== menuLocale) buildContextMenus(locale);
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) {
    if (t.id) {
      chrome.tabs.sendMessage(t.id, { type: 'BROADCAST_SETTINGS', settings }).catch(() => {});
    }
  }
}

// 等待长耗时响应（如朗读到结束）期间定期调用扩展 API，防止 SW 因空闲 30 秒被回收导致响应通道关闭
async function withServiceWorkerKeepAlive<T>(task: Promise<T>): Promise<T> {
  const timer = setInterval(() => {
    chrome.runtime.getPlatformInfo().catch(() => {});
  }, 20_000);
  try {
    return await task;
  } finally {
    clearInterval(timer);
  }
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

  // 被中断的残缺译文不进缓存与历史，按失败处理
  if (result.aborted) {
    throw new Error('翻译已中断');
  }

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
  // section 可能来自内容脚本，只接受简单锚点名
  const safeSection = section && /^[\w-]{1,40}$/.test(section) ? section : '';
  const targetUrl = safeSection ? `${baseUrl}#${safeSection}` : baseUrl;
  // 无 tabs 权限时 tabs.query 的 url 过滤不可靠，改查本扩展自己的页面上下文
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.TAB],
  });
  const existing = contexts.find(
    (c) => c.tabId >= 0 && c.frameId === 0 && c.documentUrl?.startsWith(baseUrl),
  );
  if (existing) {
    await chrome.tabs.update(existing.tabId, { active: true, url: targetUrl });
    if (existing.windowId >= 0) {
      await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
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

// 右键菜单标题随界面语言变化，语言改变时重建
let menuLocale: ResolvedLocale | null = null;
function buildContextMenus(locale: ResolvedLocale) {
  menuLocale = locale;
  chrome.contextMenus.removeAll(() => {
    const title = (id: keyof typeof CONTEXT_MENU_TITLES) => CONTEXT_MENU_TITLES[id][locale];
    chrome.contextMenus.create({ id: 'inktrans-toggle-page', title: title('inktrans-toggle-page'), contexts: ['page'] });
    chrome.contextMenus.create({
      id: 'inktrans-translate-selection',
      title: title('inktrans-translate-selection'),
      contexts: ['selection'],
    });
    chrome.contextMenus.create({ id: 'inktrans-toggle-float', title: title('inktrans-toggle-float'), contexts: ['all'] });
    chrome.contextMenus.create({ id: 'inktrans-open-options', title: title('inktrans-open-options'), contexts: ['all'] });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  void getSettings().then((s) => buildContextMenus(resolveLocale(s.uiLocale)));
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

    // 只恢复已启用且在当前镜像下已缓存的模型；PREPARE 带 onlyIfCached，worker 侧再校验一次，启动时绝不下载
    const maxSlots = Math.min(3, Math.max(1, settings.maxResidentModels || 1));
    const toRestore = settings.enabledLocalModels
      .filter((id) => {
        const st = all.models[id];
        return Boolean(st?.cached && st.state !== 'ready');
      })
      .slice(0, maxSlots);

    for (const localModelId of toRestore) {
      try {
        await sendToOffscreen<AllModelsStatus>({
          type: 'OFFSCREEN_MODEL_PREPARE',
          target: 'offscreen',
          localModelId,
          mirror: settings.modelMirror,
          modelDtype: settings.modelDtype,
          maxResidentModels: maxSlots,
          autoUnloadMinutes: settings.autoUnloadMinutes,
          onlyIfCached: true,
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
          await sendToOffscreen<KokoroStatus>({
            type: 'OFFSCREEN_KOKORO_PREPARE',
            target: 'offscreen',
            mirror: settings.modelMirror,
            voice: settings.kokoroVoice,
            onlyIfCached: true,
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

  // Clients read initial state via GET_STATE. A restarted service worker has no
  // authoritative model snapshot to replay when an existing page reconnects.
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
        .then((result) => {
          // 由后台直接推送 DONE，不依赖 offscreen 两条 IPC 的到达顺序（客户端幂等处理）
          const p = streamPortsByRequest.get(req.requestId);
          if (!p) return;
          try {
            p.postMessage({
              type: 'STREAM_DONE',
              requestId: req.requestId,
              result,
            } satisfies StreamPortServerMessage);
          } catch {
            // ignore
          }
        })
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

chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;
  if ('target' in message && message.target === 'offscreen') {
    return false;
  }

  // 内部转发消息不得来自内容脚本，直接丢弃
  if (OFFSCREEN_RELAY_MESSAGES.has(message.type) && isContentScriptSender(sender)) {
    return false;
  }
  // 特权消息只允许扩展页面发送
  if (
    !OFFSCREEN_RELAY_MESSAGES.has(message.type) &&
    !CONTENT_ALLOWED_MESSAGES.has(message.type) &&
    !isExtensionPageSender(sender)
  ) {
    sendResponse({ ok: false, error: '无权执行该操作' });
    return false;
  }

  if (message.type === 'MODEL_STATUS_EVENT' || message.type === 'KOKORO_STATUS_EVENT') {
    broadcastToPorts(message);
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
          await broadcastSettings(settings);
          sendResponse({ ok: true, data: settings });
          break;
        }
        case 'SET_DOMAIN_POLICY': {
          const settings = await applyDomainPolicy(message, sender);
          await broadcastSettings(settings);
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
          sendResponse({ ok: true, data: all.models[localModelId] });
          break;
        }
        case 'MODEL_UNLOAD': {
          const all = await sendToOffscreen<AllModelsStatus>({
            type: 'OFFSCREEN_MODEL_UNLOAD',
            target: 'offscreen',
            localModelId: message.localModelId,
          });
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
          sendResponse({ ok: true, data: status });
          break;
        }
        case 'KOKORO_SPEAK': {
          const settings = await getSettings();
          // offscreen 在播放结束或被停止后才响应（data.stopped 标记被停止）
          const res = await withServiceWorkerKeepAlive(
            sendToOffscreen<{
              durationMs: number;
              audioSec: number;
              sampleRate: number;
              stopped: boolean;
            }>({
              type: 'OFFSCREEN_KOKORO_SPEAK',
              target: 'offscreen',
              text: message.text,
              mirror: settings.modelMirror,
              voice: message.voice ?? settings.kokoroVoice,
              speed: message.speed ?? settings.ttsSpeed,
            }),
          );
          sendResponse({ ok: true, data: res });
          break;
        }
        case 'KOKORO_STOP': {
          const status = await sendToOffscreen<KokoroStatus>({
            type: 'OFFSCREEN_KOKORO_STOP',
            target: 'offscreen',
          });
          sendResponse({ ok: true, data: status });
          break;
        }
        case 'KOKORO_UNLOAD': {
          const status = await sendToOffscreen<KokoroStatus>({
            type: 'OFFSCREEN_KOKORO_UNLOAD',
            target: 'offscreen',
          });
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
        case 'GLOSSARY_UPSERT': {
          const entry = sanitizeGlossaryEntry(message.entry);
          const saved = await updateGlossary((current) => upsertGlossaryEntry(current, entry));
          translationCache.clear();
          sendResponse({ ok: true, data: saved });
          break;
        }
        case 'GLOSSARY_DELETE': {
          if (typeof message.id !== 'string' || !message.id) throw new Error('无效词条');
          const saved = await updateGlossary((current) => current.filter((g) => g.id !== message.id));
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
