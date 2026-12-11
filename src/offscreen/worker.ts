import {
  env,
  pipeline,
  TextStreamer,
  InterruptableStoppingCriteria,
  type TextGenerationPipeline,
} from '@huggingface/transformers';
import { getLocalModelSpec, LOCAL_TRANSLATION_MODELS } from '../shared/models.js';
import { buildLocalModelMessages, cleanHyMtOutput } from '../shared/prompts.js';
import { MODEL_MIRRORS } from '../shared/storage.js';
import type {
  AllModelsStatus,
  GlossaryEntry,
  LocalTranslationModelId,
  ModelDtype,
  ModelMirrorId,
  ModelStatus,
} from '../shared/types.js';

type WorkerCommand =
  | { type: 'INIT_ENV'; wasmBaseUrl: string }
  | {
      type: 'CHECK_ALL_STATUS';
      id: string;
      mirror: ModelMirrorId;
      modelDtype: ModelDtype;
    }
  | {
      type: 'PREPARE_MODEL';
      id: string;
      localModelId: LocalTranslationModelId;
      mirror: ModelMirrorId;
      modelDtype: ModelDtype;
      maxResidentModels: number;
    }
  | {
      type: 'TRANSLATE';
      id: string;
      requestId: string;
      localModelId: LocalTranslationModelId;
      text: string;
      sourceLang: string;
      targetLang: string;
      glossary: GlossaryEntry[];
      mirror: ModelMirrorId;
      modelDtype: ModelDtype;
      maxResidentModels: number;
    }
  | { type: 'ABORT'; requestId: string }
  | { type: 'UNLOAD'; id: string; localModelId?: LocalTranslationModelId }
  | {
      type: 'CLEAR_CACHE';
      id: string;
      localModelId: LocalTranslationModelId;
      mirror: ModelMirrorId;
      modelDtype: ModelDtype;
    };

interface LoadedEntry {
  pipe: TextGenerationPipeline;
  dtype: 'q4f16' | 'q4';
  mirror: ModelMirrorId;
  lastUsedAt: number;
}

let wasmBaseUrl = '';
const loadedPipelines = new Map<LocalTranslationModelId, LoadedEntry>();
const inflightLoads = new Map<LocalTranslationModelId, Promise<TextGenerationPipeline>>();

let webgpuChecked = false;
let webgpuSupported = false;
let fp16Supported = false;
let gpuName = '';

let activeRequestId: string | null = null;
let activeStoppingCriteria: InterruptableStoppingCriteria | null = null;

