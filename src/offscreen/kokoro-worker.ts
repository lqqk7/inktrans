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
import { MODEL_MIRRORS } from '../shared/storage.js';
import type { KokoroStatus, ModelMirrorId } from '../shared/types.js';

type KokoroWorkerCommand =
  | { type: 'INIT_ENV'; wasmBaseUrl: string }
  | { type: 'CHECK_STATUS'; id: string; mirror: ModelMirrorId; voice: string }
  | { type: 'PREPARE'; id: string; mirror: ModelMirrorId; voice: string }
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

function configureEnv(mirror: ModelMirrorId) {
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

async function checkCached(): Promise<{ cached: boolean; cachedBytes: number }> {
  try {
    if (typeof caches === 'undefined') return { cached: false, cachedBytes: 0 };
    const cache = await caches.open('transformers-cache');
    const keys = await cache.keys();
    let hasOnnx = false;
    let totalBytes = 0;
    for (const req of keys) {
      if (!req.url.includes(KOKORO_MODEL_ID)) continue;
      if (req.url.includes('model_quantized.onnx')) hasOnnx = true;
      const resp = await cache.match(req);
      const len = Number(resp?.headers.get('content-length') || 0);
      if (len > 0) totalBytes += len;
    }
    return { cached: hasOnnx, cachedBytes: totalBytes };
  } catch {
    return { cached: false, cachedBytes: 0 };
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

async function ensureKokoroReady(mirror: ModelMirrorId, voice: string): Promise<void> {
  if (model && tokenizer) {
    await loadVoiceEmbedding(voice, mirror);
    emitStatus({ state: 'ready', mirror, voice, progress: 100, cached: true, error: undefined });
    return;
  }

  if (loadPromise) {
    await loadPromise;
    await loadVoiceEmbedding(voice, mirror);
    return;
  }

  configureEnv(mirror);
  const { cached } = await checkCached();
  const fileTotals = new Map<string, { loaded: number; total: number }>();

  emitStatus({
    state: cached ? 'loading' : 'downloading',
    mirror,
    voice,
    progress: 0,
    currentFile: cached ? '正在从本地缓存加载 Kokoro-82M...' : '准备下载 Kokoro-82M (~88 MB)...',
    cached,
    error: undefined,
  });

  loadPromise = (async () => {
    try {
      const progress_callback = (info: {
        status?: string;
        file?: string;
        loaded?: number;
        total?: number;
        progress?: number;
      }) => {
        if (!info) return;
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

      await loadVoiceEmbedding(voice, mirror);
      model = loadedModel as StyleTextToSpeech2Model;
      tokenizer = loadedTok;

      emitStatus({
        state: 'ready',
        mirror,
        voice,
        progress: 100,
        currentFile: '',
        cached: true,
        error: undefined,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      emitStatus({ state: 'error', error: message, currentFile: '' });
      throw err;
    } finally {
      loadPromise = null;
    }
  })();

  await loadPromise;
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

  const started = performance.now();
  const voiceData = await loadVoiceEmbedding(cmd.voice, cmd.mirror);
  const sentences = splitSentences(cmd.text);
  const pcmChunks: Float32Array[] = [];
  let totalSamples = 0;

  for (const sentence of sentences) {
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
  if (model) {
    try {
      await (model as unknown as { dispose?: () => Promise<void> }).dispose?.();
    } catch {
      // ignore
    }
    model = null;
    tokenizer = null;
  }
  const { cached, cachedBytes } = await checkCached();
  emitStatus({
    state: 'idle',
    progress: cached ? 100 : 0,
    loadedBytes: cachedBytes,
    totalBytes: cachedBytes,
    currentFile: '',
    cached,
    speaking: false,
    error: undefined,
  });
}

async function clearKokoroCache(mirror: ModelMirrorId, voice: string) {
  await unloadKokoro();
  voiceCache.clear();
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open('transformers-cache');
      const keys = await cache.keys();
      await Promise.all(
        keys.filter((req) => req.url.includes(KOKORO_MODEL_ID)).map((req) => cache.delete(req)),
      );
      await caches.delete(VOICE_CACHE_NAME);
    }
  } catch {
    // ignore
  }
  emitStatus({
    state: 'idle',
    mirror,
    voice,
    progress: 0,
    loadedBytes: 0,
    totalBytes: 0,
    currentFile: '',
    cached: false,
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
        const { cached, cachedBytes } = await checkCached();
        const isBusy = status.state === 'downloading' || status.state === 'loading';
        emitStatus({
          mirror: cmd.mirror,
          voice: cmd.voice,
          cached,
          loadedBytes: isBusy ? status.loadedBytes : cachedBytes,
          totalBytes: isBusy ? status.totalBytes : cachedBytes,
          state: model ? 'ready' : isBusy ? status.state : 'idle',
          progress: model || (!isBusy && cached) ? 100 : isBusy ? status.progress : 0,
        });
        self.postMessage({ type: 'RESULT', id: cmd.id, ok: true, data: status });
        break;
      }
      case 'PREPARE': {
        await ensureKokoroReady(cmd.mirror, cmd.voice);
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
