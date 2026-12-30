import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { PageTranslator } from '../src/content/page-translator.js';
import { setContentLocale } from '../src/i18n/content.js';
import { DEFAULT_SETTINGS } from '../src/shared/storage.js';

const settings = {
  ...DEFAULT_SETTINGS,
  engine: 'hy-mt-1.8b',
  sceneEngines: { ...DEFAULT_SETTINGS.sceneEngines, page: 'inherit' },
};
const success = { ok: true, data: { translatedText: '译文' } };

function page(count = 2) {
  const calls = [];
  const aborts = [];
  const paragraphs = Array.from({ length: count }, (_, i) => {
    const attrs = new Map();
    return {
      isConnected: true,
      classList: { contains: () => false, add() {}, remove() {} },
      getBoundingClientRect: () => ({ top: 50, bottom: 100, height: 50, width: 320 }),
      cloneNode: () => ({ querySelectorAll: () => [], textContent: `Original paragraph ${i}.` }),
      hasAttribute: (k) => attrs.has(k),
      getAttribute: (k) => attrs.get(k),
      setAttribute: (k, v) => attrs.set(k, v),
      removeAttribute: (k) => attrs.delete(k),
      querySelector(selector) { return selector.startsWith(':scope') ? this.wrap : null; },
      appendChild(wrap) { wrap.parentElement = this; this.wrap = wrap; },
    };
  });
  class Observer { observe() {} disconnect() {} }
  Object.assign(globalThis, {
    location: { hostname: 'example.org' },
    IntersectionObserver: Observer,
    MutationObserver: Observer,
    window: { addEventListener() {}, innerHeight: 800 },
    document: {
      title: 'English title',
      body: {
        querySelectorAll: () => paragraphs,
        appendChild(wrap) { wrap.parentElement = this; this.wrap = wrap; },
      },
      documentElement: { setAttribute() {}, removeAttribute() {} },
      getElementById: () => ({}),
      addEventListener() {},
      createElement: () => ({
        isConnected: true,
        setAttribute() {},
        remove() { this.isConnected = false; delete this.parentElement.wrap; },
      }),
      querySelectorAll: (selector) => selector.startsWith('inktrans-bilingual')
        ? [...paragraphs.map((p) => p.wrap), document.body.wrap].filter(Boolean) : paragraphs,
    },
    chrome: { runtime: { sendMessage(msg) {
      if (msg.type === 'PAGE_TRANSLATE_ABORT') {
        aborts.push(msg.requestId);
        return Promise.resolve();
      }
      return new Promise((resolve, reject) => calls.push({ ...msg.payload, resolve, reject }));
    } } },
  });
  setContentLocale('zh');
  const translator = new PageTranslator(settings);
  translator.start();
  function stage(index, stage) {
    translator.onModelProgress({ type: 'PAGE_MODEL_PROGRESS', requestId: calls[index].requestId, stage });
  }
  return { translator, calls, aborts, paragraphs, stage };
}

afterEach(() => {
  for (const name of ['location', 'IntersectionObserver', 'MutationObserver', 'window', 'document', 'chrome']) {
    delete globalThis[name];
  }
  setContentLocale('auto');
});

