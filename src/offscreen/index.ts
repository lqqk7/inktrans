import {
  detectLanguageLocal,
  getChromeEngineStatus,
  translateWithChromeApi,
} from '../engines/chrome-translator.js';
import {
  heuristicDetectLanguage,
  normalizeLangCode,
  shouldSkipTranslation,
} from '../shared/languages.js';
import {
  ModelExecutionError,
  responseError,
  translationFailure,
  type PageModelProgress,
  type RuntimeMessage,
} from '../shared/messages.js';
import {
  getLocalModelSpec,
  isLocalModelId,
  KOKORO_MODEL_ID,
  LOCAL_TRANSLATION_MODELS,
} from '../shared/models.js';
import type {
  AllModelsStatus,
  KokoroStatus,
  LocalTranslationModelId,
  ModelStatus,
  TranslateResult,
} from '../shared/types.js';

interface PendingCall {
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  modelId?: LocalTranslationModelId;
  onStatus?: (status: ModelStatus) => void;
}

let worker: Worker | null = null;
let kokoroWorker: Worker | null = null;
let callCounter = 0;
const pendingCalls = new Map<string, PendingCall>();
const pendingKokoroCalls = new Map<string, PendingCall>();

// 显式卸载或清缓存后，之前排队、检测语言、等待重试的请求都不能重新唤醒该模型。
const unloadVersions = new Map<LocalTranslationModelId, number>();
function invalidateRequests(id?: LocalTranslationModelId) {
  for (const spec of LOCAL_TRANSLATION_MODELS) {
    if (!id || spec.id === id) unloadVersions.set(spec.id, (unloadVersions.get(spec.id) ?? 0) + 1);
  }
}

let audioCtx: AudioContext | null = null;
let activeAudioSource: AudioBufferSourceNode | null = null;
// 当前播放结束（或被停止）时的回调，KOKORO_SPEAK 据此在播完后才响应
let settleActivePlayback: ((stopped: boolean) => void) | null = null;
let speakGeneration = 0;

// 排队前或发往 worker 前就被取消的请求
const recentlyAborted = new Set<string>();
const MAX_RECENTLY_ABORTED = 256;

function rememberAborted(requestId: string) {
  recentlyAborted.add(requestId);
  if (recentlyAborted.size > MAX_RECENTLY_ABORTED) {
    const oldest = recentlyAborted.values().next().value;
    if (oldest !== undefined) recentlyAborted.delete(oldest);
  }
}

interface QueueTask {
  requestId: string;
  priority: number;
  run: () => Promise<void>;
  reject: (err: Error) => void;
}
const gpuQueue: QueueTask[] = [];
let gpuBusy = false;
let idleUnloadTimer: ReturnType<typeof setTimeout> | null = null;
let autoUnloadMs = 0;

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