function createInitialModelStatus(id: LocalTranslationModelId): ModelStatus {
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

const statuses: Record<LocalTranslationModelId, ModelStatus> = {
  'qwen3-0.6b': createInitialModelStatus('qwen3-0.6b'),
  'hy-mt-1.8b': createInitialModelStatus('hy-mt-1.8b'),
  'translategemma-4b': createInitialModelStatus('translategemma-4b'),
};

function buildAllStatusSnapshot(): AllModelsStatus {
  return {
    webgpuSupported,
    fp16Supported,
    gpuName,
    loadedModelIds: Array.from(loadedPipelines.keys()),
    models: {
      'qwen3-0.6b': { ...statuses['qwen3-0.6b'] },
      'hy-mt-1.8b': { ...statuses['hy-mt-1.8b'] },
      'translategemma-4b': { ...statuses['translategemma-4b'] },
    },
  };
}

function emitModelStatus(id: LocalTranslationModelId, patch: Partial<ModelStatus>) {
  statuses[id] = {
    ...statuses[id],
    ...patch,
    webgpuSupported,
    fp16Supported,
    gpuName,
  };
  self.postMessage({
    type: 'STATUS',
    status: statuses[id],
    allModels: buildAllStatusSnapshot(),
  });
}

function configureTransformersEnv(mirror: ModelMirrorId) {
  env.allowLocalModels = false;
  env.allowRemoteModels = true;
  env.useBrowserCache = true;
  env.useWasmCache = false;
  env.remoteHost = MODEL_MIRRORS[mirror]?.host ?? MODEL_MIRRORS.huggingface.host;

  const wasm = env.backends?.onnx?.wasm;
  if (wasm) {
    wasm.numThreads = 1;
    if (wasmBaseUrl) {
      wasm.wasmPaths = {
        mjs: `${wasmBaseUrl}ort-wasm-simd-threaded.asyncify.mjs`,
        wasm: `${wasmBaseUrl}ort-wasm-simd-threaded.asyncify.wasm`,
      };
    }
  }
}

async function detectWebGPU(): Promise<void> {
  if (webgpuChecked) return;
  webgpuChecked = true;

  const nav = self.navigator as Navigator & {
    gpu?: {
      requestAdapter(opts?: { powerPreference?: string }): Promise<{
        features: Set<string>;
        info?: { vendor?: string; architecture?: string; description?: string; device?: string };
      } | null>;
    };
  };

  if (!nav.gpu) {
    webgpuSupported = false;
    fp16Supported = false;
    gpuName = '';
    return;
  }

  try {
    const adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      webgpuSupported = false;
      fp16Supported = false;
      gpuName = '';
      return;
    }
    webgpuSupported = true;
    fp16Supported = adapter.features.has('shader-f16');
    const info = adapter.info;
    gpuName =
      [info?.vendor, info?.description || info?.architecture || info?.device]
        .filter(Boolean)
        .join(' ')
        .trim() || 'WebGPU Adapter';
  } catch {
    webgpuSupported = false;
    fp16Supported = false;
    gpuName = '';
  }
}

function resolveDtype(requested: ModelDtype): 'q4f16' | 'q4' {
  if (requested === 'q4f16') return fp16Supported ? 'q4f16' : 'q4';
  if (requested === 'q4') return 'q4';
  return fp16Supported ? 'q4f16' : 'q4';
}

async function checkModelCached(
  localModelId: LocalTranslationModelId,
  dtype: 'q4f16' | 'q4',
): Promise<{ cached: boolean; cachedBytes: number }> {
  try {
    if (typeof caches === 'undefined') return { cached: false, cachedBytes: 0 };
    const spec = getLocalModelSpec(localModelId);
    const cache = await caches.open('transformers-cache');
    const keys = await cache.keys();
    const marker = dtype === 'q4f16' ? spec.cacheMarkerQ4f16 : spec.cacheMarkerQ4;
    let hasMainWeights = false;
    let totalBytes = 0;

    for (const req of keys) {
      if (!req.url.includes(spec.repoId)) continue;
      if (req.url.includes(marker)) {
        hasMainWeights = true;
      }
      const resp = await cache.match(req);
      const len = Number(resp?.headers.get('content-length') || 0);
      if (len > 0) totalBytes += len;
    }
    return { cached: hasMainWeights, cachedBytes: totalBytes };
  } catch {
    return { cached: false, cachedBytes: 0 };
  }
}

async function evictLruIfNeeded(keepId: LocalTranslationModelId, maxResidentModels: number) {
  const limit = Math.min(3, Math.max(1, maxResidentModels || 1));
  while (loadedPipelines.size >= limit) {
    let oldestId: LocalTranslationModelId | null = null;
    let oldestTime = Infinity;
    for (const [id, entry] of loadedPipelines.entries()) {
      if (id === keepId) continue;
      if (entry.lastUsedAt < oldestTime) {
        oldestTime = entry.lastUsedAt;
        oldestId = id;
      }
    }
    if (!oldestId) break;
    await unloadOneModel(oldestId);
  }
}

async function unloadOneModel(id: LocalTranslationModelId): Promise<void> {
  const entry = loadedPipelines.get(id);
  if (entry) {
    loadedPipelines.delete(id);
    try {
      await entry.pipe.dispose();
    } catch {
      // ignore dispose errors
    }
  }
  const targetDtype = resolveDtype(statuses[id].dtype ?? 'auto');
  const { cached, cachedBytes } = await checkModelCached(id, targetDtype);
  emitModelStatus(id, {
    state: 'idle',
    progress: cached ? 100 : 0,
    loadedBytes: cachedBytes,
    totalBytes: cachedBytes,
    currentFile: '',
    cached,
    error: undefined,
  });
}

