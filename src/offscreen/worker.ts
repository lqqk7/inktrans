import {
  env,
  pipeline,
  TextStreamer,
  InterruptableStoppingCriteria,
  type TextGenerationPipeline,
} from '@huggingface/transformers';
import { ModelExecutionError, translationFailure } from '../shared/messages.js';
import { getLocalModelSpec, LOCAL_TRANSLATION_MODELS } from '../shared/models.js';
import { buildLocalModelMessages, cleanHyMtOutput } from '../shared/prompts.js';
import { buildModelCachePrefix, MODEL_MIRRORS } from '../shared/storage.js';
import type {
  AllModelsStatus,
  GlossaryEntry,
  LocalTranslationModelId,
  ModelDtype,
  ModelMirrorId,
  ModelStatus,
} from '../shared/types.js';

type WorkerCommand =
  | { type: 'INIT_ENV'; wasmBaseUrl: string; previousModels?: AllModelsStatus['models'] }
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
      onlyIfCached?: boolean;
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
      style?: import('../shared/types.js').TranslationStyle;
      contextHint?: string;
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

interface ActiveRun {
  requestId: string;
  modelId: LocalTranslationModelId;
  pipe: TextGenerationPipeline;
  stopping: InterruptableStoppingCriteria;
  aborted: boolean;
  done: Promise<void>;
}

const LOAD_CANCELLED = '模型加载已取消';
const NOT_CACHED = '当前镜像下未找到本地缓存，已跳过加载';
const MAX_ABORTED_IDS = 256;

let wasmBaseUrl = '';
const loadedPipelines = new Map<LocalTranslationModelId, LoadedEntry>();
const inflightLoads = new Map<LocalTranslationModelId, Promise<TextGenerationPipeline>>();
// 加载代次：卸载/删除时递增，使进行中的加载作废
const loadGenerations = new Map<LocalTranslationModelId, number>();
// 同一模型的加载与删缓存串行执行
const modelLocks = new Map<LocalTranslationModelId, Promise<unknown>>();
// 每个模型下载请求的中止控制器，取消时真正中断网络下载
const loadAbortControllers = new Map<LocalTranslationModelId, AbortController>();

let webgpuDetectPromise: Promise<void> | null = null;
let webgpuSupported = false;
let fp16Supported = false;
let gpuName = '';

// 正在推理的请求；卸载模型前须中断并等待其结束
const activeRuns = new Map<string, ActiveRun>();
// 尚未开始推理就被取消的请求（如模型加载期间收到 ABORT）
const abortedRequestIds = new Set<string>();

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

function rememberAborted(requestId: string) {
  abortedRequestIds.add(requestId);
  if (abortedRequestIds.size > MAX_ABORTED_IDS) {
    const oldest = abortedRequestIds.values().next().value;
    if (oldest !== undefined) abortedRequestIds.delete(oldest);
  }
}

function currentGen(id: LocalTranslationModelId): number {
  return loadGenerations.get(id) ?? 0;
}

/** 作废该模型进行中的加载并中断其下载。 */
function cancelPendingLoad(id: LocalTranslationModelId) {
  loadGenerations.set(id, currentGen(id) + 1);
  inflightLoads.delete(id);
  // 不在此删除：被取消的加载后续发出的请求仍需拿到已中断的 signal，由该次加载的 finally 移除
  loadAbortControllers.get(id)?.abort();
}

function withModelLock<T>(id: LocalTranslationModelId, fn: () => Promise<T>): Promise<T> {
  const prev = modelLocks.get(id) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  const tail = next.catch(() => {});
  modelLocks.set(id, tail);
  void tail.then(() => {
    if (modelLocks.get(id) === tail) modelLocks.delete(id);
  });
  return next;
}

let fetchPatched = false;

// 给 transformers 的下载请求挂上对应模型的 AbortSignal
function patchAbortableFetch() {
  if (fetchPatched) return;
  fetchPatched = true;
  const baseFetch = env.fetch;
  env.fetch = (input: string | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.href;
    const spec = LOCAL_TRANSLATION_MODELS.find((m) => url.includes(`/${m.repoId}/`));
    const signal = spec ? loadAbortControllers.get(spec.id)?.signal : undefined;
    return baseFetch(input, signal ? { ...(init ?? {}), signal } : init);
  };
}

