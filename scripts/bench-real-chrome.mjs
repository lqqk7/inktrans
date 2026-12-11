import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PROFILE_DIR = '/tmp/inktrans-chrome-bench-profile';
const PORT = 9229;

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.seq = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }

  async send(method, params = {}, sessionId) {
    await this.ready;
    const id = ++this.seq;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    this.ws.close();
  }
}

async function waitForDevTools(port, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Timed out waiting for Chrome DevTools');
}

async function run() {
  fs.mkdirSync(PROFILE_DIR, { recursive: true });

  const chrome = spawn(
    CHROME_BIN,
    [
      `--user-data-dir=${PROFILE_DIR}`,
      `--remote-debugging-port=${PORT}`,
      '--enable-unsafe-extension-debugging',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1100,820',
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let client;
  try {
    const version = await waitForDevTools(PORT);
    console.log('Chrome:', version.Browser);

    client = new CDPClient(version.webSocketDebuggerUrl);
    await client.ready;

    // Load unpacked extension via CDP
    const loadRes = await client.send('Extensions.loadUnpacked', { path: DIST });
    const extId = loadRes.id;
    console.log('Loaded extension ID:', extId);

    // Open workbench page in a real tab so we have full extension privileges + DOM + user gesture simulation
    const { targetId } = await client.send('Target.createTarget', {
      url: `chrome-extension://${extId}/workbench.html`,
    });
    const { sessionId } = await client.send('Target.attachToTarget', {
      targetId,
      flatten: true,
    });
    await client.send('Runtime.enable', {}, sessionId);
    await client.send('Page.enable', {}, sessionId);

    // Wait for page load + GET_STATE
    await new Promise((r) => setTimeout(r, 1500));

    const evalInPage = async (expression, userGesture = false) => {
      const res = await client.send(
        'Runtime.evaluate',
        {
          expression,
          awaitPromise: true,
          returnByValue: true,
          userGesture,
        },
        sessionId,
      );
      if (res.exceptionDetails) {
        throw new Error(
          res.exceptionDetails.exception?.description || res.exceptionDetails.text,
        );
      }
      return res.result?.value;
    };

    // 1. Inspect initial state
    const initState = await evalInPage(`
      chrome.runtime.sendMessage({ type: 'GET_STATE' })
    `);
    console.log('\n=== Initial State ===');
    console.log('Chrome Translator Status:', JSON.stringify(initState.data.chromeStatus, null, 2));
    console.log('HY-MT Model Status:', JSON.stringify(initState.data.modelStatus, null, 2));

    // 2. Test Chrome Built-in Translator (warmup with userGesture=true if needed)
    console.log('\n=== Benchmarking Chrome Built-in Translator ===');
    const samples = [
      "Shipping a 1.8B translation model right inside Chrome with zero cloud APIs sounds unhinged—until WebGPU makes it fly on your own laptop.",
      "Honestly this PR is a bit cursed, ngl, but if it fixes the race condition in production without breaking backwards compatibility I'm merging it.",
      "WebGPU allows shaders to run directly on Apple Silicon unified memory, cutting cold-start latency dramatically.",
    ];

    const chromeBench = await evalInPage(
      `
      (async () => {
        const out = [];
        // Warmup in user gesture window context if downloadable
        if ('Translator' in window) {
          const avail = await Translator.availability({ sourceLanguage: 'en', targetLanguage: 'zh' });
          out.push({ phase: 'availability', avail });
          if (avail === 'downloadable' || avail === 'downloading') {
            const t0 = performance.now();
            const tr = await Translator.create({ sourceLanguage: 'en', targetLanguage: 'zh' });
            const warm = await tr.translate('Hello');
            out.push({ phase: 'warmup', ms: Math.round(performance.now() - t0), warm });
          }
        }
        const samples = ${JSON.stringify(samples)};
        for (const text of samples) {
          const resp = await chrome.runtime.sendMessage({
            type: 'TRANSLATE',
            payload: {
              requestId: 'bc_' + Math.random().toString(36).slice(2),
              text,
              sourceLang: 'en',
              targetLang: 'zh',
              engine: 'chrome',
              scene: 'panel',
              stream: false,
              saveHistory: false,
            }
          });
          out.push(resp);
        }
        return out;
      })()
      `,
      true,
    );
    console.log(JSON.stringify(chromeBench, null, 2));

    // 3. Prepare HY-MT 1.8B WebGPU model (download + compile shaders)
    console.log('\n=== Preparing HY-MT1.5-1.8B-ONNX (WebGPU) ===');
    const prepStart = Date.now();
    const prepResult = await evalInPage(`
      chrome.runtime.sendMessage({ type: 'MODEL_PREPARE', mirror: 'huggingface', dtype: 'auto' })
    `);
    const prepElapsed = ((Date.now() - prepStart) / 1000).toFixed(1);
    console.log(`Prepare finished in ${prepElapsed}s:`, JSON.stringify(prepResult, null, 2));

    if (!prepResult?.ok) {
      throw new Error(`Model prepare failed: ${prepResult?.error}`);
    }

    // 4. Benchmark HY-MT 1.8B on same 3 samples + glossary test
    console.log('\n=== Benchmarking HY-MT1.5-1.8B-ONNX (WebGPU) ===');
    const hymtBench = await evalInPage(`
      (async () => {
        const samples = ${JSON.stringify(samples)};
        const out = [];
        for (const text of samples) {
          const resp = await chrome.runtime.sendMessage({
            type: 'TRANSLATE',
            payload: {
              requestId: 'bh_' + Math.random().toString(36).slice(2),
              text,
              sourceLang: 'en',
              targetLang: 'zh',
              engine: 'hy-mt-1.8b',
              scene: 'panel',
              stream: false,
              saveHistory: false,
            }
          });
          out.push(resp);
        }
        // Reverse ZH -> EN test
        const zhResp = await chrome.runtime.sendMessage({
          type: 'TRANSLATE',
          payload: {
            requestId: 'bh_zh_' + Math.random().toString(36).slice(2),
            text: '这版双引擎本地翻译完全免费开源，零云端上传，断网也能在浏览器里直接跑 1.8B 混元模型。',
            sourceLang: 'zh',
            targetLang: 'en',
            engine: 'hy-mt-1.8b',
            scene: 'panel',
            stream: false,
            saveHistory: false,
          }
        });
        out.push(zhResp);
        return out;
      })()
    `);
    console.log(JSON.stringify(hymtBench, null, 2));

    // 5. Verify unload
    const unloadRes = await evalInPage(`
      chrome.runtime.sendMessage({ type: 'MODEL_UNLOAD' })
    `);
    console.log('\n=== Unload Status ===');
    console.log(JSON.stringify(unloadRes, null, 2));
  } finally {
    if (client) client.close();
    chrome.kill('SIGTERM');
  }
}

run().catch((err) => {
  console.error('BENCH FAILED:', err);
  process.exit(1);
});