async function unloadAllModels(): Promise<void> {
  if (activeStoppingCriteria) {
    activeStoppingCriteria.interrupt();
  }
  const ids = Array.from(loadedPipelines.keys());
  for (const id of ids) {
    await unloadOneModel(id);
  }
}

async function ensureModelLoaded(
  localModelId: LocalTranslationModelId,
  mirror: ModelMirrorId,
  requestedDtype: ModelDtype,
  maxResidentModels: number,
): Promise<TextGenerationPipeline> {
  await detectWebGPU();
  const spec = getLocalModelSpec(localModelId);

  if (!webgpuSupported) {
    const err =
      '当前设备或浏览器不支持 WebGPU，无法运行本地模型（请检查 Chrome 硬件加速，或继续使用 Chrome 原生翻译）';
    emitModelStatus(spec.id, { state: 'error', error: err });
    throw new Error(err);
  }

  const targetDtype = resolveDtype(requestedDtype);
  const existing = loadedPipelines.get(spec.id);
  if (existing && existing.dtype === targetDtype) {
    existing.lastUsedAt = Date.now();
    emitModelStatus(spec.id, {
      state: 'ready',
      dtype: targetDtype,
      mirror: existing.mirror,
      progress: 100,
      cached: true,
      error: undefined,
      lastUsedAt: existing.lastUsedAt,
    });
    return existing.pipe;
  }

  if (existing && existing.dtype !== targetDtype) {
    await unloadOneModel(spec.id);
  }

  const inflight = inflightLoads.get(spec.id);
  if (inflight) return inflight;

  await evictLruIfNeeded(spec.id, maxResidentModels);
  configureTransformersEnv(mirror);

  const { cached } = await checkModelCached(spec.id, targetDtype);
  const fileTotals = new Map<string, { loaded: number; total: number }>();

  emitModelStatus(spec.id, {
    state: cached ? 'loading' : 'downloading',
    mirror,
    dtype: targetDtype,
    progress: 0,
    loadedBytes: 0,
    totalBytes: 0,
    currentFile: cached ? `正在从本地缓存加载 ${spec.shortLabel}...` : `准备下载 ${spec.shortLabel}...`,
    cached,
    error: undefined,
  });

  const task = (async () => {
    try {
      const pipe = (await pipeline('text-generation', spec.repoId, {
        dtype: targetDtype,
        device: 'webgpu',
        progress_callback: (info: {
          status?: string;
          file?: string;
          loaded?: number;
          total?: number;
          progress?: number;
        }) => {
          if (!info) return;
          const file = info.file || '';
          if (info.status === 'initiate' && file) {
            if (!fileTotals.has(file)) {
              fileTotals.set(file, { loaded: 0, total: 0 });
            }
          } else if (info.status === 'progress' && file) {
            fileTotals.set(file, { loaded: info.loaded ?? 0, total: info.total ?? 0 });
            let sumLoaded = 0;
            let sumTotal = 0;
            for (const entry of fileTotals.values()) {
              sumLoaded += entry.loaded;
              sumTotal += entry.total;
            }
            const pct =
              sumTotal > 0
                ? Math.min(99, Math.round((sumLoaded / sumTotal) * 100))
                : Math.round(info.progress ?? 0);
            emitModelStatus(spec.id, {
              state: cached ? 'loading' : 'downloading',
              progress: pct,
              loadedBytes: sumLoaded,
              totalBytes: sumTotal,
              currentFile: cached ? `从本地缓存读取 ${file}` : `正在下载 ${file}`,
            });
          } else if (info.status === 'done' && file) {
            const prev = fileTotals.get(file);
            if (prev && prev.total > 0) {
              fileTotals.set(file, { loaded: prev.total, total: prev.total });
            }
          } else if (info.status === 'ready') {
            emitModelStatus(spec.id, {
              state: 'loading',
              progress: 99,
              currentFile: '编译 WebGPU Shader...',
            });
          }
        },
      })) as unknown as TextGenerationPipeline;

      const now = Date.now();
      loadedPipelines.set(spec.id, {
        pipe,
        dtype: targetDtype,
        mirror,
        lastUsedAt: now,
      });

      const { cachedBytes } = await checkModelCached(spec.id, targetDtype);
      emitModelStatus(spec.id, {
        state: 'ready',
        mirror,
        dtype: targetDtype,
        progress: 100,
        loadedBytes: cachedBytes,
        totalBytes: cachedBytes,
        currentFile: '',
        cached: true,
        error: undefined,
        lastUsedAt: now,
      });
      return pipe;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      emitModelStatus(spec.id, { state: 'error', error: message, currentFile: '' });
      throw err;
    } finally {
      inflightLoads.delete(spec.id);
    }
  })();

  inflightLoads.set(spec.id, task);
  return task;
}

