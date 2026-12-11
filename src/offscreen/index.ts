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
import type { RuntimeMessage } from '../shared/messages.js';
import {
  getLocalModelSpec,
  isLocalModelId,
  KOKORO_MODEL_ID,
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
}

let worker: Worker | null = null;
let kokoroWorker: Worker | null = null;
let callCounter = 0;
const pendingCalls = new Map<string, PendingCall>();
const pendingKokoroCalls = new Map<string, PendingCall>();

let audioCtx: AudioContext | null = null;
let activeAudioSource: AudioBufferSourceNode | null = null;
let speakGeneration = 0;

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

function ensureWorker(): Worker {
  if (worker) return worker;

  worker = new Worker(chrome.runtime.getURL('offscreen-worker.js'), {
    type: 'module',
  });

  worker.addEventListener('message', (event: MessageEvent) => {
    const msg = event.data;
    if (!msg) return;

    if (msg.type === 'STATUS') {
      if (msg.allModels) {
        latestAllModels = msg.allModels as AllModelsStatus;
      }
      chrome.runtime
        .sendMessage({
          type: 'MODEL_STATUS_EVENT',
          status: msg.status as ModelStatus,
          allModels: latestAllModels,
        })
        .catch(() => {});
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
          entry.reject(new Error(msg.error || 'Worker inference error'));
        }
      }
    }
  });

  worker.addEventListener('error', (err) => {
    const message = err.message || 'WebGPU Worker crashed';
    for (const [id, entry] of pendingCalls.entries()) {
      entry.reject(new Error(message));
      pendingCalls.delete(id);
    }
    worker = null;
  });

  worker.postMessage({
    type: 'INIT_ENV',
    wasmBaseUrl: chrome.runtime.getURL('assets/wasm/'),
  });

  return worker;
}

function ensureKokoroWorker(): Worker {
  if (kokoroWorker) return kokoroWorker;

  kokoroWorker = new Worker(chrome.runtime.getURL('kokoro-worker.js'), {
    type: 'module',
  });

  kokoroWorker.addEventListener('message', (event: MessageEvent) => {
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
  });

  kokoroWorker.addEventListener('error', (err) => {
    const message = err.message || 'Kokoro Worker crashed';
    for (const [id, entry] of pendingKokoroCalls.entries()) {
      entry.reject(new Error(message));
      pendingKokoroCalls.delete(id);
    }
    kokoroWorker = null;
  });

  kokoroWorker.postMessage({
    type: 'INIT_ENV',
    wasmBaseUrl: chrome.runtime.getURL('assets/wasm/'),
  });

  return kokoroWorker;
}

function callWorker<T>(payload: Record<string, unknown>): Promise<T> {
  const w = ensureWorker();
  const id = `w_${++callCounter}_${Date.now()}`;
  return new Promise<T>((resolve, reject) => {
    pendingCalls.set(id, {
      resolve: (data) => resolve(data as T),
      reject,
    });
    w.postMessage({ ...payload, id });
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

async function playKokoroPcm(pcmBuffer: ArrayBuffer, sampleRate: number, gen: number): Promise<void> {
  if (gen !== speakGeneration) return;
  const floatData = new Float32Array(pcmBuffer);
  if (floatData.length === 0) return;

  if (!audioCtx || audioCtx.state === 'closed') {
    audioCtx = new AudioContext({ sampleRate });
  }
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }

  const audioBuffer = audioCtx.createBuffer(1, floatData.length, sampleRate);
  audioBuffer.copyToChannel(floatData, 0);

  const source = audioCtx.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(audioCtx.destination);
  activeAudioSource = source;
  broadcastKokoroStatus({ speaking: true });

  source.onended = () => {
    if (activeAudioSource === source) {
      activeAudioSource = null;
      broadcastKokoroStatus({ speaking: false });
    }
  };
  source.start();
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
  }
  if (worker) {
    worker.postMessage({ type: 'ABORT', requestId });
  }
}

async function handleTranslate(
  msg: Extract<RuntimeMessage, { type: 'OFFSCREEN_TRANSLATE' }>,
): Promise<TranslateResult> {
  const { payload } = msg;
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
    if (stream) {
      chrome.runtime.sendMessage({ type: 'OFFSCREEN_STREAM_DONE', requestId, result }).catch(() => {});
    }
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
    if (stream) {
      chrome.runtime.sendMessage({ type: 'OFFSCREEN_STREAM_DONE', requestId, result }).catch(() => {});
    }
    return result;
  }

  const localModelId: LocalTranslationModelId = isLocalModelId(engine) ? engine : 'hy-mt-1.8b';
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
    if (stream) {
      chrome.runtime.sendMessage({ type: 'OFFSCREEN_STREAM_DONE', requestId, result }).catch(() => {});
    }
    return result;
  }

  const priority = scene === 'page' ? 1 : scene === 'subtitle' ? 6 : 10;
  resetIdleUnloadTimer(payload.autoUnloadMinutes);

  const workerResult = await enqueueGpuTask<{
    translatedText: string;
    durationMs: number;
    tokensGenerated?: number;
    tokensPerSec?: number;
  }>(requestId, priority, () =>
    callWorker({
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
    }),
  );

  const result: TranslateResult = {
    requestId,
    translatedText: workerResult.translatedText,
    detectedSourceLang,
    targetLang: normalizedTarget,
    engine: localModelId,
    durationMs: workerResult.durationMs,
    tokensGenerated: workerResult.tokensGenerated,
    tokensPerSec: workerResult.tokensPerSec,
  };

  if (stream) {
    chrome.runtime.sendMessage({ type: 'OFFSCREEN_STREAM_DONE', requestId, result }).catch(() => {});
  }
  return result;
}

chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
  if (!('target' in message) || message.target !== 'offscreen') {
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
          });
          latestAllModels = all;
          resetIdleUnloadTimer(message.autoUnloadMinutes);
          sendResponse({ ok: true, data: all });
          break;
        }
        case 'OFFSCREEN_MODEL_UNLOAD': {
          const all = await callWorker<AllModelsStatus>({
            type: 'UNLOAD',
            localModelId: message.localModelId,
          });
          latestAllModels = all;
          sendResponse({ ok: true, data: all });
          break;
        }
        case 'OFFSCREEN_MODEL_CLEAR_CACHE': {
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
          await playKokoroPcm(synth.pcm, synth.sampleRate, gen);
          sendResponse({
            ok: true,
            data: {
              durationMs: synth.durationMs,
              audioSec: synth.audioSec,
              sampleRate: synth.sampleRate,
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
      sendResponse({ ok: false, error: errorText });
    }
  })();

  return true;
});