let latestAllModels: AllModelsStatus = {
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

let latestKokoroStatus: KokoroStatus = {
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

function broadcastKokoroStatus(patch?: Partial<KokoroStatus>) {
  if (patch) {
    latestKokoroStatus = { ...latestKokoroStatus, ...patch };
  }
  chrome.runtime
    .sendMessage({
      type: 'KOKORO_STATUS_EVENT',
      status: latestKokoroStatus,
    })
    .catch(() => {});
}

function broadcastModelStatus(status: ModelStatus) {
  chrome.runtime.sendMessage({
    type: 'MODEL_STATUS_EVENT',
    status,
    allModels: latestAllModels,
  }).catch(() => {});
}

function ensureWorker(): Worker {
  if (worker) return worker;

  const w = new Worker(chrome.runtime.getURL('offscreen-worker.js'), {
    type: 'module',
  });
  worker = w;

  const onMessage = (event: MessageEvent) => {
    const msg = event.data;
    if (!msg) return;

    if (msg.type === 'STATUS') {
      if (msg.allModels) {
        latestAllModels = msg.allModels as AllModelsStatus;
      }
      broadcastModelStatus(msg.status);
      for (const call of pendingCalls.values()) {
        if (call.modelId === msg.status.localModelId) call.onStatus?.(msg.status);
      }
      return;
    }

    if (msg.type === 'CHUNK') {
      chrome.runtime
        .sendMessage({
          type: 'OFFSCREEN_STREAM_CHUNK',
          requestId: msg.requestId,
          chunk: msg.chunk,
          accumulated: msg.accumulated,
        })
        .catch(() => {});
      return;
    }

    if (msg.type === 'RESULT') {
      const entry = pendingCalls.get(msg.id);
      if (entry) {
        pendingCalls.delete(msg.id);
        if (msg.ok) {
          entry.resolve(msg.data);
        } else {
          entry.reject(responseError(msg));
        }
      }
    }
  };

  // 崩溃后终止旧 worker，释放显存并断开其状态推送，挂起调用全部失败
  const onError = (err: ErrorEvent) => {
    w.removeEventListener('message', onMessage);
    w.removeEventListener('error', onError);
    w.terminate();
    if (worker === w) worker = null;
    const message = err.message || 'WebGPU Worker crashed';
    const affected = new Set(latestAllModels.loadedModelIds);
    for (const entry of pendingCalls.values()) {
      if (entry.modelId) affected.add(entry.modelId);
      entry.reject(new ModelExecutionError(message, 'worker'));
    }
    pendingCalls.clear();
    const models = { ...latestAllModels.models };
    for (const id of affected) {
      models[id] = { ...models[id], state: 'error', error: message, currentFile: '' };
    }
    latestAllModels = { ...latestAllModels, loadedModelIds: [], models };
    for (const id of affected) broadcastModelStatus(models[id]);
  };

  w.addEventListener('message', onMessage);
  w.addEventListener('error', onError);

  w.postMessage({
    type: 'INIT_ENV',
    wasmBaseUrl: chrome.runtime.getURL('assets/wasm/'),
    previousModels: latestAllModels.models,
  });

  return w;
}

function ensureKokoroWorker(): Worker {
  if (kokoroWorker) return kokoroWorker;

  const w = new Worker(chrome.runtime.getURL('kokoro-worker.js'), {
    type: 'module',
  });
  kokoroWorker = w;

  const onMessage = (event: MessageEvent) => {
    const msg = event.data;
    if (!msg) return;

    if (msg.type === 'KOKORO_STATUS') {
      latestKokoroStatus = {
        ...(msg.status as KokoroStatus),
        speaking: latestKokoroStatus.speaking,
      };
      broadcastKokoroStatus();
      return;
    }

    if (msg.type === 'RESULT') {
      const entry = pendingKokoroCalls.get(msg.id);
      if (entry) {
        pendingKokoroCalls.delete(msg.id);
        if (msg.ok) {
          entry.resolve(msg.data);
        } else {
          entry.reject(new Error(msg.error || 'Kokoro TTS error'));
        }
      }
    }
  };

  // 崩溃后终止旧 worker，挂起调用全部失败
  const onError = (err: ErrorEvent) => {
    w.removeEventListener('message', onMessage);
    w.removeEventListener('error', onError);
    w.terminate();
    if (kokoroWorker === w) kokoroWorker = null;
    const message = err.message || 'Kokoro Worker crashed';
    for (const [id, entry] of pendingKokoroCalls.entries()) {
      pendingKokoroCalls.delete(id);
      entry.reject(new Error(message));
    }
  };

  w.addEventListener('message', onMessage);
  w.addEventListener('error', onError);

  w.postMessage({
    type: 'INIT_ENV',
    wasmBaseUrl: chrome.runtime.getURL('assets/wasm/'),
  });

  return w;
}

function callWorker<T>(
  payload: Record<string, unknown> & { localModelId?: LocalTranslationModelId },
  onStatus?: (status: ModelStatus) => void,
): Promise<T> {
  const w = ensureWorker();
  const id = `w_${++callCounter}_${Date.now()}`;
  return new Promise<T>((resolve, reject) => {
    pendingCalls.set(id, {
      resolve: (data) => resolve(data as T),
      reject,
      modelId: payload.localModelId,
      onStatus,
    });
    try {
      w.postMessage({ ...payload, id });
    } catch (err) {
      pendingCalls.delete(id);
      reject(err);
    }
  });
}

function callKokoroWorker<T>(payload: Record<string, unknown>): Promise<T> {
  const w = ensureKokoroWorker();
  const id = `k_${++callCounter}_${Date.now()}`;
  return new Promise<T>((resolve, reject) => {
    pendingKokoroCalls.set(id, {
      resolve: (data) => resolve(data as T),
      reject,
    });
    w.postMessage({ ...payload, id });
  });
}

function stopKokoroPlayback() {
  speakGeneration += 1;
  const settle = settleActivePlayback;
  settleActivePlayback = null;
  settle?.(true);
  if (activeAudioSource) {
    try {
      activeAudioSource.onended = null;
      activeAudioSource.stop();
      activeAudioSource.disconnect();
    } catch {
      // ignore
    }
    activeAudioSource = null;
  }
  if (latestKokoroStatus.speaking) {
    broadcastKokoroStatus({ speaking: false });
  }
}

/** 播放结束后才 resolve；被停止或被新朗读取代时 resolve 为 true。 */
async function playKokoroPcm(
  pcmBuffer: ArrayBuffer,
  sampleRate: number,
  gen: number,
): Promise<{ stopped: boolean }> {
  if (gen !== speakGeneration) return { stopped: true };
  const floatData = new Float32Array(pcmBuffer);
  if (floatData.length === 0) return { stopped: false };

  if (!audioCtx || audioCtx.state === 'closed') {
    audioCtx = new AudioContext({ sampleRate });
  }
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }
  if (gen !== speakGeneration) return { stopped: true };

  const audioBuffer = audioCtx.createBuffer(1, floatData.length, sampleRate);
  audioBuffer.copyToChannel(floatData, 0);

  const source = audioCtx.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(audioCtx.destination);
  activeAudioSource = source;
  broadcastKokoroStatus({ speaking: true });

  return new Promise<{ stopped: boolean }>((resolve) => {
    const settle = (stopped: boolean) => {
      if (settleActivePlayback === settle) settleActivePlayback = null;
      resolve({ stopped });
    };
    settleActivePlayback = settle;
    source.onended = () => {
      if (activeAudioSource === source) {
        activeAudioSource = null;
        broadcastKokoroStatus({ speaking: false });
      }
      settle(false);
    };
    source.start();
  });
}

function resetIdleUnloadTimer(minutes: number) {
  autoUnloadMs = Math.max(0, minutes) * 60 * 1000;
  if (idleUnloadTimer) {
    clearTimeout(idleUnloadTimer);
    idleUnloadTimer = null;
  }
  if (autoUnloadMs > 0 && latestAllModels.loadedModelIds.length > 0) {
    idleUnloadTimer = setTimeout(() => {
      if (!gpuBusy && latestAllModels.loadedModelIds.length > 0) {
        callWorker({ type: 'UNLOAD' }).catch(() => {});
      }
    }, autoUnloadMs);
  }
}

function enqueueGpuTask<T>(
  requestId: string,
  priority: number,
  fn: () => Promise<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const task: QueueTask = {
      requestId,
      priority,
      reject,
      run: async () => {
        try {
          const result = await fn();
          resolve(result);
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      },
    };

    const insertIdx = gpuQueue.findIndex((t) => t.priority < priority);
    if (insertIdx === -1) {
      gpuQueue.push(task);
    } else {
      gpuQueue.splice(insertIdx, 0, task);
    }
    void drainGpuQueue();
  });
}