async function clearModelCache(
  localModelId: LocalTranslationModelId,
  mirror: ModelMirrorId,
  modelDtype: ModelDtype,
): Promise<void> {
  const spec = getLocalModelSpec(localModelId);
  await unloadOneModel(spec.id);
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open('transformers-cache');
      const keys = await cache.keys();
      await Promise.all(
        keys.filter((req) => req.url.includes(spec.repoId)).map((req) => cache.delete(req)),
      );
    }
  } catch {
    // ignore
  }
  await detectWebGPU();
  const targetDtype = resolveDtype(modelDtype);
  emitModelStatus(spec.id, {
    state: 'idle',
    mirror,
    dtype: targetDtype,
    progress: 0,
    loadedBytes: 0,
    totalBytes: 0,
    currentFile: '',
    cached: false,
    error: undefined,
  });
}

async function runTranslate(cmd: Extract<WorkerCommand, { type: 'TRANSLATE' }>) {
  const spec = getLocalModelSpec(cmd.localModelId);
  const pipe = await ensureModelLoaded(
    spec.id,
    cmd.mirror,
    cmd.modelDtype,
    cmd.maxResidentModels,
  );
  const started = performance.now();
  const messages = buildLocalModelMessages({
    modelId: spec.id,
    text: cmd.text,
    sourceLang: cmd.sourceLang,
    targetLang: cmd.targetLang,
    glossary: spec.supportsGlossary ? cmd.glossary : [],
  });

  const stopping = new InterruptableStoppingCriteria();
  activeRequestId = cmd.requestId;
  activeStoppingCriteria = stopping;

  let accumulated = '';
  let tokenCount = 0;
  const firstTokenTime = { value: 0 };

  const streamer = new TextStreamer(pipe.tokenizer, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: (chunk: string) => {
      if (!chunk) return;
      if (firstTokenTime.value === 0) {
        firstTokenTime.value = performance.now();
      }
      tokenCount += 1;
      accumulated += chunk;
      const cleanStream = accumulated.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trimStart();
      self.postMessage({
        type: 'CHUNK',
        requestId: cmd.requestId,
        chunk,
        accumulated: cleanStream,
      });
    },
  });

  const maxNewTokens = Math.min(1024, Math.max(96, Math.ceil(cmd.text.length * 2.5)));

  try {
    const output = (await pipe(messages as unknown as string, {
      max_new_tokens: maxNewTokens,
      do_sample: false,
      repetition_penalty: 1.05,
      streamer,
      stopping_criteria: [stopping],
    })) as unknown as Array<{ generated_text: Array<{ role: string; content: string }> }>;

    const lastMsg = output?.[0]?.generated_text?.at(-1);
    const finalRaw =
      accumulated || (typeof lastMsg?.content === 'string' ? lastMsg.content : '') || '';
    const translatedText = cleanHyMtOutput(finalRaw, cmd.text);
    const durationMs = Math.max(1, Math.round(performance.now() - started));
    const genWindowSec =
      firstTokenTime.value > 0
        ? Math.max(0.05, (performance.now() - firstTokenTime.value) / 1000)
        : durationMs / 1000;
    const tokensPerSec =
      tokenCount > 0 ? Number((tokenCount / genWindowSec).toFixed(1)) : undefined;

    const entry = loadedPipelines.get(spec.id);
    if (entry) entry.lastUsedAt = Date.now();
    emitModelStatus(spec.id, { lastUsedAt: Date.now() });

    self.postMessage({
      type: 'RESULT',
      id: cmd.id,
      ok: true,
      data: {
        translatedText,
        durationMs,
        tokensGenerated: tokenCount,
        tokensPerSec,
      },
    });
  } finally {
    if (activeRequestId === cmd.requestId) {
      activeRequestId = null;
      activeStoppingCriteria = null;
    }
  }
}

