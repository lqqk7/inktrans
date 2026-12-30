import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';

// 最小 chrome 模拟：storage 读写带异步延迟，用于暴露读改写竞态
const store: Record<string, unknown> = {};
let offscreenReply: (msg: { type: string }) => unknown = () => ({ ok: true, data: null });
const offscreenCalls: Array<{ type: string }> = [];
let receive: (msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => unknown;

const EXT_ID = 'inktrans-test-id';
const extensionPage = { id: EXT_ID, url: `chrome-extension://${EXT_ID}/options.html` };
const contentScript = {
  id: EXT_ID,
  url: 'https://example.com/article',
  tab: { id: 7 },
};

const tick = () => new Promise((r) => setTimeout(r, 1));
const unused = { addListener() {} };

function send(msg: unknown, sender: unknown): Promise<{ ok: boolean; data?: any; error?: string }> {
  return new Promise((resolve) => {
    receive(msg, sender, resolve);
  });
}

before(async () => {
  (globalThis as any).chrome = {
    runtime: {
      id: EXT_ID,
      getURL: (p: string) => `chrome-extension://${EXT_ID}/${p}`,
      ContextType: { OFFSCREEN_DOCUMENT: 'OFFSCREEN_DOCUMENT', TAB: 'TAB' },
      getContexts: async () => [{}],
      sendMessage: async (msg: { type: string }) => {
        offscreenCalls.push(msg);
        return offscreenReply(msg);
      },
      getPlatformInfo: async () => ({}),
      onInstalled: unused,
      onStartup: unused,
      onConnect: unused,
      onMessage: {
        addListener(fn: typeof receive) {
          receive = fn;
        },
      },
    },
    storage: {
      local: {
        async get(key: string) {
          await tick();
          return { [key]: structuredClone(store[key]) };
        },
        async set(obj: Record<string, unknown>) {
          await tick();
          Object.assign(store, structuredClone(obj));
        },
      },
    },
    tabs: { query: async () => [], sendMessage: async () => undefined },
    offscreen: { createDocument: async () => {}, Reason: {} },
    action: { onClicked: unused },
    contextMenus: { onClicked: unused, removeAll: (cb?: () => void) => cb?.(), create: () => {} },
    commands: { onCommand: unused },
  };
  await import('../src/background/index.js');
});

describe('background message sender gating', () => {
  it('rejects privileged messages from content scripts but allows extension pages', async () => {
    store.inktrans_history = [{ id: 'h1' }];
    const denied = await send({ type: 'GET_HISTORY' }, contentScript);
    assert.equal(denied.ok, false);

    const allowed = await send({ type: 'GET_HISTORY' }, extensionPage);
    assert.equal(allowed.ok, true);
    assert.deepEqual(allowed.data, [{ id: 'h1' }]);

    const settingsDenied = await send(
      { type: 'UPDATE_SETTINGS', patch: { neverTranslateDomains: [] } },
      contentScript,
    );
    assert.equal(settingsDenied.ok, false);
  });

  it('drops forged offscreen relay messages from content scripts', () => {
    const result = receive(
      { type: 'OFFSCREEN_STREAM_CHUNK', requestId: 'x', chunk: 'a', accumulated: 'a' },
      contentScript,
      () => {
        throw new Error('should not respond');
      },
    );
    assert.equal(result, false);
  });

  it('lets content scripts change only their own domain policy via SET_DOMAIN_POLICY', async () => {
    store.inktrans_settings = { neverTranslateDomains: ['other.org'] };
    const own = await send(
      { type: 'SET_DOMAIN_POLICY', domain: 'example.com', selectionDisabled: true, translate: 'never' },
      contentScript,
    );
    assert.equal(own.ok, true);
    assert.deepEqual(own.data.selectionDisabledDomains, ['example.com']);
    assert.deepEqual(own.data.neverTranslateDomains.sort(), ['example.com', 'other.org']);

    const foreign = await send(
      { type: 'SET_DOMAIN_POLICY', domain: 'other.org', translate: 'default' },
      contentScript,
    );
    assert.equal(foreign.ok, false);

    const fromPage = await send(
      { type: 'SET_DOMAIN_POLICY', domain: 'other.org', translate: 'always' },
      extensionPage,
    );
    assert.equal(fromPage.ok, true);
    assert.deepEqual(fromPage.data.neverTranslateDomains, ['example.com']);
    assert.deepEqual(fromPage.data.alwaysTranslateDomains, ['other.org']);
  });
});

describe('aborted translations', () => {
  it('routes page progress and cancellation to the originating document and propagates the final reason', async () => {
    const origin = { ...contentScript, documentId: 'page-1', frameId: 0 };
    const requestId = 'full-page';
    const progress = { type: 'PAGE_MODEL_PROGRESS', requestId, stage: 'retrying' };
    const abort = { type: 'PAGE_TRANSLATE_ABORT', requestId };
    const failure = { ok: false, error: 'GPU device lost', modelFailure: 'inference', retried: true };
    const started = Promise.withResolvers<void>();
    const result = Promise.withResolvers<typeof failure>();
    const updates: unknown[] = [];
    const previous = chrome.tabs.sendMessage;
    chrome.tabs.sendMessage = async (...args) => { updates.push(args); };
    offscreenCalls.length = 0;
    offscreenReply = (message) => {
      if (message.type !== 'OFFSCREEN_TRANSLATE') return { ok: true };
      started.resolve();
      return result.promise;
    };
    try {
      const pending = send({ type: 'TRANSLATE', payload: {
        requestId, engine: 'hy-mt-1.8b', scene: 'page', sourceLang: 'en', targetLang: 'zh',
        text: 'Example for the page progress channel.',
      } }, origin);
      await started.promise;
      receive(progress, contentScript, () => {});
      receive(progress, extensionPage, () => {});
      await send(abort, { ...origin, documentId: 'page-2' });
      await send(abort, { ...origin, tab: { id: 42 } });
      assert.equal(offscreenCalls.length, 1);
      await send(abort, origin);
      assert.deepEqual(offscreenCalls[1], { type: 'OFFSCREEN_ABORT', target: 'offscreen', requestId });
      result.resolve(failure);
      assert.deepEqual(await pending, failure);
      receive(progress, extensionPage, () => {});
      assert.deepEqual(updates, [[7, progress, { documentId: 'page-1' }]]);
    } finally {
      chrome.tabs.sendMessage = previous;
      result.resolve(failure);
    }
  });

  it('never caches or records history for an aborted (partial) result', async () => {
    store.inktrans_history = [];
    store.inktrans_settings = { engine: 'hy-mt-1.8b', enabledLocalModels: ['hy-mt-1.8b'] };
    const payload = {
      requestId: 'r1',
      text: 'hello world',
      sourceLang: 'en',
      targetLang: 'zh',
      scene: 'selection',
      saveHistory: true,
    };

    offscreenReply = (msg) =>
      msg.type === 'OFFSCREEN_TRANSLATE'
        ? {
            ok: true,
            data: {
              requestId: 'r1',
              translatedText: '你好',
              detectedSourceLang: 'en',
              targetLang: 'zh',
              engine: 'hy-mt-1.8b',
              durationMs: 5,
              aborted: true,
            },
          }
        : { ok: true, data: null };

    const aborted = await send({ type: 'TRANSLATE', payload }, contentScript);
    assert.equal(aborted.ok, false);
    assert.deepEqual(store.inktrans_history, []);

    // 同一请求再次翻译必须重新走 offscreen，而不是命中残缺缓存
    offscreenCalls.length = 0;
    offscreenReply = (msg) =>
      msg.type === 'OFFSCREEN_TRANSLATE'
        ? {
            ok: true,
            data: {
              requestId: 'r2',
              translatedText: '你好，世界',
              detectedSourceLang: 'en',
              targetLang: 'zh',
              engine: 'hy-mt-1.8b',
              durationMs: 5,
            },
          }
        : { ok: true, data: null };
    const ok = await send({ type: 'TRANSLATE', payload: { ...payload, requestId: 'r2' } }, contentScript);
    assert.equal(ok.ok, true);
    assert.equal(ok.data.translatedText, '你好，世界');
    assert.equal(offscreenCalls.filter((m) => m.type === 'OFFSCREEN_TRANSLATE').length, 1);
    assert.equal((store.inktrans_history as unknown[]).length, 1);
  });
});

describe('storage write serialization', () => {
  it('keeps every concurrent history append', async () => {
    const { appendHistory } = await import('../src/shared/storage.js');
    store.inktrans_history = [];
    await Promise.all(
      ['a', 'b', 'c'].map((t) =>
        appendHistory({
          id: t,
          sourceText: t,
          translatedText: t,
          sourceLang: 'en',
          targetLang: 'zh',
          engine: 'chrome',
          scene: 'selection',
          durationMs: 1,
          createdAt: 0,
        }),
      ),
    );
    assert.equal((store.inktrans_history as unknown[]).length, 3);
  });
});