function configureTransformersEnv(mirror: ModelMirrorId) {
  patchAbortableFetch();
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

// 并发调用共享同一次检测；拿不到 adapter 时不缓存失败结果，允许下次重试
function detectWebGPU(): Promise<void> {
  if (!webgpuDetectPromise) {
    const task = runWebGPUDetection().then((retryable) => {
      if (retryable && webgpuDetectPromise === task) webgpuDetectPromise = null;
    });
    webgpuDetectPromise = task;
  }
  return webgpuDetectPromise;
}

/** 返回 true 表示本次失败可重试。 */
async function runWebGPUDetection(): Promise<boolean> {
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
    return false;
  }

  try {
    const adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      webgpuSupported = false;
      fp16Supported = false;
      gpuName = '';
      return true;
    }
    webgpuSupported = true;
    fp16Supported = adapter.features.has('shader-f16');
    const info = adapter.info;
    gpuName =
      [info?.vendor, info?.description || info?.architecture || info?.device]
        .filter(Boolean)
        .join(' ')
        .trim() || 'WebGPU Adapter';
    return false;
  } catch {
    webgpuSupported = false;
    fp16Supported = false;
    gpuName = '';
    return true;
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
  mirror: ModelMirrorId,
): Promise<{ cached: boolean; cachedBytes: number; otherMirrorCached: boolean }> {
  try {
    if (typeof caches === 'undefined') {
      return { cached: false, cachedBytes: 0, otherMirrorCached: false };
    }
    const spec = getLocalModelSpec(localModelId);
    const cache = await caches.open('transformers-cache');
    const keys = await cache.keys();
    const marker = dtype === 'q4f16' ? spec.cacheMarkerQ4f16 : spec.cacheMarkerQ4;
    // 缓存键含镜像 host，只认当前镜像下的文件
    const prefix = buildModelCachePrefix(mirror, spec.repoId);
    const otherPrefixes = (Object.keys(MODEL_MIRRORS) as ModelMirrorId[])
      .filter((m) => m !== mirror)
      .map((m) => buildModelCachePrefix(m, spec.repoId));
    let hasMainWeights = false;
    let otherMirrorCached = false;
    let totalBytes = 0;

    for (const req of keys) {
      if (!req.url.startsWith(prefix)) {
        if (req.url.includes(marker) && otherPrefixes.some((p) => req.url.startsWith(p))) {
          otherMirrorCached = true;
        }
        continue;
      }
      if (req.url.includes(marker)) {
        hasMainWeights = true;
      }
      const resp = await cache.match(req);
      const len = Number(resp?.headers.get('content-length') || 0);
      if (len > 0) totalBytes += len;
    }
    return {
      cached: hasMainWeights,
      cachedBytes: totalBytes,
      otherMirrorCached: !hasMainWeights && otherMirrorCached,
    };
  } catch {
    return { cached: false, cachedBytes: 0, otherMirrorCached: false };
  }
}

function modelsInUse(): Set<LocalTranslationModelId> {
  return new Set(Array.from(activeRuns.values(), (r) => r.modelId));
}

async function evictLruIfNeeded(keepId: LocalTranslationModelId, maxResidentModels: number) {
  const limit = Math.min(3, Math.max(1, maxResidentModels || 1));
  while (loadedPipelines.size >= limit) {
    // 正在推理的模型不参与淘汰（允许暂时超出上限）
    const busy = modelsInUse();
    let oldestId: LocalTranslationModelId | null = null;
    let oldestTime = Infinity;
    for (const [id, entry] of loadedPipelines.entries()) {
      if (id === keepId || busy.has(id)) continue;
      if (entry.lastUsedAt < oldestTime) {
        oldestTime = entry.lastUsedAt;
        oldestId = id;
      }
    }
    if (!oldestId) break;
    await unloadOneModel(oldestId, false);
  }
}

/** 中断并等待仍在使用该实例的推理结束，再释放显存。 */
async function retirePipeline(pipe: TextGenerationPipeline): Promise<void> {
  const runs = Array.from(activeRuns.values()).filter((r) => r.pipe === pipe);
  for (const run of runs) {
    run.aborted = true;
    run.stopping.interrupt();
  }
  await Promise.all(runs.map((r) => r.done));
  await releasePipeline(pipe);
}

async function releasePipeline(pipe: TextGenerationPipeline): Promise<void> {
  try {
    await pipe.dispose();
  } catch {
    // ignore dispose errors
  }
}

