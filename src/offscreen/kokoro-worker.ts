import {
  AutoConfig,
  AutoTokenizer,
  env,
  StyleTextToSpeech2Model,
  Tensor,
  type PreTrainedTokenizer,
} from '@huggingface/transformers';
import { phonemize } from 'phonemizer';
import { KOKORO_MODEL_ID } from '../shared/models.js';
import { buildModelCachePrefix, MODEL_MIRRORS } from '../shared/storage.js';
import type { KokoroStatus, ModelMirrorId } from '../shared/types.js';

type KokoroWorkerCommand =
  | { type: 'INIT_ENV'; wasmBaseUrl: string }
  | { type: 'CHECK_STATUS'; id: string; mirror: ModelMirrorId; voice: string }
  | { type: 'PREPARE'; id: string; mirror: ModelMirrorId; voice: string; onlyIfCached?: boolean }
  | {
      type: 'SYNTHESIZE';
      id: string;
      text: string;
      mirror: ModelMirrorId;
      voice: string;
      speed: number;
    }
  | { type: 'UNLOAD'; id: string }
  | { type: 'CLEAR_CACHE'; id: string; mirror: ModelMirrorId; voice: string };

const SAMPLE_RATE = 24000;
const VOICE_CACHE_NAME = 'kokoro-voices';
const PUNCT_RE = /(\s*[;:,.!?¡¿—…"«»“”(){}[\]]+\s*)+/g;

let wasmBaseUrl = '';
let model: StyleTextToSpeech2Model | null = null;
let tokenizer: PreTrainedTokenizer | null = null;
let loadPromise: Promise<void> | null = null;
let loadPromiseGen = -1;
// 加载代次：卸载/删除时递增，使进行中的加载作废
let kokoroGen = 0;
// 加载与删缓存串行执行
let opChain: Promise<unknown> = Promise.resolve();
// 中断进行中的模型下载
let loadAbortController: AbortController | null = null;
// 正在合成的任务；卸载前须等待其结束
const activeSyntheses = new Set<Promise<unknown>>();
const LOAD_CANCELLED = 'Kokoro 加载已取消';
const voiceCache = new Map<string, Float32Array>();

let status: KokoroStatus = {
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

function emitStatus(patch: Partial<KokoroStatus>) {
  status = { ...status, ...patch };
  self.postMessage({ type: 'KOKORO_STATUS', status });
}

function withOpLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = opChain.catch(() => {}).then(fn);
  opChain = next.catch(() => {});
  return next;
}

function cancelPendingLoad() {
  kokoroGen += 1;
  // 不在此置空：被取消的加载后续请求仍需拿到已中断的 signal，由该次加载的 finally 清理
  loadAbortController?.abort();
}

let fetchPatched = false;

// 给 Kokoro 模型下载挂上 AbortSignal，取消时真正中断网络请求
function patchAbortableFetch() {
  if (fetchPatched) return;
  fetchPatched = true;
  const baseFetch = env.fetch;
  env.fetch = (input: string | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.href;
    const signal = url.includes(`/${KOKORO_MODEL_ID}/`) ? loadAbortController?.signal : undefined;
    return baseFetch(input, signal ? { ...(init ?? {}), signal } : init);
  };
}

function configureEnv(mirror: ModelMirrorId) {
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

function normalizeEnglishText(raw: string): string {
  return raw
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\(/g, '«')
    .replace(/\)/g, '»')
    .replace(/[^\S \n]/g, ' ')
    .replace(/ {2,}/g, ' ')
    .replace(/\bD[Rr]\.(?= [A-Z])/g, 'Doctor')
    .replace(/\b(?:Mr\.|MR\.(?= [A-Z]))/g, 'Mister')
    .replace(/\b(?:Ms\.|MS\.(?= [A-Z]))/g, 'Miss')
    .replace(/\b(?:Mrs\.|MRS\.(?= [A-Z]))/g, 'Mrs')
    .replace(/\betc\.(?! [A-Z])/gi, 'etc')
    .replace(/(?<=\d),(?=\d)/g, '')
    .trim();
}

async function textToPhonemes(rawText: string, voiceId: string): Promise<string> {
  const normalized = normalizeEnglishText(rawText);
  if (!normalized) return '';
  const langPrefix = voiceId.startsWith('b') ? 'b' : 'a';
  const espeakLang = langPrefix === 'a' ? 'en-us' : 'en';

  const parts: Array<{ isPunct: boolean; text: string }> = [];
  let cursor = 0;
  for (const m of normalized.matchAll(PUNCT_RE)) {
    const idx = m.index ?? 0;
    if (cursor < idx) {
      parts.push({ isPunct: false, text: normalized.slice(cursor, idx) });
    }
    if (m[0].length > 0) {
      parts.push({ isPunct: true, text: m[0] });
    }
    cursor = idx + m[0].length;
  }
  if (cursor < normalized.length) {
    parts.push({ isPunct: false, text: normalized.slice(cursor) });
  }

  const resolved = await Promise.all(
    parts.map(async (p) => {
      if (p.isPunct) return p.text;
      const out = await phonemize(p.text, espeakLang);
      return out.join(' ');
    }),
  );

  let ipa = resolved
    .join('')
    .replace(/kəkˈoːɹoʊ/g, 'kˈoʊkəɹoʊ')
    .replace(/kəkˈɔːɹəʊ/g, 'kˈəʊkəɹəʊ')
    .replace(/ʲ/g, 'j')
    .replace(/r/g, 'ɹ')
    .replace(/x/g, 'k')
    .replace(/ɬ/g, 'l')
    .replace(/(?<=[a-zɹː])(?=hˈʌndɹɪd)/g, ' ')
    .replace(/ z(?=[;:,.!?¡¿—…"«»“” ]|$)/g, 'z');

  if (langPrefix === 'a') {
    ipa = ipa.replace(/(?<=nˈaɪn)ti(?!ː)/g, 'di');
  }
  return ipa.trim();
}

async function checkCached(
  mirror: ModelMirrorId,
): Promise<{ cached: boolean; cachedBytes: number; otherMirrorCached: boolean }> {
  try {
    if (typeof caches === 'undefined') return { cached: false, cachedBytes: 0, otherMirrorCached: false };
    const cache = await caches.open('transformers-cache');
    const keys = await cache.keys();
    // 缓存键含镜像 host，只认当前镜像下的文件
    const prefix = buildModelCachePrefix(mirror, KOKORO_MODEL_ID);
    let hasOnnx = false;
    let otherMirrorCached = false;
    let totalBytes = 0;
    for (const req of keys) {
      if (!req.url.startsWith(prefix)) {
        if (req.url.includes(`/${KOKORO_MODEL_ID}/`) && req.url.includes('model_quantized.onnx')) {
          otherMirrorCached = true;
        }
        continue;
      }
      if (req.url.includes('model_quantized.onnx')) hasOnnx = true;
      const resp = await cache.match(req);
      const len = Number(resp?.headers.get('content-length') || 0);
      if (len > 0) totalBytes += len;
    }
    return { cached: hasOnnx, cachedBytes: totalBytes, otherMirrorCached: !hasOnnx && otherMirrorCached };
  } catch {
    return { cached: false, cachedBytes: 0, otherMirrorCached: false };
  }
}

async function loadVoiceEmbedding(voiceId: string, mirror: ModelMirrorId): Promise<Float32Array> {
  const existing = voiceCache.get(voiceId);
  if (existing) return existing;

  const host = (MODEL_MIRRORS[mirror]?.host ?? MODEL_MIRRORS.huggingface.host).replace(/\/+$/, '');
  const url = `${host}/${KOKORO_MODEL_ID}/resolve/main/voices/${voiceId}.bin`;

  let cache: Cache | undefined;
  try {
    cache = await caches.open(VOICE_CACHE_NAME);
    const hit = await cache.match(url);
    if (hit) {
      const arr = new Float32Array(await hit.arrayBuffer());
      voiceCache.set(voiceId, arr);
      return arr;
    }
  } catch {
    // ignore cache errors
  }

  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`下载音色 ${voiceId} 失败 (HTTP ${resp.status})`);
  }
  const buf = await resp.arrayBuffer();
  if (cache) {
    try {
      await cache.put(url, new Response(buf, { headers: resp.headers }));
    } catch {
      // ignore
    }
  }
  const arr = new Float32Array(buf);
  voiceCache.set(voiceId, arr);
  return arr;
}

async function ensureKokoroReady(
  mirror: ModelMirrorId,
  voice: string,
  onlyIfCached = false,
): Promise<void> {
  if (model && tokenizer) {
    await loadVoiceEmbedding(voice, mirror);
    emitStatus({ state: 'ready', mirror, voice, progress: 100, cached: true, error: undefined });
    return;
  }

  // 检查与登记之间不能有 await，否则并发请求会各自加载
  if (!loadPromise || loadPromiseGen !== kokoroGen) {
    const task = loadKokoro(mirror, voice, onlyIfCached);
    loadPromise = task;
    loadPromiseGen = kokoroGen;
    void task
      .finally(() => {
        if (loadPromise === task) loadPromise = null;
      })
      .catch(() => {});
  }
  await loadPromise;
  await loadVoiceEmbedding(voice, mirror);
}

function loadKokoro(mirror: ModelMirrorId, voice: string, onlyIfCached: boolean): Promise<void> {
  const gen = kokoroGen;
  const isCancelled = () => kokoroGen !== gen;

  return withOpLock(async () => {
    if (isCancelled()) throw new Error(LOAD_CANCELLED);
    if (model && tokenizer) return;

    configureEnv(mirror);
    const { cached } = await checkCached(mirror);
    if (isCancelled()) throw new Error(LOAD_CANCELLED);
    if (onlyIfCached && !cached) throw new Error('当前镜像下未找到 Kokoro 本地缓存，已跳过加载');

    const fileTotals = new Map<string, { loaded: number; total: number }>();
    const controller = new AbortController();
    loadAbortController = controller;

    emitStatus({
      state: cached ? 'loading' : 'downloading',
      mirror,
      voice,
      progress: 0,
      currentFile: cached ? '正在从本地缓存加载 Kokoro-82M...' : '准备下载 Kokoro-82M (~88 MB)...',
      cached,
      otherMirrorCached: false,
      error: undefined,
    });

    try {
      const progress_callback = (info: {
        status?: string;
        file?: string;
        loaded?: number;
        total?: number;
        progress?: number;
      }) => {
        // 已取消的加载不再推送进度
        if (!info || isCancelled()) return;
        const file = info.file || '';
        if (info.status === 'initiate' && file && !fileTotals.has(file)) {
          fileTotals.set(file, { loaded: 0, total: 0 });
        } else if (info.status === 'progress' && file) {
          fileTotals.set(file, { loaded: info.loaded ?? 0, total: info.total ?? 0 });
          let sumLoaded = 0;
          let sumTotal = 0;
          for (const e of fileTotals.values()) {
            sumLoaded += e.loaded;
            sumTotal += e.total;
          }
          const pct =
            sumTotal > 0
              ? Math.min(98, Math.round((sumLoaded / sumTotal) * 100))
              : Math.round(info.progress ?? 0);
          emitStatus({
            state: cached ? 'loading' : 'downloading',
            progress: pct,
            loadedBytes: sumLoaded,
            totalBytes: sumTotal,
            currentFile: cached ? `从本地缓存读取 ${file}` : `正在下载 ${file}`,
          });
        }
      };

      // Kokoro's config omits the architecture used for download progress tracking.
      const config = await AutoConfig.from_pretrained(KOKORO_MODEL_ID);
      if (config.model_type === 'style_text_to_speech_2' && !('architectures' in config)) {
        Object.assign(config, { architectures: ['StyleTextToSpeech2Model'] });
      }

      // Use q8 on WASM for reliable zero-NaN neural vocoder audio across all GPUs/CPUs
      const [loadedModel, loadedTok] = await Promise.all([
        StyleTextToSpeech2Model.from_pretrained(KOKORO_MODEL_ID, {
          config,
          dtype: 'q8',
          device: 'wasm',
          progress_callback,
        }),
        AutoTokenizer.from_pretrained(KOKORO_MODEL_ID, { progress_callback }),
      ]);

      // 加载期间被卸载/删除：释放新实例，不写入
      if (isCancelled()) {
        await disposeModel(loadedModel as StyleTextToSpeech2Model);
        throw new Error(LOAD_CANCELLED);
      }

      await loadVoiceEmbedding(voice, mirror);
      if (isCancelled()) {
        await disposeModel(loadedModel as StyleTextToSpeech2Model);
        throw new Error(LOAD_CANCELLED);
      }

      // 防御：若已有旧实例，先释放
      const stale = model;
      model = loadedModel as StyleTextToSpeech2Model;
      tokenizer = loadedTok;
      if (stale && stale !== model) void disposeModel(stale);

      emitStatus({
        state: 'ready',
        mirror,
        voice,
        progress: 100,
        currentFile: '',
        cached: true,
        otherMirrorCached: false,
        error: undefined,
      });
    } catch (err) {
      if (isCancelled()) throw new Error(LOAD_CANCELLED);
      const message = err instanceof Error ? err.message : String(err);
      emitStatus({ state: 'error', error: message, currentFile: '' });
      throw err;
    } finally {
      if (loadAbortController === controller) loadAbortController = null;
    }
  });
}

async function disposeModel(target: StyleTextToSpeech2Model): Promise<void> {
  try {
    await (target as unknown as { dispose?: () => Promise<void> }).dispose?.();
  } catch {
    // ignore
  }
}

function splitSentences(text: string): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  const raw = cleaned.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [cleaned];
  const chunks: string[] = [];
  let buf = '';
  for (const piece of raw) {
    const t = piece.trim();
    if (!t) continue;
    if ((buf + ' ' + t).trim().length <= 240) {
      buf = buf ? `${buf} ${t}` : t;
    } else {
      if (buf) chunks.push(buf);
      buf = t.slice(0, 320);
    }
  }
  if (buf) chunks.push(buf);
  return chunks.slice(0, 8);
}

async function synthesize(cmd: Extract<KokoroWorkerCommand, { type: 'SYNTHESIZE' }>) {
  await ensureKokoroReady(cmd.mirror, cmd.voice);
  if (!model || !tokenizer) {
    throw new Error('Kokoro 语音模型未就绪');
  }
  const task = runSynthesis(cmd, model, tokenizer, kokoroGen);
  activeSyntheses.add(task);
  try {
    await task;
  } finally {
    activeSyntheses.delete(task);
  }
}

async function runSynthesis(
  cmd: Extract<KokoroWorkerCommand, { type: 'SYNTHESIZE' }>,
  model: StyleTextToSpeech2Model,
  tokenizer: PreTrainedTokenizer,
  gen: number,
) {

  const started = performance.now();
  const voiceData = await loadVoiceEmbedding(cmd.voice, cmd.mirror);
  const sentences = splitSentences(cmd.text);
  const pcmChunks: Float32Array[] = [];
  let totalSamples = 0;

  for (const sentence of sentences) {
    // 模型被卸载/删除时停止合成，不再使用即将释放的实例
    if (kokoroGen !== gen) throw new Error('朗读已取消：语音模型已卸载');
    const phonemes = await textToPhonemes(sentence, cmd.voice);
    if (!phonemes) continue;
    const { input_ids } = tokenizer(phonemes, { truncation: true });
    const numTokens = Math.min(Math.max((input_ids.dims.at(-1) ?? 2) - 2, 0), 509);
    const offset = numTokens * 256;
    const styleSlice = voiceData.slice(offset, offset + 256);

    const inputs = {
      input_ids,
      style: new Tensor('float32', styleSlice, [1, 256]),
      speed: new Tensor('float32', [Math.min(1.5, Math.max(0.6, cmd.speed || 1.0))], [1]),
    };
    const { waveform } = (await model(inputs)) as { waveform: { data: Float32Array } };
    const copy = new Float32Array(waveform.data);
    pcmChunks.push(copy);
    totalSamples += copy.length;
  }

  // Concatenate with brief 120ms pause between sentences
  const pauseSamples = Math.round(SAMPLE_RATE * 0.12);
  const totalLen =
    totalSamples + Math.max(0, pcmChunks.length - 1) * pauseSamples;
  const merged = new Float32Array(totalLen);
  let cursor = 0;
  for (let i = 0; i < pcmChunks.length; i++) {
    merged.set(pcmChunks[i], cursor);
    cursor += pcmChunks[i].length + (i < pcmChunks.length - 1 ? pauseSamples : 0);
  }

  const durationMs = Math.round(performance.now() - started);
  const audioSec = Number((merged.length / SAMPLE_RATE).toFixed(2));

  (self as unknown as DedicatedWorkerGlobalScope).postMessage(
    {
      type: 'RESULT',
      id: cmd.id,
      ok: true,
      data: {
        pcm: merged.buffer,
        sampleRate: SAMPLE_RATE,
        durationMs,
        audioSec,
      },
    },
    [merged.buffer],
  );
}

async function unloadKokoro() {
  cancelPendingLoad();
  const current = model;
  model = null;
  tokenizer = null;
  // 等正在进行的合成结束后再释放
  await Promise.allSettled(Array.from(activeSyntheses));
  if (current) await disposeModel(current);
  const { cached, cachedBytes, otherMirrorCached } = await checkCached(status.mirror);
  emitStatus({
    state: 'idle',
    progress: cached ? 100 : 0,
    loadedBytes: cachedBytes,
    totalBytes: cachedBytes,
    currentFile: '',
    cached,
    otherMirrorCached,
    speaking: false,
    error: undefined,
  });
}

async function clearKokoroCache(mirror: ModelMirrorId, voice: string) {
  await unloadKokoro();
  // 在操作锁内执行：等被取消的加载结束后再清缓存，避免残留文件写回
  await withOpLock(async () => {
    voiceCache.clear();
    try {
      if (typeof caches !== 'undefined') {
        const cache = await caches.open('transformers-cache');
        const keys = await cache.keys();
        await Promise.all(
          keys
            .filter((req) => req.url.includes(`/${KOKORO_MODEL_ID}/`))
            .map((req) => cache.delete(req)),
        );
        await caches.delete(VOICE_CACHE_NAME);
      }
    } catch {
      // ignore
    }
  });
  emitStatus({
    state: 'idle',
    mirror,
    voice,
    progress: 0,
    loadedBytes: 0,
    totalBytes: 0,
    currentFile: '',
    cached: false,
    otherMirrorCached: false,
    speaking: false,
    error: undefined,
  });
}

self.addEventListener('message', async (event: MessageEvent<KokoroWorkerCommand>) => {
  const cmd = event.data;
  if (!cmd) return;

  try {
    switch (cmd.type) {
      case 'INIT_ENV':
        wasmBaseUrl = cmd.wasmBaseUrl;
        break;
      case 'CHECK_STATUS': {
        const { cached, cachedBytes, otherMirrorCached } = await checkCached(cmd.mirror);
        const isBusy = status.state === 'downloading' || status.state === 'loading';
        emitStatus({
          mirror: cmd.mirror,
          voice: cmd.voice,
          cached,
          otherMirrorCached,
          loadedBytes: isBusy ? status.loadedBytes : cachedBytes,
          totalBytes: isBusy ? status.totalBytes : cachedBytes,
          state: model ? 'ready' : isBusy ? status.state : 'idle',
          progress: model || (!isBusy && cached) ? 100 : isBusy ? status.progress : 0,
        });
        self.postMessage({ type: 'RESULT', id: cmd.id, ok: true, data: status });
        break;
      }
      case 'PREPARE': {
        await ensureKokoroReady(cmd.mirror, cmd.voice, cmd.onlyIfCached);
        self.postMessage({ type: 'RESULT', id: cmd.id, ok: true, data: status });
        break;
      }
      case 'SYNTHESIZE': {
        await synthesize(cmd);
        break;
      }
      case 'UNLOAD': {
        await unloadKokoro();
        self.postMessage({ type: 'RESULT', id: cmd.id, ok: true, data: status });
        break;
      }
      case 'CLEAR_CACHE': {
        await clearKokoroCache(cmd.mirror, cmd.voice);
        self.postMessage({ type: 'RESULT', id: cmd.id, ok: true, data: status });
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