self.addEventListener('message', async (event: MessageEvent<WorkerCommand>) => {
  const cmd = event.data;
  if (!cmd) return;

  try {
    switch (cmd.type) {
      case 'INIT_ENV': {
        wasmBaseUrl = cmd.wasmBaseUrl;
        break;
      }
      case 'CHECK_ALL_STATUS': {
        await detectWebGPU();
        const targetDtype = resolveDtype(cmd.modelDtype);
        for (const spec of LOCAL_TRANSLATION_MODELS) {
          const { cached, cachedBytes } = await checkModelCached(spec.id, targetDtype);
          const isLoaded = loadedPipelines.has(spec.id);
          const curState = statuses[spec.id].state;
          const isBusy = curState === 'downloading' || curState === 'loading';
          statuses[spec.id] = {
            ...statuses[spec.id],
            mirror: cmd.mirror,
            dtype: targetDtype,
            cached,
            loadedBytes: isBusy ? statuses[spec.id].loadedBytes : cachedBytes,
            totalBytes: isBusy ? statuses[spec.id].totalBytes : cachedBytes,
            webgpuSupported,
            fp16Supported,
            gpuName,
            state: isLoaded ? 'ready' : isBusy ? curState : 'idle',
            progress: isLoaded || (!isBusy && cached) ? 100 : isBusy ? statuses[spec.id].progress : 0,
            error: isBusy ? statuses[spec.id].error : undefined,
          };
        }
        const snap = buildAllStatusSnapshot();
        self.postMessage({ type: 'RESULT', id: cmd.id, ok: true, data: snap });
        break;
      }
      case 'PREPARE_MODEL': {
        await ensureModelLoaded(
          cmd.localModelId,
          cmd.mirror,
          cmd.modelDtype,
          cmd.maxResidentModels,
        );
        self.postMessage({ type: 'RESULT', id: cmd.id, ok: true, data: buildAllStatusSnapshot() });
        break;
      }
      case 'TRANSLATE': {
        await runTranslate(cmd);
        break;
      }
      case 'ABORT': {
        if (activeRequestId === cmd.requestId && activeStoppingCriteria) {
          activeStoppingCriteria.interrupt();
        }
        break;
      }
      case 'UNLOAD': {
        if (cmd.localModelId) {
          await unloadOneModel(cmd.localModelId);
        } else {
          await unloadAllModels();
        }
        self.postMessage({ type: 'RESULT', id: cmd.id, ok: true, data: buildAllStatusSnapshot() });
        break;
      }
      case 'CLEAR_CACHE': {
        await clearModelCache(cmd.localModelId, cmd.mirror, cmd.modelDtype);
        self.postMessage({ type: 'RESULT', id: cmd.id, ok: true, data: buildAllStatusSnapshot() });
        break;
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if ('id' in cmd && cmd.id) {
      self.postMessage({ type: 'RESULT', id: cmd.id, ok: false, error: message });
    }
  }
});