/** 同步移出常驻表（之后的请求拿不到旧实例），再安全释放。 */
async function disposeLoadedModel(id: LocalTranslationModelId): Promise<void> {
  const entry = loadedPipelines.get(id);
  if (!entry) return;
  loadedPipelines.delete(id);
  await retirePipeline(entry.pipe);
}

async function unloadOneModel(id: LocalTranslationModelId, cancelLoad = true): Promise<void> {
  if (cancelLoad) cancelPendingLoad(id);
  await disposeLoadedModel(id);
  const targetDtype = resolveDtype(statuses[id].dtype ?? 'auto');
  const { cached, cachedBytes, otherMirrorCached } = await checkModelCached(
    id,
    targetDtype,
    statuses[id].mirror,
  );
  emitModelStatus(id, {
    state: 'idle',
    progress: cached ? 100 : 0,
    loadedBytes: cachedBytes,
    totalBytes: cachedBytes,
    currentFile: '',
    cached,
    otherMirrorCached,
    error: undefined,
  });
}

// 全部卸载（含空闲自动卸载）只释放常驻模型，不打断进行中的下载
async function unloadAllModels(): Promise<void> {
  const ids = Array.from(loadedPipelines.keys());
  for (const id of ids) {
    await unloadOneModel(id, false);
  }
}

async function ensureModelLoaded(
  localModelId: LocalTranslationModelId,
  mirror: ModelMirrorId,
  requestedDtype: ModelDtype,
  maxResidentModels: number,
  onlyIfCached = false,
): Promise<TextGenerationPipeline> {
  await detectWebGPU();
  const spec = getLocalModelSpec(localModelId);

  if (!webgpuSupported) {
    const err =
      '当前设备或浏览器不支持 WebGPU，无法运行本地模型（请检查 Chrome 硬件加速，或继续使用 Chrome 原生翻译）';
    emitModelStatus(spec.id, { state: 'error', error: err, mirror, dtype: resolveDtype(requestedDtype) });
    throw new ModelExecutionError(err, 'load');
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

  // 检查与登记之间不能有 await，否则并发请求会各自加载
  const inflight = inflightLoads.get(spec.id);
  if (inflight) return inflight;

  const task = loadModel(spec.id, mirror, targetDtype, maxResidentModels, onlyIfCached);
  inflightLoads.set(spec.id, task);
  void task
    .finally(() => {
      if (inflightLoads.get(spec.id) === task) inflightLoads.delete(spec.id);
    })
    .catch(() => {});
  return task;
}

function loadModel(
  id: LocalTranslationModelId,
  mirror: ModelMirrorId,
  targetDtype: 'q4f16' | 'q4',
  maxResidentModels: number,
  onlyIfCached: boolean,
): Promise<TextGenerationPipeline> {
  const spec = getLocalModelSpec(id);
  const gen = currentGen(spec.id);
  const isCancelled = () => currentGen(spec.id) !== gen;

  return withModelLock(spec.id, async () => {
    if (isCancelled()) throw new Error(LOAD_CANCELLED);

    // 排队期间可能已被其他请求加载好
    const ready = loadedPipelines.get(spec.id);
    if (ready && ready.dtype === targetDtype) {
      ready.lastUsedAt = Date.now();
      return ready.pipe;
    }
    // dtype 不同的旧实例先安全释放
    if (ready) await disposeLoadedModel(spec.id);

    await evictLruIfNeeded(spec.id, maxResidentModels);
    configureTransformersEnv(mirror);

    const { cached } = await checkModelCached(spec.id, targetDtype, mirror);
    if (isCancelled()) throw new Error(LOAD_CANCELLED);
    if (onlyIfCached && !cached) throw new Error(NOT_CACHED);

    const fileTotals = new Map<string, { loaded: number; total: number }>();
    const controller = new AbortController();
    loadAbortControllers.set(spec.id, controller);

    emitModelStatus(spec.id, {
      state: cached ? 'loading' : 'downloading',
      mirror,
      dtype: targetDtype,
      progress: 0,
      loadedBytes: 0,
      totalBytes: 0,
      currentFile: cached ? `正在从本地缓存加载 ${spec.shortLabel}...` : `准备下载 ${spec.shortLabel}...`,
      cached,
      otherMirrorCached: false,
      error: undefined,
    });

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
          // 已取消的加载不再推送进度，避免覆盖 idle 状态
          if (!info || isCancelled()) return;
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

      // 加载期间被卸载/删除：释放新实例，不写入常驻表
      if (isCancelled()) {
        await releasePipeline(pipe);
        throw new Error(LOAD_CANCELLED);
      }

      const { cachedBytes } = await checkModelCached(spec.id, targetDtype, mirror);
      if (isCancelled()) {
        await releasePipeline(pipe);
        throw new Error(LOAD_CANCELLED);
      }

      const now = Date.now();
      const stale = loadedPipelines.get(spec.id);
      loadedPipelines.set(spec.id, {
        pipe,
        dtype: targetDtype,
        mirror,
        lastUsedAt: now,
      });
      // 防御：若仍有旧实例，释放之，避免显存泄漏
      if (stale && stale.pipe !== pipe) void retirePipeline(stale.pipe);

      emitModelStatus(spec.id, {
        state: 'ready',
        mirror,
        dtype: targetDtype,
        progress: 100,
        loadedBytes: cachedBytes,
        totalBytes: cachedBytes,
        currentFile: '',
        cached: true,
        otherMirrorCached: false,
        error: undefined,
        lastUsedAt: now,
      });
      return pipe;
    } catch (err) {
      if (isCancelled()) throw new Error(LOAD_CANCELLED);
      const message = (err instanceof Error ? err.message : String(err)) || 'WebGPU model load failed';
      emitModelStatus(spec.id, { state: 'error', error: message, currentFile: '' });
      throw new ModelExecutionError(message, 'load');
    } finally {
      if (loadAbortControllers.get(spec.id) === controller) loadAbortControllers.delete(spec.id);
    }
  });
}