it('shows real model progress, pauses the page on a final model failure and resumes on click', async () => {
  const { translator, calls, paragraphs, stage } = page();
  assert.deepEqual(calls.map((c) => c.text), ['Original paragraph 0.']);
  const first = paragraphs[0].wrap;
  assert.doesNotMatch(first.textContent, /加载/);
  stage(0, 'downloading');
  assert.match(first.textContent, /正在下载 混元 1.8B/);
  stage(0, 'loading');
  assert.match(first.textContent, /正在加载 混元 1.8B/);
  setContentLocale('en');
  translator.updateSettings(settings);
  assert.match(first.textContent, /Loading HY-MT 1.8B/);
  stage(0, 'retrying');
  assert.match(first.textContent, /Reloading HY-MT 1.8B/);
  stage(0, 'translating');
  assert.match(first.textContent, /Translating with HY-MT 1.8B/);
  calls[0].resolve({ ok: false, modelFailure: 'load', retried: true, error: 'GPU unavailable' });
  await tick();
  assert.equal(calls.length, 1);
  assert.match(first.textContent, /Failed to load HY-MT 1.8B.*retried once.*GPU unavailable/);
  setContentLocale('zh');
  translator.updateSettings(settings);
  assert.match(first.textContent, /混元 1.8B 加载失败.*已重试 1 次.*点击重试.*GPU unavailable/);
  first.onclick({ stopPropagation() {} });
  assert.equal(calls[1].text, calls[0].text);
  stage(0, 'retrying');
  assert.doesNotMatch(first.textContent, /重试/);
  calls[1].resolve(success);
  await tick();
  assert.equal(calls[2].text, 'Original paragraph 1.');
  calls[2].resolve(success);
  await tick();
  assert.equal(calls[3].text, 'English title');
  calls[3].resolve(success);
  await tick();
  assert.equal(translator.getState().translatedCount, 2);
  assert.equal(document.title, '译文');
});

it('does not pause the queue for missing replies or ordinary errors', async () => {
  const { calls, paragraphs } = page();
  calls[0].resolve(undefined);
  await tick();
  assert.match(paragraphs[0].wrap.textContent, /未返回结果.*刷新/);
  calls[1].reject(new Error('Extension context invalidated.'));
  await tick();
  assert.match(paragraphs[1].wrap.textContent, /扩展已更新.*刷新/);
  assert.equal(calls[2].text, 'English title');
  calls[2].resolve(success);
  await tick();
});

it('resumes a paused page when the user chooses a different engine', async () => {
  const { translator, calls, paragraphs } = page();
  calls[0].resolve({ ok: false, modelFailure: 'inference', retried: true, error: 'device lost' });
  await tick();
  assert.match(paragraphs[0].wrap.textContent, /混元 1.8B 推理失败.*device lost/);
  translator.updateSettings(DEFAULT_SETTINGS);
  assert.deepEqual(calls.slice(1).map((c) => c.engine), ['chrome', 'chrome', 'chrome']);
  for (const call of calls.slice(1)) call.resolve(success);
  await tick();
  assert.equal(translator.getState().translatedCount, 2);
});

it('shows a retryable model error even when only the tab title needs translation', async () => {
  const { calls, stage } = page(0);
  stage(0, 'loading');
  assert.match(document.body.wrap.textContent, /正在加载 混元/);
  calls[0].resolve({ ok: false, modelFailure: 'worker', error: 'GPU worker stopped', retried: true });
  await tick();
  assert.match(document.body.wrap.textContent, /混元 1.8B 运行进程异常.*GPU worker stopped/);
  document.body.wrap.onclick();
  assert.equal(calls.length, 2);
  stage(1, 'loading');
  calls[1].resolve(success);
  await tick();
  assert.equal(document.title, '译文');
  assert.equal(document.body.wrap, undefined);
});

it('restoring the original cancels only the outstanding page or title and ignores stale events', async () => {
  for (const count of [0, 1]) {
    const { translator, calls, paragraphs, aborts, stage } = page(count);
    assert.equal(calls.length, 1);
    translator.restore();
    assert.deepEqual(aborts, [calls[0].requestId]);
    translator.start();
    assert.notEqual(calls[1].requestId, calls[0].requestId);
    stage(0, 'loading');
    calls[0].resolve({ ok: false, modelFailure: 'worker', retried: true, error: 'crash' });
    await tick();
    if (count) assert.doesNotMatch(paragraphs[0].wrap.textContent, /加载|crash/);
    calls[1].resolve(success);
    await tick();
    if (count) assert.equal(paragraphs[0].wrap.textContent, '译文');
    else assert.equal(document.title, '译文');
    translator.restore();
  }
});