async function drainGpuQueue() {
  if (gpuBusy) return;
  const next = gpuQueue.shift();
  if (!next) return;

  gpuBusy = true;
  try {
    await next.run();
  } finally {
    gpuBusy = false;
    resetIdleUnloadTimer(autoUnloadMs / 60000);
    if (gpuQueue.length > 0) {
      void drainGpuQueue();
    }
  }
}

function cancelQueuedRequest(requestId: string) {
  const idx = gpuQueue.findIndex((t) => t.requestId === requestId);
  if (idx !== -1) {
    const [removed] = gpuQueue.splice(idx, 1);
    removed.reject(new Error('翻译请求已取消'));
    return;
  }
  // 可能尚未入队（语言检测中）或已在 worker 中加载/推理
  rememberAborted(requestId);
  if (worker) {
    worker.postMessage({ type: 'ABORT', requestId });
  }
}

async function handleTranslate(
  msg: Extract<RuntimeMessage, { type: 'OFFSCREEN_TRANSLATE' }>,
): Promise<TranslateResult> {
  const { payload } = msg;
  // STREAM_DONE 由后台在拿到响应后推送，这里只推送 CHUNK
  const { text, sourceLang, targetLang, engine, stream, requestId, scene } = payload;

  if (shouldSkipTranslation(text)) {
    const detected =
      sourceLang === 'auto' ? heuristicDetectLanguage(text) : normalizeLangCode(sourceLang);
    const result: TranslateResult = {
      requestId,
      translatedText: text,
      detectedSourceLang: detected,
      targetLang: normalizeLangCode(targetLang),
      engine,
      durationMs: 0,
    };
    return result;
  }

  if (engine === 'chrome') {
    const res = await translateWithChromeApi({
      text,
      sourceLang,
      targetLang,
      onChunk: stream
        ? (chunk, accumulated) => {
            chrome.runtime
              .sendMessage({
                type: 'OFFSCREEN_STREAM_CHUNK',
                requestId,
                chunk,
                accumulated,
              })
              .catch(() => {});
          }
        : undefined,
    });

    const result: TranslateResult = {
      requestId,
      translatedText: res.translatedText,
      detectedSourceLang: res.detectedSourceLang,
      targetLang: normalizeLangCode(targetLang),
      engine: 'chrome',
      durationMs: res.durationMs,
    };
    return result;
  }

  const localModelId: LocalTranslationModelId = isLocalModelId(engine) ? engine : 'hy-mt-1.8b';
  const version = unloadVersions.get(localModelId);
  const detectedSourceLang =
    sourceLang === 'auto' ? await detectLanguageLocal(text) : normalizeLangCode(sourceLang);
  const normalizedTarget = normalizeLangCode(targetLang);

  if (detectedSourceLang === normalizedTarget) {
    const result: TranslateResult = {
      requestId,
      translatedText: text,
      detectedSourceLang,
      targetLang: normalizedTarget,
      engine: localModelId,
      durationMs: 0,
    };
    return result;
  }

  const priority = scene === 'page' ? 1 : scene === 'subtitle' ? 6 : 10;
  resetIdleUnloadTimer(payload.autoUnloadMinutes);

  // 语言检测期间已被取消
  if (recentlyAborted.delete(requestId)) {
    throw new Error('翻译请求已取消');
  }

  type WorkerResult = Pick<
    TranslateResult, 'translatedText' | 'durationMs' | 'tokensGenerated' | 'tokensPerSec' | 'aborted'
  >;
  const workerResult = await enqueueGpuTask<WorkerResult>(requestId, priority, async () => {
    let stage: PageModelProgress['stage'] | undefined;
    function report(next: PageModelProgress['stage']) {
      if (scene !== 'page' || stage === next) return;
      stage = next;
      chrome.runtime.sendMessage({
        type: 'PAGE_MODEL_PROGRESS', requestId, stage,
      } satisfies PageModelProgress).catch(() => {});
    }
    function onStatus(status: ModelStatus) {
      if (status.state === 'ready') {
        if (stage) report('translating');
      } else if (stage !== 'retrying' && (status.state === 'loading' || status.state === 'downloading')) {
        report(status.state);
      }
    }
    // 若正与设置页或启动恢复共用一次加载，开始事件可能已经发过。
    onStatus(latestAllModels.models[localModelId]);

    const command = {
      type: 'TRANSLATE',
      requestId,
      localModelId,
      text,
      sourceLang: detectedSourceLang,
      targetLang: normalizedTarget,
      glossary: payload.useGlossary === false ? [] : payload.glossary,
      mirror: payload.mirror,
      modelDtype: payload.modelDtype,
      maxResidentModels: payload.maxResidentModels,
      style: payload.style,
      contextHint: payload.contextHint,
    };

    // 同一次排队只允许恢复一次，加载、推理和 Worker 崩溃共用重试次数。
    function checkCancelled() {
      if (recentlyAborted.delete(requestId) || unloadVersions.get(localModelId) !== version) {
        throw new Error('翻译请求已取消');
      }
    }
    checkCancelled();
    try {
      return await callWorker<WorkerResult>(command, onStatus);
    } catch (first) {
      if (!(first instanceof ModelExecutionError)) throw first;
      checkCancelled();
      report('retrying');
      try {
        return await callWorker<WorkerResult>(command, onStatus);
      } catch (err) {
        checkCancelled();
        if (err instanceof ModelExecutionError) throw new ModelExecutionError(err.message, err.modelFailure, true);
        throw err;
      }
    }
  });

  const result: TranslateResult = {
    requestId,
    translatedText: workerResult.translatedText,
    detectedSourceLang,
    targetLang: normalizedTarget,
    engine: localModelId,
    durationMs: workerResult.durationMs,
    tokensGenerated: workerResult.tokensGenerated,
    tokensPerSec: workerResult.tokensPerSec,
    aborted: workerResult.aborted,
  };
  return result;
}

chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  if (!message || typeof message !== 'object' || !('target' in message) || message.target !== 'offscreen') {
    return false;
  }
  // 只接受本扩展后台发来的消息：拒绝任何来自标签页（内容脚本、嵌入页面）的请求
  if (
    sender.id !== chrome.runtime.id ||
    sender.tab ||
    (sender.url && !sender.url.startsWith('chrome-extension://'))
  ) {
    return false;
  }

  (async () => {
    try {
      switch (message.type) {
        case 'OFFSCREEN_CHROME_STATUS': {
          const status = await getChromeEngineStatus(message.sourceLang, message.targetLang);
          sendResponse({ ok: true, data: status });
          break;
        }
        case 'OFFSCREEN_DETECT_LANGUAGE': {
          const lang = await detectLanguageLocal(message.text);
          sendResponse({ ok: true, data: lang });
          break;
        }
        case 'OFFSCREEN_MODEL_GET_ALL_STATUS': {
          const all = await callWorker<AllModelsStatus>({
            type: 'CHECK_ALL_STATUS',
            mirror: message.mirror,
            modelDtype: message.modelDtype,
          });
          latestAllModels = all;
          sendResponse({ ok: true, data: all });
          break;
        }
        case 'OFFSCREEN_MODEL_PREPARE': {
          resetIdleUnloadTimer(message.autoUnloadMinutes);
          const all = await callWorker<AllModelsStatus>({
            type: 'PREPARE_MODEL',
            localModelId: message.localModelId,
            mirror: message.mirror,
            modelDtype: message.modelDtype,
            maxResidentModels: message.maxResidentModels,
            onlyIfCached: message.onlyIfCached,
          });
          latestAllModels = all;
          resetIdleUnloadTimer(message.autoUnloadMinutes);
          sendResponse({ ok: true, data: all });
          break;
        }
        case 'OFFSCREEN_MODEL_UNLOAD': {
          invalidateRequests(message.localModelId);
          const all = await callWorker<AllModelsStatus>({
            type: 'UNLOAD',
            localModelId: message.localModelId,
          });
          latestAllModels = all;
          sendResponse({ ok: true, data: all });
          break;
        }
        case 'OFFSCREEN_MODEL_CLEAR_CACHE': {
          invalidateRequests(message.localModelId);
          const all = await callWorker<AllModelsStatus>({
            type: 'CLEAR_CACHE',
            localModelId: message.localModelId,
            mirror: message.mirror,
            modelDtype: message.modelDtype,
          });
          latestAllModels = all;
          sendResponse({ ok: true, data: all });
          break;
        }
        case 'OFFSCREEN_KOKORO_STATUS': {
          const status = await callKokoroWorker<KokoroStatus>({
            type: 'CHECK_STATUS',
            mirror: message.mirror,
            voice: message.voice,
          });
          latestKokoroStatus = { ...status, speaking: latestKokoroStatus.speaking };
          sendResponse({ ok: true, data: latestKokoroStatus });
          break;
        }
        case 'OFFSCREEN_KOKORO_PREPARE': {
          const status = await callKokoroWorker<KokoroStatus>({
            type: 'PREPARE',
            mirror: message.mirror,
            voice: message.voice,
            onlyIfCached: message.onlyIfCached,
          });
          latestKokoroStatus = { ...status, speaking: latestKokoroStatus.speaking };
          sendResponse({ ok: true, data: latestKokoroStatus });
          break;
        }
        case 'OFFSCREEN_KOKORO_SPEAK': {
          stopKokoroPlayback();
          const gen = speakGeneration;
          const synth = await callKokoroWorker<{
            pcm: ArrayBuffer;
            sampleRate: number;
            durationMs: number;
            audioSec: number;
          }>({
            type: 'SYNTHESIZE',
            text: message.text,
            mirror: message.mirror,
            voice: message.voice,
            speed: message.speed,
          });
          // 播放结束或被停止后才响应，调用方据此复位“播放中”状态
          const { stopped } = await playKokoroPcm(synth.pcm, synth.sampleRate, gen);
          sendResponse({
            ok: true,
            data: {
              durationMs: synth.durationMs,
              audioSec: synth.audioSec,
              sampleRate: synth.sampleRate,
              stopped,
            },
          });
          break;
        }
        case 'OFFSCREEN_KOKORO_STOP': {
          stopKokoroPlayback();
          sendResponse({ ok: true, data: latestKokoroStatus });
          break;
        }
        case 'OFFSCREEN_KOKORO_UNLOAD': {
          stopKokoroPlayback();
          const status = await callKokoroWorker<KokoroStatus>({ type: 'UNLOAD' });
          latestKokoroStatus = status;
          sendResponse({ ok: true, data: status });
          break;
        }
        case 'OFFSCREEN_KOKORO_CLEAR_CACHE': {
          stopKokoroPlayback();
          const status = await callKokoroWorker<KokoroStatus>({
            type: 'CLEAR_CACHE',
            mirror: message.mirror,
            voice: message.voice,
          });
          latestKokoroStatus = status;
          sendResponse({ ok: true, data: status });
          break;
        }
        case 'OFFSCREEN_TRANSLATE': {
          const result = await handleTranslate(message);
          sendResponse({ ok: true, data: result });
          break;
        }
        case 'OFFSCREEN_ABORT': {
          cancelQueuedRequest(message.requestId);
          sendResponse({ ok: true });
          break;
        }
      }
    } catch (err) {
      const errorText = err instanceof Error ? err.message : String(err);
      if (message.type === 'OFFSCREEN_TRANSLATE' && message.payload.stream) {
        chrome.runtime
          .sendMessage({
            type: 'OFFSCREEN_STREAM_ERROR',
            requestId: message.payload.requestId,
            error: errorText,
          })
          .catch(() => {});
      }
      sendResponse(translationFailure(err));
    }
  })();

  return true;
});
