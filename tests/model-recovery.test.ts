import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';

// 运行真实 offscreen 和 Worker 消息循环。只替换浏览器、模型缓存和 GPU，禁止联网。
const { buildSync } = createRequire(import.meta.url)('esbuild');
function bundle(entry: string) {
  return buildSync({
    entryPoints: [entry], bundle: true, write: false, platform: 'browser',
    external: ['@huggingface/transformers'],
  }).outputFiles[0].text;
}
const workerCode = bundle('src/offscreen/worker.ts');
const offscreenCode = bundle('src/offscreen/index.ts');
const model = 'hy-mt-1.8b';
const config = { mirror: 'huggingface', modelDtype: 'auto', maxResidentModels: 2, autoUnloadMinutes: 0 };

function harness(...steps: ('load' | 'inference' | 'crash' | 'ok' | 'wait')[]) {
  const events: any[] = [];
  const stats = { loads: 0, disposed: 0, workers: 0, runs: 0 };
  const running = Promise.withResolvers<void>();
  const unblock = Promise.withResolvers<void>();
  let receive;
  const transformers = {
    env: {}, TextStreamer: class {}, InterruptableStoppingCriteria: class { interrupt() {} },
    async pipeline() {
      stats.loads++;
      if (steps[0] === 'load') {
        steps.shift();
        throw new Error('load failed');
      }
      return Object.assign(async () => {
        stats.runs++;
        const step = steps.shift();
        if (step === 'wait') {
          running.resolve();
          await unblock.promise;
        }
        if (step !== 'ok') throw new Error('inference failed');
        return [{ generated_text: [{ content: '这是一段译文。' }] }];
      }, { dispose: async () => { stats.disposed++; } });
    },
  };
  class Worker {
    listeners = new Map();
    handle;
    constructor() {
      stats.workers++;
      const self = {
        navigator: { gpu: { requestAdapter: async () => ({ features: new Set(['shader-f16']) }) } },
        addEventListener: (_, handler) => { this.handle = handler; },
        postMessage: (data) => this.listeners.get('message')?.({ data: structuredClone(data) }),
      };
      const caches = { open: async () => ({
        keys: async () => [{ url: 'https://huggingface.co/onnx-community/HY-MT1.5-1.8B-ONNX/resolve/main/onnx/model_q4f16.onnx_data' }],
        match: async () => undefined,
      }) };
      runInNewContext(workerCode, {
        self, caches, AbortController, performance, Error,
        require: (name) => { assert.equal(name, '@huggingface/transformers'); return transformers; },
      });
    }
    addEventListener(event, fn) { this.listeners.set(event, fn); }
    removeEventListener(event) { this.listeners.delete(event); }
    terminate() { this.listeners.clear(); }
    postMessage(data) {
      if (data.type === 'TRANSLATE' && steps[0] === 'crash') {
        steps.shift();
        this.listeners.get('error')({ message: 'worker crashed' });
        return;
      }
      void this.handle({ data: structuredClone(data) });
    }
  }
  const chrome = { runtime: {
    id: 'test', getURL: (url) => url,
    onMessage: { addListener: (fn) => { receive = fn; } },
    sendMessage: async (msg) => { events.push(structuredClone(msg)); },
  } };
  runInNewContext(offscreenCode, { chrome, Worker, performance, Error, setTimeout, clearTimeout });
  const send = (type, extra = {}): Promise<any> => new Promise((resolve) =>
    receive({ type, target: 'offscreen', ...config, ...extra }, { id: 'test' }, (r) => resolve(structuredClone(r))));
  const translate = (requestId = 'test') => send('OFFSCREEN_TRANSLATE', { payload: {
    ...config, requestId, text: 'Please translate this text.', sourceLang: 'en', targetLang: 'zh',
    engine: model, scene: 'page', glossary: [],
  } });
  const status = async () => (await send('OFFSCREEN_MODEL_GET_ALL_STATUS')).data.models[model];
  const stages = () => events.filter(m => m.type === 'PAGE_MODEL_PROGRESS').map(m => m.stage);
  return { send, translate, status, stages, stats, running: running.promise, unblock: unblock.resolve };
}

describe('WebGPU recovery across the offscreen worker boundary', () => {
  it('disposes a broken resident instance, reloads once, and reuses the replacement', async () => {
    const h = harness('ok', 'inference', 'ok', 'ok');
    assert.equal((await h.translate('cold')).ok, true);
    assert.equal((await h.translate('resident')).data.translatedText, '这是一段译文。');
    assert.equal((await h.translate('next')).ok, true);
    assert.deepEqual(h.stats, { workers: 1, loads: 2, runs: 4, disposed: 1 });
    assert.deepEqual(h.stages(), ['loading', 'translating', 'retrying', 'translating']);
    assert.equal((await h.status()).state, 'ready');
  });

  it('retains a load error through status refresh until a successful retry', async () => {
    const h = harness('load', 'load', 'ok');
    assert.deepEqual(await h.translate(), { ok: false, modelFailure: 'load', retried: true, error: 'load failed' });
    for (let i = 0; i < 2; i++) {
      const status = await h.status();
      assert.equal(status.state, 'error');
      assert.equal(status.cached, true);
      assert.equal(status.error, 'load failed');
    }
    assert.equal(h.stats.loads, 2);
    assert.equal((await h.translate('manual')).ok, true);
    assert.equal((await h.status()).error, undefined);
  });

  it('shares one retry across failure stages and never keeps a broken replacement', async () => {
    const h = harness('load', 'inference');
    assert.deepEqual(await h.translate(), { ok: false, modelFailure: 'inference', retried: true, error: 'inference failed' });
    assert.equal(h.stats.loads, 2);
    assert.equal(h.stats.disposed, 1);
    const all = (await h.send('OFFSCREEN_MODEL_GET_ALL_STATUS')).data;
    assert.deepEqual(all.loadedModelIds, []);
    assert.equal(all.models[model].state, 'error');
    assert.equal(all.models[model].error, 'inference failed');
  });

  it('recreates a crashed worker once, preserving the fault if it crashes again', async () => {
    const h = harness('ok', 'crash', 'crash', 'ok');
    await h.translate('warm');
    assert.deepEqual(await h.translate(), { ok: false, modelFailure: 'worker', retried: true, error: 'worker crashed' });
    assert.equal(h.stats.workers, 2);
    assert.equal((await h.status()).error, 'worker crashed');
    assert.equal((await h.translate('manual')).ok, true);
    const recovered = harness('crash', 'ok');
    assert.equal((await recovered.translate()).ok, true);
    assert.equal(recovered.stats.workers, 2);
  });

  it('never retries intentional cancellation or wakes a manually unloaded model for queued work', async () => {
    const h = harness('wait', 'ok');
    const active = h.translate();
    await h.running;
    await h.send('OFFSCREEN_ABORT', { requestId: 'test' });
    h.unblock();
    assert.equal((await active).data.aborted, true);
    assert.equal(h.stats.runs, 1);
    assert.equal((await h.status()).state, 'ready');

    const unload = harness('wait', 'ok');
    const first = unload.translate();
    await unload.running;
    const queued = unload.translate('queued');
    const unloading = unload.send('OFFSCREEN_MODEL_UNLOAD', { localModelId: model });
    unload.unblock();
    await unloading;
    assert.equal((await first).data.aborted, true);
    assert.equal((await queued).ok, false);
    assert.equal(unload.stats.loads, 1);
    assert.equal((await unload.status()).state, 'idle');
  });
});