async function clearModelCache(
  localModelId: LocalTranslationModelId,
  mirror: ModelMirrorId,
  modelDtype: ModelDtype,
): Promise<void> {
  const spec = getLocalModelSpec(localModelId);
  // 先作废并中断进行中的下载，再在模型锁内等其结束后清缓存，避免残留文件写回
  cancelPendingLoad(spec.id);
  await withModelLock(spec.id, async () => {
    await disposeLoadedModel(spec.id);
    try {
      if (typeof caches !== 'undefined') {
        const cache = await caches.open('transformers-cache');
        const keys = await cache.keys();
        await Promise.all(
          keys.filter((req) => req.url.includes(`/${spec.repoId}/`)).map((req) => cache.delete(req)),
        );
      }
    } catch {
      // ignore
    }
  });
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
    otherMirrorCached: false,
    error: undefined,
  });
}

function postAbortedResult(id: string) {
  self.postMessage({
    type: 'RESULT',
    id,
    ok: true,
    data: { translatedText: '', durationMs: 0, tokensGenerated: 0, aborted: true },
  });
}

async function runTranslate(cmd: Extract<WorkerCommand, { type: 'TRANSLATE' }>) {
  const spec = getLocalModelSpec(cmd.localModelId);
  // 已取消的请求不再触发模型加载
  if (abortedRequestIds.delete(cmd.requestId)) {
    postAbortedResult(cmd.id);
    return;
  }
  const gen = currentGen(spec.id);
  let pipe: TextGenerationPipeline;
  try {
    pipe = await ensureModelLoaded(spec.id, cmd.mirror, cmd.modelDtype, cmd.maxResidentModels);
  } catch (err) {
    if (abortedRequestIds.delete(cmd.requestId) || gen !== currentGen(spec.id)) {
      postAbortedResult(cmd.id);
      return;
    }
    throw err;
  }
  // 加载期间收到 ABORT，或实例在此期间已被卸载
  if (abortedRequestIds.delete(cmd.requestId) || loadedPipelines.get(spec.id)?.pipe !== pipe) {
    postAbortedResult(cmd.id);
    return;
  }

  // 先构建消息：登记之后若抛错，done 将永不 resolve
  const messages = buildLocalModelMessages({
    modelId: spec.id,
    text: cmd.text,
    sourceLang: cmd.sourceLang,
    targetLang: cmd.targetLang,
    glossary: spec.supportsGlossary ? cmd.glossary : [],
    style: cmd.style,
    contextHint: cmd.contextHint,
  });

  // 同步登记，保证卸载时能看到这次推理并先中断、等待
  const stopping = new InterruptableStoppingCriteria();
  let finishRun: () => void = () => {};
  const run: ActiveRun = {
    requestId: cmd.requestId,
    modelId: spec.id,
    pipe,
    stopping,
    aborted: false,
    done: new Promise<void>((resolve) => {
      finishRun = resolve;
    }),
  };
  activeRuns.set(cmd.requestId, run);

  const started = performance.now();

  let accumulated = '';
  let tokenCount = 0;
  const firstTokenTime = { value: 0 };

  const maxNewTokens = Math.min(1024, Math.max(96, Math.ceil(cmd.text.length * 2.5)));

  try {
    const streamer = new TextStreamer(pipe.tokenizer, {
      skip_prompt: true,
      skip_special_tokens: true,
      callback_function: (chunk: string) => {
        if (!chunk || run.aborted) return;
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
        // 被中断的残缺译文，后台不得写入缓存和历史
        aborted: run.aborted || stopping.interrupted || undefined,
      },
    });
  } catch (err) {
    // 卸载或取消引发的异常不能触发恢复，也不能覆盖刚换上的实例。
    if (run.aborted || stopping.interrupted || loadedPipelines.get(spec.id)?.pipe !== pipe) {
      postAbortedResult(cmd.id);
      return;
    }
    loadedPipelines.delete(spec.id);
    const message = (err instanceof Error ? err.message : String(err)) || 'WebGPU inference failed';
    emitModelStatus(spec.id, { state: 'error', error: message, currentFile: '' });
    // 当前推理尚未退出，不能用会等待自身 done 的 retirePipeline。
    await releasePipeline(pipe);
    if (run.aborted || gen !== currentGen(spec.id)) {
      postAbortedResult(cmd.id);
      return;
    }
    throw new ModelExecutionError(message, 'inference');
  } finally {
    if (activeRuns.get(cmd.requestId) === run) activeRuns.delete(cmd.requestId);
    finishRun();
  }
}

self.addEventListener('message', async (event: MessageEvent<WorkerCommand>) => {
  const cmd = event.data;
  if (!cmd) return;

  try {
    switch (cmd.type) {
      case 'INIT_ENV': {
        wasmBaseUrl = cmd.wasmBaseUrl;
        // 崩溃重建后沿用缓存信息和故障原因，旧的显存实例已经全部失效。
        if (cmd.previousModels) Object.assign(statuses, cmd.previousModels);
        break;
      }
      case 'CHECK_ALL_STATUS': {
        await detectWebGPU();
        const targetDtype = resolveDtype(cmd.modelDtype);
        for (const spec of LOCAL_TRANSLATION_MODELS) {
          const { cached, cachedBytes, otherMirrorCached } = await checkModelCached(
            spec.id,
            targetDtype,
            cmd.mirror,
          );
          const isLoaded = loadedPipelines.has(spec.id);
          const previous = statuses[spec.id];
          const curState = previous.state;
          const isBusy = curState === 'downloading' || curState === 'loading';
          const keepError =
            !isLoaded && curState === 'error' && previous.mirror === cmd.mirror &&
            (!previous.dtype || previous.dtype === targetDtype);
          statuses[spec.id] = {
            ...statuses[spec.id],
            mirror: cmd.mirror,
            dtype: targetDtype,
            cached,
            otherMirrorCached,
            loadedBytes: isBusy ? statuses[spec.id].loadedBytes : cachedBytes,
            totalBytes: isBusy ? statuses[spec.id].totalBytes : cachedBytes,
            webgpuSupported,
            fp16Supported,
            gpuName,
            state: isLoaded ? 'ready' : isBusy || keepError ? curState : 'idle',
            progress: isLoaded || (!isBusy && cached) ? 100 : isBusy ? statuses[spec.id].progress : 0,
            error: keepError ? previous.error : undefined,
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
          cmd.onlyIfCached,
        );
        self.postMessage({ type: 'RESULT', id: cmd.id, ok: true, data: buildAllStatusSnapshot() });
        break;
      }
      case 'TRANSLATE': {
        await runTranslate(cmd);
        break;
      }
      case 'ABORT': {
        const run = activeRuns.get(cmd.requestId);
        if (run) {
          run.aborted = true;
          run.stopping.interrupt();
        } else {
          // 还没开始推理（排队或加载中），记下来，开始前检查
          rememberAborted(cmd.requestId);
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
    if ('id' in cmd && cmd.id) {
      self.postMessage({ type: 'RESULT', id: cmd.id, ...translationFailure(err) });
    }
  }
});
